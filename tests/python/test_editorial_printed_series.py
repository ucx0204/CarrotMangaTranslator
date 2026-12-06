from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
from printed_series import installed_archive, print_candidates, recognize


class PrintedSeriesTest(unittest.TestCase):
    def setUp(self):
        codes = list(range(16))
        positive = np.tile([1., 0.], (16, 1))
        negative = np.tile([0., 1.], (16, 1))
        self.glyphs = (codes, positive)
        self.blocks = [(page, {}) for page in ("one", "two")]
        self.archive = {
            "lookup": {code: code for code in codes},
            "projection": np.eye(2), "background": np.zeros((16, 2)), "policy": [16, .4, .2],
            "residual": np.concatenate([positive, negative]), "series": np.repeat([0, 1], 16),
            "glyph": np.tile(codes, 2), "votes": np.array([[[1]], [[0]]]),
            "excludes": [["0", "previous-source"]],
        }

    def test_repeated_text_on_one_page_cannot_supply_an_independent_sample(self):
        single_page = [self.blocks[0], self.blocks[0]]
        self.assertIsNone(recognize(self.archive, single_page, [self.glyphs] * 2, set()))
        self.assertEqual(recognize(self.archive, self.blocks, [self.glyphs] * 2, set()), 0)
        self.assertIsNone(recognize(self.archive, self.blocks, [self.glyphs] * 2, {"previous-source"}))

    def test_competing_prints_and_an_unrelated_font_catalog_abstain(self):
        self.archive["residual"][16:] = self.archive["residual"][:16]
        self.assertIsNone(recognize(self.archive, self.blocks, [self.glyphs] * 2, set()))
        self.assertIsNone(installed_archive([{"id": "different", "weight": 400}]))

    def test_adjusted_margin_can_only_propose_a_conditional_match(self):
        self.archive["residual"][16:] = [0.86, 0.51]
        self.archive["offsets"] = [0.04, 0.09]
        self.assertEqual(print_candidates(self.archive, self.blocks, [self.glyphs] * 2, set()), (None, 0))
        self.assertEqual(print_candidates(self.archive, self.blocks, [self.glyphs] * 2, {"previous-source"}), (None, None))
        self.archive["residual"][16:] = [0.5, 0.86]
        self.assertEqual(print_candidates(self.archive, self.blocks, [self.glyphs] * 2, set()), (0, None))
