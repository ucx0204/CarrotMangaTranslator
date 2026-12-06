import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
from confirmed_types import apply_confirmed, confirmed_choices, confirmed_weight_steps, page_votes, reference_votes


class ConfirmedTypesTest(unittest.TestCase):
    choices = [{"id": f, "weight": 400} for f in ("a", "b", "c")]
    catalog = {(f["id"], 400): i for i, f in enumerate(choices)}

    def test_repeats_on_one_page_and_collisions(self):
        row = {"fontFamily": "b", "fontWeight": 400}
        rows = [("first", row, self.choices[0])] * 20
        one = page_votes(rows, self.catalog)
        np.testing.assert_array_equal(confirmed_choices(one, np.array([0, 0])), [0, 0])
        votes = page_votes(rows + [("second", row, self.choices[0])], self.catalog)
        np.testing.assert_array_equal(confirmed_choices(votes, np.array([0, 0, 2])), [1, 1, 2])
        # B already represents an independent print group with no change in its earlier examples.
        np.testing.assert_array_equal(confirmed_choices(votes, np.array([0, 1])), [0, 1])

    def test_cache_follows_actual_source_and_edits_and_excludes_shared_images(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            inputs = []
            for n in range(3):
                f = root / str(n)
                f.write_bytes(bytes([n]) * 10)
                inputs.append(dict(id=str(n), imagePath=str(f), blocks=[dict(fontFamily="b", fontWeight=400)]))
            ref = dict(workId="w", chapterId="prev", pages=inputs[:2])
            calls = []
            def predict(chapter, **_):
                calls.append(1)
                return [(p["id"], p["blocks"][0], self.choices[0]) for p in chapter["pages"]]
            m = SimpleNamespace(print_style=SimpleNamespace(model_hash="test"), policy=dict(choices=self.choices), styles_for=predict)
            def get():
                return reference_votes(m, root, ref, "w", "current", inputs[2:])
            self.assertEqual(get()[0, 1], 2)
            self.assertEqual(get()[0, 1], 2)
            self.assertEqual(len(calls), 1)
            inputs[1]["blocks"][0]["fontFamily"] = "c"
            self.assertEqual(get()[0, 2], 1)
            cached, = (root / "confirmed-types").glob("*.json")
            cached.write_text(json.dumps({"unexpected": True}), "utf-8")
            self.assertEqual(get()[0, 2], 1)
            self.assertEqual(len(calls), 3)
            Path(inputs[2]["imagePath"]).write_bytes(Path(inputs[0]["imagePath"]).read_bytes())
            self.assertIsNone(get())
            self.assertIsNone(reference_votes(m, root, ref, "other", "current", []))
            self.assertIsNone(reference_votes(m, root, ref, "w", "prev", []))

    def test_consistent_steps_preserve_the_series_weight_order(self):
        choices = [{"id": "serif", "weight": w} for w in (800, 400, 700)]
        choices += [{"id": "other", "weight": 400}]
        votes = np.zeros((4, 4))
        votes[1, 2] = 7
        votes[2, 0], votes[2, 2] = 3, 2
        votes[0, 0] = 2
        rows = [("page", {"id": i}, choices[i]) for i in (1, 2, 0, 3)]
        selected, changed = apply_confirmed(rows, votes, choices)
        self.assertTrue(changed)
        self.assertEqual([face["weight"] for _, _, face in selected], [700, 800, 800, 400])
        self.assertEqual(selected[-1], rows[-1])
        votes[2, 0] = 2
        np.testing.assert_array_equal(confirmed_weight_steps(votes, choices), np.arange(4))

    def test_a_lighter_offset_requires_two_adjacent_same_family_steps(self):
        choices = [{"id": "serif", "weight": w} for w in (400, 700, 800)]
        choices.append({"id": "other", "weight": 400})
        votes = np.zeros((4, 4))
        votes[2, 1], votes[1, 0] = 4, 3
        np.testing.assert_array_equal(confirmed_weight_steps(votes, choices), [0, 0, 1, 3])
        votes[1, 3] = 1
        np.testing.assert_array_equal(confirmed_weight_steps(votes, choices), np.arange(4))
