import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
import torch
from PIL import Image


path = Path(__file__).resolve().parents[2] / "src/main/runtime/qwen-image-control-worker.py"
spec = importlib.util.spec_from_file_location("qwen_control_worker", path)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class BoardMemoryTest(unittest.TestCase):
    def test_uses_the_selected_gpu_and_keeps_driver_reservations_separate(self):
        library = Mock()
        library.nvmlInit_v2.return_value = 0
        library.nvmlDeviceGetHandleByUUID.return_value = 0

        def read_memory(device, record):
            info = record._obj
            self.assertEqual(info.version, (2 << 24) | 40)
            info.total = 16376 << 20
            info.reserved = 300 << 20
            info.used = (1024 << 20) + 1
            return 0

        library.nvmlDeviceGetMemoryInfo_v2.side_effect = read_memory
        self.assertEqual(worker.windows_board_memory("GPU-selected", library), (16376, 1025))
        self.assertEqual(library.nvmlDeviceGetHandleByUUID.call_args.args[0], b"GPU-selected")
        library.nvmlShutdown.assert_called_once()

    def test_releases_the_driver_on_invalid_device_without_starting_smi(self):
        library = Mock()
        library.nvmlInit_v2.return_value = 0
        library.nvmlDeviceGetHandleByUUID.return_value = 1
        with self.assertRaisesRegex(RuntimeError, "selected GPU"):
            worker.windows_board_memory("GPU-stale", library)
        library.nvmlShutdown.assert_called_once()
        library.nvmlDeviceGetMemoryInfo_v2.assert_not_called()

    def test_retains_the_smi_path_without_native_telemetry(self):
        with patch.dict(worker.os.environ, CARROT_QWEN_NVML="0"), \
             patch.object(worker.subprocess, "check_output", return_value="16376, 2400\n") as read:
            self.assertEqual(worker.board_memory("GPU-selected"), (16376, 2400))
            self.assertIn("--id=GPU-selected", read.call_args.args[0])


class DecodedCropTest(unittest.TestCase):
    def test_rgb_and_wan_rgba_keep_the_same_opaque_rgb_packet(self):
        rgb = np.array([[[1., 0., .5], [.25, .75, 0.]]], dtype=np.float32)
        expected = bytes([255, 0, 127, 63, 191, 0])
        rgba = np.concatenate([rgb, np.array([[[.1], [.8]]], dtype=np.float32)], axis=2)
        for decoded in (rgb, rgba):
            image = worker.decoded_rgb(decoded, 1, 2)
            self.assertEqual(image.shape, (1, 2, 3))
            sink = io.BytesIO()
            worker.write_frame(sink, image)
            self.assertEqual(sink.getvalue(), expected)

    def test_rejects_wrong_dimensions_channels_and_nonfinite_pixels(self):
        for shape in ((2, 1, 4), (1, 2, 1), (1, 2, 5), (1, 2)):
            with self.assertRaisesRegex(ValueError, "dimensions"):
                worker.decoded_rgb(np.zeros(shape), 1, 2)
        with self.assertRaisesRegex(ValueError, "non-finite"):
            worker.decoded_rgb(np.full((1, 2, 4), np.nan), 1, 2)


class MaskedReferenceEditTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        directory = Path(self.root.name)
        self.config = {key: str(directory / (key + ".png")) for key in ("image", "mask", "prior", "output")}
        self.config.update(prompt="", negative="", denoise=1., steps=12, cfg=1, seed=417)
        y, x = np.indices((32, 64))
        background = np.stack([50 + x, 95 + y, 185 - x], axis=-1).astype("u1")
        ink = (x > 24) & (x < 30) & (y > 8) & (y < 24)
        self.selected = ink
        source = background.copy()
        source[ink] = 18
        Image.fromarray(source).save(self.config["image"])
        Image.fromarray(ink.astype("u1")*255).save(self.config["mask"])
        Image.fromarray(background).save(self.config["prior"])

    def test_piped_images_and_png_files_are_bitwise_equivalent(self):
        source = np.asarray(Image.open(self.config["image"]))
        mask = np.asarray(Image.open(self.config["mask"]))
        prior = np.asarray(Image.open(self.config["prior"]))
        for image, first in ((source, 3), (source[:, :, 0], 1)):
            Image.fromarray(image).save(self.config["image"])
            for plane, last in ((prior, 3), (prior[:, :, 0], 1), (image, "image"), (mask, "mask")):
                Image.fromarray(plane).save(self.config["prior"])
                header = dict(width=64, height=32, source=first, prior=last)
                data = json.dumps(dict(id="7", control=header)).encode() + b"\r\n"
                data += image.tobytes() + mask.tobytes() + (plane.tobytes() if isinstance(last, int) else b"")
                # The byte after the plane is the first byte of the next request.
                frame, shutdown = worker.read_requests(io.BytesIO(data + b'{"type":"shutdown"}\n'))
                self.assertEqual(shutdown["type"], "shutdown")
                direct = worker.crop_tensors(self.config, (frame["control"], frame["planes"]))
                for raw, expected in zip(direct, worker.crop_tensors(self.config, None)):
                    torch.testing.assert_close(raw, expected, rtol=0, atol=0, check_stride=True)
                self.assertNotEqual(direct[0].data_ptr(), direct[2].data_ptr())

    def test_rejects_oversized_ambiguous_and_incomplete_planes(self):
        header = dict(width=64, height=32, source=3, prior="mask")
        for patch_ in (dict(width=33), dict(height=-32), dict(width=2048, height=1024),
                       dict(source=True), dict(prior="2"), dict(source=4), dict(prior=2)):
            data = json.dumps(dict(control={**header, **patch_})).encode() + b"\n"
            with self.assertRaises(ValueError):
                next(worker.read_requests(io.BytesIO(data)))
        data = json.dumps(dict(control=header)).encode() + b"\n\nnot enough pixels"
        with self.assertRaises(EOFError):
            next(worker.read_requests(io.BytesIO(data)))

    def test_mixed_session_never_reinterprets_rgb_as_json(self):
        config = Path(self.root.name) / "settings.json"
        config.write_text(json.dumps(self.config), encoding="utf-8")
        header = dict(width=64, height=32, source=1, prior="mask", settings=self.config)
        requests = [dict(id=str(i), control=header, planes=(bytes(2048), bytes(2048)))
                    for i in (0, 2)]
        requests.insert(1, dict(id="1", config=str(config)))
        rgb = np.arange(32*64*3, dtype=np.uint8).reshape(32, 64, 3)
        reply = io.TextIOWrapper(io.BytesIO(), encoding="utf-8", newline="\n")
        with patch.object(worker, "configure_runtime") as setup, patch.object(worker, "SessionModels"), \
                patch.object(worker, "generate", side_effect=[rgb, None, rgb]):
            worker.run_session(requests, reply)
            setup.assert_called_once_with(self.config)
        stream = io.BytesIO(reply.buffer.getvalue())
        for i in range(3):
            response = json.loads(stream.readline())
            self.assertTrue(response["ok"])
            self.assertEqual(response["id"], str(i))
            if i == 1:
                self.assertNotIn("rgbBytes", response)
            else:
                self.assertEqual(response["rgbBytes"], rgb.nbytes)
                self.assertEqual(stream.read(rgb.nbytes), rgb.tobytes())
        self.assertEqual(stream.read(), b"")
        sink = Mock()
        sink.write.side_effect = [11, rgb.nbytes - 11, None]
        worker.write_frame(sink, rgb)
        self.assertEqual(bytes(sink.write.call_args.args[0]), rgb.tobytes()[11:])
        with self.assertRaises(BrokenPipeError):
            worker.write_frame(sink, rgb)

    def test_an_unreferenced_solid_mask_is_not_an_edit_base(self):
        source = worker.pixels(self.config["image"], "RGB")
        mask = torch.ones(source.shape[:3])
        with self.assertRaisesRegex(ValueError, "fully masked"):
            worker.masked_edit_base(source, mask, False)
        self.assertIs(worker.masked_edit_base(source, mask, True), source)

    def test_source_anchoring_and_noise_mask_for_both_samplers(self):
        for direct, turbo, prepared in ((False, False, False), (True, False, False),
                                       (True, True, False), (True, True, True)):
            with self.subTest(direct=direct, turbo=turbo, prepared=prepared):
                self.check_edit(direct, turbo, prepared)

    def test_unrecoverable_texture_does_not_become_a_blurred_low_strength_seed(self):
        rng = np.random.default_rng(417)
        source = torch.from_numpy(rng.random((1, 32, 64, 3), dtype=np.float32))
        mask = torch.from_numpy(self.selected.astype(np.float32))[None]
        self.assertIsNone(worker.masked_edit_base(source, mask, False))

    def test_recognized_sound_keeps_the_native_reference_without_a_blurred_start(self):
        for turbo in (True, False):
            with self.subTest(turbo=turbo):
                self.check_edit(True, turbo, False, registered_sound=True)

    def check_edit(self, direct, turbo, prepared, registered_sound=False):
        config = dict(self.config, referenceSource=direct, referenceEdit=direct,
                      turbo=turbo, preparedEditBase=prepared, registeredSound=registered_sound)
        nodes, model_patch, qwen, sampler, comfy = [Mock() for _ in range(5)]
        models = Mock()
        models.plain_text.return_value = ("positive", "negative", "empty-latent")
        empty = Mock(return_value=("positive", "negative", "empty-latent"))
        nodes.VAEEncode.return_value.encode.return_value = ("encoded-source",)
        attach = nodes.SetLatentNoiseMask.return_value.set_mask
        attach.return_value = ("masked-source",)
        nodes.KSampler.return_value.sample.return_value = ("sample",)
        sampler.SamplerCustom.execute.return_value = SimpleNamespace(result=["sample"])
        source = worker.pixels(config["image"], "RGB")
        nodes.VAEDecode.return_value.decode.return_value = (source,)
        modules = {"nodes": nodes, "comfy": comfy, "comfy.samplers": comfy.samplers,
                   "comfy_extras.nodes_model_patch": model_patch, "comfy_extras.nodes_qwen": qwen,
                   "comfy_extras.nodes_custom_sampler": sampler}
        qwen.QwenImage21Cache.execute.return_value = SimpleNamespace(result=["model"])
        model_patch.ZImageFunControlnet.return_value.diffsynth_controlnet.return_value = ("controlled",)
        with patch.dict(sys.modules, modules), patch.object(worker, "text_conditioning", empty):
            worker.generate(config, models)
        if registered_sound:
            nodes.VAEEncode.return_value.encode.assert_not_called()
            attach.assert_not_called()
            if turbo:
                args = sampler.SamplerCustom.execute.call_args.args
                self.assertEqual(args[-1], "empty-latent")
                self.assertEqual(args[-2][0].item(), 1.)
            else:
                call = nodes.KSampler.return_value.sample.call_args
                self.assertEqual(call.args[-1], "empty-latent")
                self.assertEqual(call.kwargs["denoise"], 1.)
            self.assertTrue(Path(config["output"]).is_file())
            return
        base = nodes.VAEEncode.return_value.encode.call_args.args[1]
        mask = attach.call_args.args[1]
        self.assertEqual(attach.call_args.args[0], "encoded-source")
        np.testing.assert_equal(mask[0].numpy() > 0, self.selected)
        torch.testing.assert_close(base[0][~self.selected], source[0][~self.selected])
        if prepared:
            torch.testing.assert_close(base, source)
        else:
            self.assertTrue(torch.all(base[0][self.selected] > 0.2))
        if turbo:
            args = sampler.SamplerCustom.execute.call_args.args
            self.assertEqual(args[-1], "masked-source")
            self.assertAlmostEqual(args[-2][0].item(), 0.5)
        else:
            call = nodes.KSampler.return_value.sample.call_args
            self.assertEqual(call.args[-1], "masked-source")
            self.assertEqual(call.kwargs["denoise"], 0.5 if direct else 1.)
        self.assertTrue(Path(config["output"]).is_file())


if __name__ == "__main__":
    unittest.main()
