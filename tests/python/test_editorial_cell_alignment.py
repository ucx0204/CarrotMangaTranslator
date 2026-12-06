import hashlib
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np
import cv2

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
import imprint
import aligned
import print_sampling
from optical_style import PrintAtlas, ink_signature


class EditorialCellAlignmentTest(unittest.TestCase):
    def setUp(self):
        self.gray = np.full((50, 50), 255, np.uint8)
        for y in (2, 27):
            for x in (2, 27):
                self.gray[y+2:y+20, x+2:x+7] = 0
                self.gray[y+2:y+7, x+2:x+19] = 0
                top = y + 4 + (4 if x > 2 else 0)
                self.gray[top:top+5, x+15:x+20] = 0
        self.text = "夢星夏冬"

    def test_native_direction_and_normalized_cells_match_released_aligner(self):
        # Both directions fit. The original reader resolved equal costs vertically.
        expected = {
            "vertical": "33f96b8a85b5f08af5f710f6d9cbe773db7884bc6a04b9c9bae3502702fc1ce0",
            "horizontal": "7347753e6449140e40afac9ff0bd4d77198de583b988c76f827c07ae56577cd0",
        }
        with patch.object(imprint, "_align_cells", wraps=imprint._align_cells) as align:
            with imprint.share_cell_alignment(self.gray, self.text):
                for direction in ("horizontal", None, "vertical"):
                    native = imprint.cells(self.gray, self.text, direction, native=True)
                    normalized = imprint.cells(self.gray, self.text, direction)
                    digest = hashlib.sha256()
                    for (code, tile), (other, vector) in zip(native, normalized, strict=True):
                        self.assertEqual(code, other)
                        digest.update(code.to_bytes(4, "little"))
                        digest.update(tile.tobytes())
                        np.testing.assert_array_equal(vector, imprint.normalize_cell(tile))
                    self.assertEqual(digest.hexdigest(), expected[direction or "vertical"])
            self.assertEqual(align.call_count, 1)

    def test_failed_or_nested_read_does_not_reuse_another_crop(self):
        blank = np.full_like(self.gray, 255)
        with imprint.share_cell_alignment(self.gray, self.text):
            first = imprint.cells(self.gray, self.text)
            with self.assertRaises(ValueError):
                with imprint.share_cell_alignment(blank, self.text):
                    self.assertEqual(imprint.cells(blank, self.text), [])
                    raise ValueError("cancelled read")
            self.assertIs(imprint.cells(self.gray, self.text), first)
            self.assertEqual(imprint.cells(self.gray, "　"), [])
        self.assertIsNot(imprint.cells(self.gray, self.text), first)

    def test_confident_opposite_direction_requires_four_visible_letters(self):
        horizontal = [(ord("春"), self.gray[:8, :8])] * 4
        vertical = [(ord("夏"), self.gray[:8, :8])] * 4
        for cost, count, expected in [(0.3, 4, "春"), (1.0, 4, "夏"), (0.3, 3, "夏")]:
            candidates = {False: (cost, horizontal[:count]), True: (1.2, vertical)}
            with self.subTest(cost=cost, count=count), patch.object(imprint, "_align_cells", return_value=candidates):
                with imprint.share_cell_alignment(self.gray, self.text):
                    tiles = imprint.cells(self.gray, self.text, "vertical", native=True)
                    self.assertEqual([code for code, _ in tiles], [ord(expected)] * 4)

    def test_word_encoder_trims_cpu_batches_and_preserves_directml_width(self):
        strips = [np.ones((40, width), dtype=np.float32) for width in (80, 120)]
        for device, width in [("CPUExecutionProvider", 120), ("DmlExecutionProvider", 280)]:
            session = unittest.mock.Mock()
            session.get_providers.return_value = [device, "CPUExecutionProvider"]
            session.run.return_value = [np.ones((2, 3), np.float32), np.ones((2, 1), np.float32)]
            print_sampling.encode_words(session, strips)
            inputs = session.run.call_args.args[1]
            self.assertEqual(inputs["img"].shape, (2, 1, 40, width))
            np.testing.assert_array_equal(inputs["cols"], [10, 15])

    def test_confirmed_horizontal_chapter_keeps_declared_rows_and_leaves_vertical_regions_independent(self):
        row = [(ord("春"), self.gray[:8, :8])] * 4
        column = [(ord("夏"), self.gray[:8, :8])] * 4
        with patch.object(imprint, "_align_cells", return_value={False: (1.3, row), True: (.18, column)}):
            with imprint.share_cell_alignment(self.gray, self.text, preserve_horizontal=True):
                self.assertEqual(imprint.cells(self.gray, self.text, "horizontal", native=True)[0][0], ord("春"))
                self.assertEqual(imprint.cells(self.gray, self.text, "vertical", native=True)[0][0], ord("夏"))
            with imprint.share_cell_alignment(self.gray, self.text):
                self.assertEqual(imprint.cells(self.gray, self.text, "horizontal", native=True)[0][0], ord("夏"))

    def test_ink_runs_do_not_connect_across_row_boundaries(self):
        mask = np.array([[1, 1, 0, 1], [1, 0, 1, 1], [0, 0, 0, 0], [1, 1, 1, 1]], np.uint8)
        for lines in (mask, mask.T, mask[:, :1], np.zeros_like(mask)):
            expected = [end - start for row in lines for start, end in aligned.runs(row > 0)]
            np.testing.assert_array_equal(aligned.scanline_lengths(lines), expected)

    def test_print_atlas_channels_preserve_each_template_and_scan_order(self):
        rng = np.random.default_rng(45213)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        atlas = object.__new__(PrintAtlas)
        atlas.index = {12354: 0}
        atlas.face_count = 68
        atlas.tiles = rng.integers(0, 256, (1, atlas.face_count, 24, 24), dtype=np.uint8)
        for valid_count in (0, 1, 5, 65):
            atlas.aspects = np.full((1, atlas.face_count), np.nan, np.float32)
            indices = rng.choice(atlas.face_count, valid_count, replace=False)
            atlas.aspects[0, indices] = .15
            shapes, norms, ratios, valid = atlas.scan_variants(12354)
            expected = np.zeros_like(shapes)
            for i in indices:
                tile = atlas.tiles[0, i]
                thinner = cv2.addWeighted(tile, .48, cv2.erode(tile, kernel), .52, 0)
                thicker = cv2.addWeighted(tile, .48, cv2.dilate(tile, kernel), .52, 0)
                expected[i] = [ink_signature(cv2.GaussianBlur(view, (5, 5), blur))
                               for view in (thinner, tile, thicker) for blur in (.26, .92)]
            np.testing.assert_array_equal(shapes, expected)
            np.testing.assert_array_equal(norms, np.mean(expected ** 2, axis=-1))
            np.testing.assert_array_equal(ratios, np.nan_to_num(atlas.aspects[0]))
            np.testing.assert_array_equal(valid, np.isfinite(atlas.aspects[0]))

    def test_using_existing_patches_preserves_body_and_context_tiles(self):
        for gray in (self.gray, np.full_like(self.gray, 255)):
            patches = aligned.extract_patches(gray, self.text)
            expected = aligned.aligned(gray, self.text)
            with patch.object(aligned, "extract_patches", side_effect=AssertionError("duplicate extraction")):
                actual = aligned.aligned(gray, self.text, fallback=patches)
            np.testing.assert_array_equal(actual, expected)

    def test_missing_scripts_reuse_identical_encoder_inputs_in_the_original_order(self):
        rng = np.random.default_rng(17)
        views = rng.integers(0, 256, (4, 48, 48), dtype=np.uint8)
        tiles = [rng.random(576, dtype=np.float32) for _ in range(12)]

        class Encoder:
            def get_providers(self):
                return ["CPUExecutionProvider"]

            def run(self, outputs, inputs):
                x = inputs["img"]
                self.count = len(x)
                return [x[:, 0, 5, :8].copy(), inputs["cols"][:, None], x[:, 0, 19, :5]]

        encoder = Encoder()
        for text, count in [("", 1), ("あいうえおかきくけこ", 2), ("漢字列", 2), ("あ漢い字", 4)]:
            glyphs = list(zip(map(ord, text), tiles))
            with self.subTest(text=text):
                all_tiles = print_sampling.evenly_spaced(list(dict(glyphs).values())) or list(views)
                legacy = [print_sampling.make_word_strip(group) for group in (
                    views, all_tiles,
                    print_sampling.evenly_spaced([v for c, v in glyphs if c < 0x3400]) or all_tiles,
                    print_sampling.evenly_spaced([v for c, v in glyphs if c >= 0x3400]) or all_tiles,
                )]
                expected = print_sampling.encode_words(encoder, legacy)
                self.assertEqual(encoder.count, 4)
                strips = print_sampling.word_strips(views, glyphs)
                for original, current in zip(legacy, strips, strict=True):
                    np.testing.assert_array_equal(original, current)
                actual = print_sampling.encode_words(encoder, strips)
                self.assertEqual(encoder.count, count)
                for original, current in zip(expected, actual, strict=True):
                    np.testing.assert_array_equal(original, current)
