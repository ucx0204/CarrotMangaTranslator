import importlib.util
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
