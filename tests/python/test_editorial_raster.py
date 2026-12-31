"""The installed editorial worker must produce the same training inputs with or without Rust."""

import ctypes
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

import cv2
import numpy as np

WORKER = Path(__file__).resolve().parents[2] / "scripts" / "font-editorial"
sys.path.insert(0, str(WORKER))
import aligned
import editorial_raster as raster
import imprint
import palette_style
import patches


def example():
    gray = np.full((53, 61), 237, np.uint8)
    for x in (5, 34):
        for y in (2, 27):
            gray[y:y+22, x:x+4] = 27
            gray[y:y+5, x:x+23] = 45
            gray[y+8:y+12, x:x+17] = 37
    return gray


class RasterBindingTest(unittest.TestCase):
    def test_only_application_runtime_is_eligible_for_loading(self):
        for platform, name in (("win32", "carrot_raster.dll"), ("darwin", "libcarrot_raster.dylib")):
            with self.subTest(platform=platform), patch.object(sys, "platform", platform):
                with patch.object(ctypes, "CDLL") as load:
                    self.assertIsNone(raster.load(WORKER.parents[1] / "models"))
                    load.assert_not_called()
                    library = load.return_value
                    library.carrot_raster_abi.return_value = 14
                    self.assertIsNone(raster.load(WORKER))
                    load.assert_called_once_with(str(WORKER.parents[1] / "out" / "app-runtime" / name))
                    root = WORKER.parents[1] / "resources"
                    for abi in (15, 16, 17, 18):
                        library.carrot_raster_abi.return_value = abi
                        self.assertIs(raster.load(root / "font-editorial-worker"), library)
                    load.assert_called_with(str(root / "app-runtime" / name))
                    self.assertEqual(len(library.carrot_editorial_regions.argtypes), 11)
                    self.assertEqual(len(library.carrot_editorial_impressions.argtypes), 9)
                    self.assertEqual(len(library.carrot_editorial_strokes.argtypes), 9)
                    load.side_effect = OSError("missing")
                    self.assertIsNone(raster.load(WORKER))

    def test_bad_status_or_unavailable_library_uses_complete_original_views(self):
        lib = Mock()
        gray = example()
        expected = patches.extract_patches(gray, "春夏秋冬")
        body = aligned.aligned(gray, "春夏秋冬", fallback=expected)
        for status in (-1, 513, None):
            lib.carrot_editorial_regions.return_value = status
            with self.subTest(status=status), patch.object(raster, "_raster", lib if status else None):
                a, b, source = aligned.sample_views(gray, "春夏秋冬")
                self.assertIsNone(source)
                np.testing.assert_array_equal(a, expected)
                np.testing.assert_array_equal(b, body)
        self.assertEqual(lib.carrot_editorial_regions.call_count, 2)

    def test_rejects_unsupported_arrays_before_passing_any_pointer(self):
        g = example()
        with patch.object(raster, "_raster", Mock()) as lib:
            self.assertIsNone(raster.regions(g.T, g.T, 4))
            self.assertIsNone(raster.regions(g, g[:-1], 4))
            self.assertIsNone(raster.regions(g, g.astype(np.float32), 4))
            self.assertIsNone(raster.regions(g, g, 0))
            self.assertIsNone(raster.impressions(g, 181))
            self.assertIsNone(raster.impressions(g[:, ::2], 4))
            self.assertIsNone(raster.stroke_features(g.T, g.T.copy()))
            self.assertIsNone(raster.stroke_features(g[0], g[0]))
            self.assertEqual(lib.mock_calls, [])


class EditorialRasterParityTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lib = raster._raster or raster.load(WORKER)
        if cls.lib is None:
            raise unittest.SkipTest("build the native runtime to compare editorial sampling")

    def test_views_costs_and_glyphs_are_equal_in_both_directions(self):
        rng = np.random.default_rng(771)
        base = example()
        for g in (base, 255 - base, base.T, base[:, ::-1], base[::2], base[:1, :1],
                  np.zeros_like(base), rng.integers(0, 256, (23, 45), np.uint8)):
            for text in ("春 夏\n秋冬", "冬", "㍻の\u3000秋", "あ" * 181):
                with self.subTest(shape=g.shape, text=text[:4]):
                    v = patches.extract_patches(g, text)
                    b = aligned.aligned(g, text, fallback=v)
                    expected = imprint._align_cells(g, text, (True, False))
                    with patch.object(raster, "_raster", self.lib):
                        views, body, source = aligned.sample_views(g, text)
                        self.assertIsNotNone(source)
                        np.testing.assert_array_equal(v, views)
                        np.testing.assert_array_equal(b, body)
                        actual = imprint._align_cells(g, text, (True, False), source)
                    self.assertEqual(list(actual), list(expected))
                    for key, (score, glyphs) in expected.items():
                        self.assertEqual(actual[key][0], score)
                        for (a, first), (b, second) in zip(glyphs, actual[key][1], strict=True):
                            self.assertEqual(a, b)
                            np.testing.assert_array_equal(first, second)

    def test_strokes_match_original_on_noisy_and_reversed_print(self):
        rng = np.random.default_rng(92)
        base = example()
        for tile in (base, 255 - base, base[::2], base[:1], np.zeros_like(base),
                     rng.integers(0, 256, (14, 32), np.uint8)):
            with patch.object(raster, "_raster", None):
                before = palette_style.native_strokes(tile)
            with patch.object(raster, "_raster", self.lib):
                _, mask = cv2.threshold(tile, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
                self.assertIsNotNone(raster.stroke_features(tile, mask))
                np.testing.assert_array_equal(palette_style.native_strokes(tile), before)
