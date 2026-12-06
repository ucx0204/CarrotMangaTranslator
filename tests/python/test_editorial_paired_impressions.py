import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
import paired_impressions
from chapter_print_cache import has_horizontal_body
from explanation_context import opened_rule_area
import short_printed_lines


class PairedImpressionTest(unittest.TestCase):
    def test_horizontal_body_uses_physical_boxes_on_distinct_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "portrait.png"
            Image.new("L", (150, 600), 255).save(image)
            block = {"sourceText": "文字の形", "sourceDirection": "horizontal",
                     "bboxSpace": "normalized_1000", "bbox": {"w": 300, "h": 200}}
            pages = [{"id": key, "imagePath": image, "blocks": [block] * 3} for key in ("one", "two")]
            self.assertFalse(has_horizontal_body(pages))
            block["bbox"]["h"] = 30
            self.assertFalse(has_horizontal_body(pages[:1]))
            self.assertTrue(has_horizontal_body(pages))
            block["sourceDirection"] = "vertical"
            self.assertFalse(has_horizontal_body(pages))

    def test_short_line_requires_two_other_pages_and_preserves_the_family(self):
        light = {"id": "nanum-gothic", "weight": 400}
        bold = {"id": "nanum-gothic", "weight": 700}
        serif = {"id": "nanum-myeongjo", "weight": 400}
        block = {"sourceText": "そう", "sourceDirection": "horizontal",
                 "bboxSpace": "pixels", "bbox": {"x": 0, "y": 0, "w": 18, "h": 10}}
        settings = [(bold["id"], bold["weight"])]
        catalog = {(f["id"], f["weight"]): f for f in [light, bold, serif]}
        rows = [(page, dict(block, id=str(i)), style) for i, (page, style) in enumerate(
            [("one", light), ("two", light), ("one", light), ("three", light), ("three", serif)])]
        styles = [("kana", "kanji")]
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "page.png"
            Image.new("L", (18, 10), 255).save(image)
            pages = [{"id": key, "imagePath": image} for key in ("one", "two", "three")]
            with patch.object(short_printed_lines, "load_reader", return_value=(None, [], styles, (.9, .05))), \
                    patch.object(short_printed_lines, "score", return_value=[]), \
                    patch.object(short_printed_lines, "pick", return_value=(.98, .10, styles)):
                result = short_printed_lines.apply_short_lines(rows, pages, {0: [0, 1]}, settings, catalog, Path(directory))
            self.assertEqual([s for _, _, s in result], [light, light, light, bold, serif])

    def test_rule_pixel_count_matches_zero_border_opening_in_both_directions(self):
        patterns = ((np.arange(256)[:, None] >> np.arange(8)) & 1).astype(np.uint8)
        for length in (5, 6, 7, 8, 9):
            for axis in (0, 1):
                mask = patterns.T if axis else patterns
                kernel = np.ones((length, 1) if axis else (1, length), np.uint8)
                expected = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel, borderType=cv2.BORDER_CONSTANT, borderValue=0)
                self.assertEqual(opened_rule_area(mask, axis, length), int(expected.sum()))

    def test_same_page_repeats_do_not_establish_a_chapter_style(self):
        usual = {"id": "nanum-myeongjo", "weight": 700}
        heavier = {"id": "nanum-myeongjo", "weight": 800}
        block = {"sourceText": "文字の形", "sourceDirection": "horizontal",
                 "bboxSpace": "pixels", "bbox": {"x": 2, "y": 2, "w": 50, "h": 12}}
        settings = [(heavier["id"], heavier["weight"])]
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "page.png"
            Image.new("L", (60, 20), 255).save(image)
            pages = [{"id": key, "imagePath": image} for key in ("one", "two")]
            with patch.object(paired_impressions, "load_pairs", return_value=({}, settings)), \
                    patch.object(paired_impressions, "recognize", return_value=0):
                for ids, pick in [(("one", "one"), usual), (("one", "two"), heavier)]:
                    rows = [(key, dict(block, id=str(i)), usual) for i, key in enumerate(ids)]
                    got = paired_impressions.apply_pairs(rows, pages, [usual, heavier], (), None)
                    self.assertEqual([(p, b) for p, b, _ in got], [(p, b) for p, b, _ in rows])
                    self.assertEqual([f for _, _, f in got], [pick, pick])

    def test_vertical_chapter_skips_horizontal_models_and_images(self):
        rows = [("page", {"sourceDirection": "vertical"}, {"id": "ridi-batang", "weight": 400})]
        with patch.object(paired_impressions, "load_pairs", side_effect=AssertionError("unneeded model")):
            self.assertIs(paired_impressions.apply_pairs(rows, [], [], (), None), rows)
