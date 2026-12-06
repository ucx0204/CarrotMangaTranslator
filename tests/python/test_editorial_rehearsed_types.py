from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
from rehearsed_types import load_sample, rehearse, save_sample
from series_print_palette import registered_palette, series_palette


class EarlierPageRehearsal(unittest.TestCase):
    def test_one_prior_assigns_the_same_distinct_faces_across_chapter_compositions(self):
        rng = np.random.default_rng(1401)
        a, b = rng.normal(size=(2, 576)).astype(np.float32)
        ink = np.stack([a, b, a, b])
        groups = np.array([0, 1, 0, 1])
        labels = 1 - groups
        palette = series_palette(ink, np.array([0, 0, 1, 1]), groups, labels,
                                 ink.copy(), groups, np.ones(4), 3)
        np.testing.assert_array_equal(palette, [1, 0, 2])
        np.testing.assert_array_equal(palette[[0, 1, 0]], [1, 0, 1])
        np.testing.assert_array_equal(palette[[2, 1, 0, 1]], [2, 0, 1, 0])

    def test_unrelated_model_cannot_use_the_series_gallery(self):
        with self.assertRaisesRegex(ValueError, "does not match"):
            registered_palette(Path("missing.npz"), "other model", None, None, None, None, 38)

    def test_equal_earlier_choices_keep_the_confirmed_rule(self):
        ink = np.arange(4 * 576, dtype=np.float32).reshape(4, 576)
        labels = np.array([0, 1, 0, 1])
        self.assertEqual(rehearse(ink, np.array([0, 0, 1, 1]), labels, labels, np.array(["a", "b"])), 1)

    def test_held_pages_can_select_ink_evidence_over_the_original_choice(self):
        rng = np.random.default_rng(107)
        ink = np.repeat(rng.normal(size=(2, 576)), 4, axis=0).astype(np.float32)
        labels = np.repeat([0, 1], 4)
        choice = rehearse(ink, np.tile([0, 1, 2, 3], 2), np.full(8, 2), labels, np.array(["a", "b", "c"]))
        self.assertGreaterEqual(choice, 2)

    def test_cached_sample_is_bound_to_actual_inputs_and_rejects_invalid_dimensions(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "prev.npz"
            ink = np.full((2, 576), .4, dtype=np.float32)
            pages = np.array([0, 1])
            save_sample(f, "source", ink, pages, pages, pages, 1)
            self.assertIsNone(load_sample(f, "edited", 2))
            sample = load_sample(f, "source", 2)
            np.testing.assert_array_equal(sample[0], ink)
            self.assertEqual(sample[-1], 1)
            save_sample(f, "source", ink, pages, pages, np.array([0, 2]), 1)
            self.assertIsNone(load_sample(f, "source", 2))
            f.write_bytes(b"incomplete")
            self.assertIsNone(load_sample(f, "source", 2))
