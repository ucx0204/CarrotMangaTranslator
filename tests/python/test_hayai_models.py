"""Pinned model selection and offline behavior without installing ML packages."""

from __future__ import annotations

import hashlib
import importlib.metadata
import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

RUNTIME = Path(__file__).resolve().parents[2] / "src/main/runtime"


def read_module(path):
    spec = importlib.util.spec_from_file_location("tested_hayai", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class HayaiModelsTest(unittest.TestCase):
    def setUp(self):
        self.device = SimpleNamespace(type="cpu")
        torch = SimpleNamespace(
            device=lambda _name: self.device,
            set_grad_enabled=Mock(),
            inference_mode=lambda: lambda fn: fn,
            nn=SimpleNamespace(functional=None),
            float32="float32",
            float16="float16",
            cuda=SimpleNamespace(is_available=lambda: True, empty_cache=Mock()),
        )
        self.download = Mock()
        deps = {
            "PIL": SimpleNamespace(Image=None, ImageOps=None),
            "numpy": SimpleNamespace(),
            "torch": torch,
            "torch.nn": torch.nn,
            "torch.nn.functional": SimpleNamespace(),
            "safetensors": SimpleNamespace(safe_open=Mock()),
            "tokenizers": SimpleNamespace(Tokenizer=Mock()),
            "huggingface_hub": SimpleNamespace(hf_hub_download=self.download),
            "huggingface_hub.errors": SimpleNamespace(
                LocalEntryNotFoundError=FileNotFoundError,
                OfflineModeIsEnabled=ConnectionError,
                HfHubHTTPError=TimeoutError,
            ),
        }
        with patch.dict(sys.modules, deps):
            self.runner = read_module(RUNTIME / "hayai-bboxes.py")
            self.engine = read_module(RUNTIME / "ocr/hayai_supernova.py")
        self.pins = self.runner.read_json(RUNTIME / "runtime-integrity-manifest.json")["hayai"]
        self.args = SimpleNamespace(device="cpu")

    def test_pinned_snapshot_requires_every_byte_and_never_fetches_python(self):
        spec = self.pins["supernova"]
        self.assertEqual(set(spec["files"]), {"model.safetensors", "tokenizer.json"})
        self.assertEqual(spec["revision"], "d57661b3e03e3b60f2814a1c039b31e06091f8b0")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.download.side_effect = lambda **kw: root / kw["filename"]
            body = b"fixture"
            files = {name: [len(body), hashlib.sha256(body).hexdigest()] for name in spec["files"]}
            pin = dict(spec, files=files)
            for name in files:
                (root / name).write_bytes(body)
            self.assertEqual(self.runner.verified_snapshot_download(pin), root)
            self.assertEqual(self.download.call_count, len(files))
            for call in self.download.call_args_list:
                self.assertEqual(call.kwargs["repo_id"], spec["id"])
                self.assertEqual(call.kwargs["revision"], spec["revision"])
                self.assertFalse(call.kwargs["token"])
                self.assertFalse(call.kwargs["local_files_only"])
            tokenizer = root / "tokenizer.json"
            tokenizer.write_bytes(b"tamper!")
            with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                self.runner.verified_snapshot_download(pin)
            tokenizer.write_bytes(b"")
            with self.assertRaisesRegex(RuntimeError, "invalid size"):
                self.runner.verified_snapshot_download(pin)

    def test_missing_current_model_looks_only_for_verified_local_legacy_files(self):
        self.download.side_effect = [ConnectionError("offline"), FileNotFoundError("v2 unavailable")]
        with self.assertRaisesRegex(ConnectionError, "offline"):
            self.runner.load_runtime(self.args)
        new, old = self.download.call_args_list
        self.assertEqual(new.kwargs["repo_id"], self.pins["supernova"]["id"])
        self.assertEqual(old.kwargs["revision"], self.pins["legacy"]["revision"])
        self.assertTrue(old.kwargs["local_files_only"])

    def test_only_download_failure_allows_v2_on_the_same_device(self):
        self.download.side_effect = TimeoutError()
        with patch.object(self.runner, "load_cached_legacy") as legacy:
            self.assertIs(self.runner.load_runtime(self.args), legacy.return_value)
            legacy.assert_called_once_with(self.pins, self.device)
        self.download.side_effect = RuntimeError("SHA-256 verification failed")
        with patch.object(self.runner, "load_cached_legacy") as legacy:
            with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                self.runner.load_runtime(self.args)
            legacy.assert_not_called()

    def test_late_v2_fallback_checks_the_loaded_vision_package_before_model_code(self):
        model = Mock()
        deps = {
            "torchvision": SimpleNamespace(__version__="0.29.1+cpu"),
            "transformers": SimpleNamespace(AutoModel=model),
        }
        with (
            patch.object(sys, "platform", "win32"),
            patch.dict(os.environ, {"MANGA_TRANSLATOR_OCR_GPU_BACKEND": "cuda"}),
            patch.dict(sys.modules, deps),
            patch.object(importlib.metadata, "version", return_value="0.29.1+cu126"),
            patch.object(self.runner, "verified_snapshot_download", return_value=Path("local")),
        ):
            with self.assertRaisesRegex(RuntimeError, "TorchVision package version mismatch"):
                self.runner.load_cached_legacy(self.pins, self.device)
            model.from_pretrained.assert_not_called()

    def test_cached_v2_loads_only_local_verified_model_and_processor(self):
        model_path = Path("local-model")
        processor_path = Path("local-processor")
        model, tokenizer, processor, config = Mock(), Mock(), Mock(), Mock()
        api = SimpleNamespace(
            AutoModel=model,
            PreTrainedTokenizerFast=tokenizer,
            AutoProcessor=processor,
            Siglip2VisionConfig=config,
        )
        original_lookup = config.from_pretrained
        vision = original_lookup.return_value
        instance = Mock()

        def load(*_args, **_kwargs):
            # The old constructor makes this unpinned call internally.
            self.assertIs(config.from_pretrained(self.pins["processor"]["id"]), vision)
            return instance

        model.from_pretrained.side_effect = load
        with (
            patch.dict(sys.modules, {"transformers": api}),
            patch.object(
                self.runner, "verified_snapshot_download", side_effect=[model_path, processor_path]
            ) as load_snapshot,
        ):
            result, _, _, device = self.runner.load_cached_legacy(self.pins, self.device)
        self.assertIs(device, self.device)
        self.assertEqual(result.ocr_identity["revision"], self.pins["legacy"]["revision"])
        self.assertEqual(result.ocr_identity["processorRevision"], self.pins["processor"]["revision"])
        self.assertIs(config.from_pretrained, original_lookup)
        self.assertEqual(
            load_snapshot.call_args_list,
            [call(self.pins[key], local_only=True) for key in ("legacy", "processor")],
        )
        instance.to.assert_called_once_with(self.device)
        model.from_pretrained.assert_called_once_with(
            model_path, trust_remote_code=True, local_files_only=True, use_safetensors=True
        )
        original_lookup.assert_called_once_with(processor_path, local_files_only=True)
        tokenizer.from_pretrained.assert_called_once_with(model_path, local_files_only=True)
        processor.from_pretrained.assert_called_once_with(processor_path, local_files_only=True)

    def test_default_auto_geometry_and_explicit_patch_limits(self):
        for size, grid in [
            ((1, 1), (7, 7)),
            ((12, 19), (6, 10)),
            ((150, 150), (19, 19)),
            ((310, 110), (26, 9)),
            ((60, 1000), (6, 85)),
            ((980, 920), (20, 19)),
        ]:
            self.assertEqual(self.engine._auto_grid(*size), grid)
            rows, cols = self.engine._patch_grid(*size, 256)
            self.assertLessEqual(rows * cols, 256)

    def test_sampler_loads_only_the_shipped_abi_next_to_the_ocr_module(self):
        engine = self.engine
        directory = RUNTIME.parents[2] / "out" / "app-runtime"
        module = directory / "ocr" / "hayai_supernova.py"
        for platform, binary in [("win32", "carrot_raster.dll"), ("darwin", "libcarrot_raster.dylib")]:
            with self.subTest(platform=platform), patch.object(sys, "platform", platform):
                with patch.object(engine.ctypes, "CDLL") as open_lib:
                    engine._raster.cache_clear()
                    self.assertIsNone(engine._raster())
                    open_lib.assert_not_called()
                    with patch.object(engine, "__file__", str(module)):
                        library = open_lib.return_value
                        library.carrot_raster_abi.return_value = 15
                        engine._raster.cache_clear()
                        self.assertIsNone(engine._raster())
                        open_lib.assert_called_once_with(str(directory / binary))
                        for abi in (16, 17, 18):
                            engine._raster.cache_clear()
                            library.carrot_raster_abi.return_value = abi
                            self.assertIs(engine._raster(), library)
                            self.assertEqual(len(library.carrot_hayai_grids.argtypes), 5)
                            if abi == 18:
                                self.assertEqual(len(library.carrot_hayai_tokens.argtypes), 5)
                            self.assertEqual(len(library.carrot_hayai_patches.argtypes), 7)
                            self.assertEqual(len(library.carrot_hayai_cpu_patches.argtypes), 7)
                        open_lib.side_effect = OSError("missing library")
                        engine._raster.cache_clear()
                        self.assertIsNone(engine._raster())

    def test_sampler_rejects_reduction_and_unsupported_depth_before_passing_bytes(self):
        sample = self.engine._can_sample
        image = SimpleNamespace(width=32, height=17, mode="RGB")
        self.assertTrue(sample(image, 2, 2))
        self.assertFalse(sample(image, 1, 2))
        self.assertFalse(sample(image, 2, 1))
        self.assertFalse(sample(image, 20, 26))
        self.assertFalse(sample(image, 0, 1))
        image.mode = "RGBA"
        self.assertFalse(sample(image, 2, 2))

    def test_full_precision_cap_is_only_for_auto_grids(self):
        model = self.engine.Supernova.__new__(self.engine.Supernova)
        dense = SimpleNamespace(height=60, width=1000)
        small = SimpleNamespace(height=12, width=19)
        model.dtype = "float32"
        self.assertEqual(model._grid(dense, 0), self.engine._patch_grid(60, 1000, 256))
        self.assertEqual(model._grid(small, 0), (6, 10))
        self.assertEqual(model._grid(dense, 512), (6, 85))
        model.dtype = "float16"
        self.assertEqual(model._grid(dense, 0), (6, 85))
        self.assertEqual(model._grid(dense, 256), self.engine._patch_grid(60, 1000, 256))

    def test_page_and_oom_cleanup_both_release_device_cache(self):
        with patch.object(self.runner.gc, "collect") as collect, patch.dict(
            self.runner.os.environ, {"MANGA_TRANSLATOR_OCR_GPU_BACKEND": "cuda"}
        ):
            self.runner.release_gpu_memory(full=False)
            collect.assert_called_once_with(0)
            self.runner.release_gpu_memory()
            collect.assert_called_with(2)
            self.assertEqual(self.runner.torch.cuda.empty_cache.call_count, 2)

    def test_oom_split_keeps_order_and_budgets_without_switching_device(self):
        calls = []

        def read(crops, limit, patches):
            calls.append((crops, limit, patches))
            if len(crops) > 2:
                raise RuntimeError("CUDA out of memory")
            return crops

        model = SimpleNamespace(recognize=read)
        with patch.object(self.runner, "release_gpu_memory") as release:
            out = self.runner.recognize_batch_resilient(
                model,
                None,
                None,
                self.device,
                ["a", "b", "c", "d"],
                max_new_tokens=128,
                max_num_patches=0,
            )
        self.assertEqual(out, ["a", "b", "c", "d"])
        self.assertEqual(calls[1:], [(["a", "b"], 128, 0), (["c", "d"], 128, 0)])
        release.assert_called_once()


class HayaiPatchTest(unittest.TestCase):
    """Bit parity with the installed OCR dependencies and packaged library."""

    @classmethod
    def setUpClass(cls):
        for name in ("torch", "PIL", "numpy", "safetensors", "tokenizers"):
            if importlib.util.find_spec(name) is None:
                raise unittest.SkipTest("requires the managed Hayai environment")
        source = RUNTIME / "ocr" / "hayai_supernova.py"
        staged = RUNTIME.parents[2] / "out" / "app-runtime" / "ocr" / source.name
        if not staged.exists() or source.read_bytes() != staged.read_bytes():
            raise unittest.SkipTest("build the desktop runtime to check the staged sampler")
        cls.engine = read_module(staged)
        if cls.engine._raster() is None:
            raise unittest.SkipTest("requires the staged native sampler")

    def test_native_indices_match_tensor_order_for_odd_padded_and_single_patch_grids(self):
        engine = self.engine
        torch = engine.torch
        device = torch.device("cpu")
        for grids in ([(1, 1)], [(1, 512), (512, 1)], [(3, 5), (11, 4), (1, 1), (2, 9)]):
            n = max(h * w for h, w in grids)
            m = max(((h + 1) // 2) * ((w + 1) // 2) for h, w in grids)
            actual = engine._native_indices(grids, n, m, device)
            self.assertIsNotNone(actual)
            with patch.object(engine, "_raster", return_value=None):
                expected = engine._visual_indices(grids, n, m, device)
            for lhs, rhs in zip((*actual[:2], *actual[2]()), (*expected[:2], *expected[2]()), strict=True):
                self.assertTrue(torch.equal(lhs, rhs))
            self.assertTrue(actual[1].is_contiguous())
            self.assertEqual(actual[1].dtype, torch.int32)
        self.assertIsNone(engine._native_indices([(1, 3)], 3, 2, SimpleNamespace(type="xpu")))
        with patch.object(torch.version, "cuda", None):
            self.assertIsNone(engine._native_indices([(1, 3)], 3, 2, SimpleNamespace(type="cuda")))
        self.assertIsNone(engine._native_indices([(5, 3)], 15, 5, device))
        self.assertIsNone(engine._native_indices([(1, 1)] * 65, 1, 1, device))
        with patch.object(engine, "_raster", return_value=SimpleNamespace()):
            self.assertIsNone(engine._native_indices([(3, 5)], 15, 6, device))

    def test_fixed_and_capped_grids_reuse_native_search(self):
        engine = self.engine
        model = engine.Supernova.__new__(engine.Supernova)
        model.dtype = engine.torch.float32
        dense = SimpleNamespace(height=60, width=1000)
        expected = engine._patch_grid(60, 1000, 256)
        engine._auto_grid.cache_clear()
        with patch.object(engine, "_patch_grid", side_effect=AssertionError("unexpected repeat")):
            self.assertEqual(model._grid(dense, 256), expected)
            self.assertEqual(model._grid(dense, 0), expected)
            model.dtype = engine.torch.float16
            self.assertEqual(model._grid(dense, 0), (6, 85))
        self.assertEqual(model._grid(dense, 1024), engine._patch_grid(60, 1000, 1024))

    def test_all_candidate_grids_match_search_at_tier_and_rounding_boundaries(self):
        engine = self.engine
        for height in (1, 6, 16, 63, 151, 260, 919, 65535):
            for width in (1, 33, 76, 88, 92, 128, 530, 65535):
                with patch.object(engine, "_raster", return_value=None):
                    expected = engine._candidate_grids(height, width)
                with patch.object(engine, "_patch_grid", side_effect=AssertionError("unexpected fallback")):
                    self.assertEqual(engine._candidate_grids(height, width), expected)

    def test_straight_and_float_inputs_match_pillow_including_padding_and_reduction(self):
        engine = self.engine
        torch, np, image = engine.torch, engine.np, engine.Image
        rgb = np.arange(17 * 19 * 3, dtype=np.uint8).reshape(17, 19, 3)
        crops = [image.fromarray(rgb), image.new("RGB", (1, 14), (107, 107, 107))]
        grids = [(3, 4), (3, 1)]
        device = torch.device("cpu")
        with patch.object(engine, "_raster", return_value=None):
            reference = engine._patches(crops, grids, device)
        with patch.object(image.Image, "resize", side_effect=AssertionError("unexpected fallback")):
            self.assertTrue(torch.equal(engine._patches(crops, grids, device), reference))
            # Use a device string to exercise byte transfer without requiring a GPU.
            self.assertTrue(torch.equal(engine._patches(crops, grids, "cpu"), reference))
        bad = Mock()
        bad.carrot_hayai_patches.return_value = -1
        bad.carrot_hayai_cpu_patches.return_value = -1
        with patch.object(engine, "_raster", return_value=bad):
            self.assertTrue(torch.equal(engine._patches(crops, grids, device), reference))
        grids[0] = (1, 1)
        with patch.object(engine, "_raster", return_value=None):
            reduced = engine._patches(crops, grids, device)
        with patch.object(engine, "_sample", wraps=engine._sample) as sample:
            self.assertTrue(torch.equal(engine._patches(crops, grids, device), reduced))
        self.assertEqual(sample.call_count, 2)
        first, second = sample.call_args_list
        self.assertEqual(first.args[1].size, (16, 16))
        self.assertIs(second.args[1], crops[1])
        self.assertEqual(first.args[-1].dtype, np.float32)
        self.assertEqual(second.args[-1].dtype, np.float32)


if __name__ == "__main__":
    unittest.main()
