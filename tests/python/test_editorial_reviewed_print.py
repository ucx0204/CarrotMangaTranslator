import json
import sys
import tempfile
import unittest
from itertools import permutations
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "font-editorial"))
from reviewed_print import assign_print_groups, load_reference, print_weights, reference_key
from reviewed_print_reference import evaluate_previous, select_samples
from series_style import file_digest, scope_file


class ReviewedPrintTest(unittest.TestCase):
    def test_distinct_groups_maximize_the_joint_score(self):
        earlier = np.array([0, 1, 2, 1])
        labels = np.array([1, 1, 0, 2])
        current = np.array([0, 1, 0, 2])
        probabilities = np.array([[.15, .8, .05], [.2, .7, .1], [.3, .65, .05], [.6, .3, .1]])
        merit = np.eye(3) * 1e-8
        for i in range(3):
            local = probabilities[current == i].mean(0)
            selected = labels[earlier == i]
            posterior = (np.bincount(selected, minlength=3) + 2 * local) / (2 + len(selected))
            merit[i] += np.sqrt(sum(current == i)) * (.8 * local + .2 * posterior + .15 * np.eye(3)[i])
        best = max(permutations(range(3)), key=lambda p: sum(merit[i, j] for i, j in enumerate(p)))
        result = assign_print_groups(current, probabilities, earlier, labels, .15)
        np.testing.assert_array_equal(result, np.asarray(best)[current])

    def test_identical_ink_and_single_previous_page_abstain(self):
        ink = np.zeros((17, 576), dtype=np.float32)
        ids = select_samples(ink)
        self.assertEqual(len(set(ids)), 10)
        np.testing.assert_array_equal(ids, select_samples(ink))
        np.testing.assert_allclose(print_weights(ink[:10], ink[10:]), .1)
        strength, delta = evaluate_previous(ink[:2], np.array(["p", "p"]), np.array([1, 1]), np.array([0, 2]), 3)
        self.assertEqual(strength, .32)
        np.testing.assert_equal(delta, 0)

    def test_references_are_bound_to_target_model_and_disjoint_pages(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            f = root / "stage.npz"
            np.savez(f, ink=np.ones((1, 576)), native=np.array([0]), labels=np.array([1]),
                     advantage=np.array([1]), strength=.15)
            digest = file_digest(f)
            f.rename(root / (digest + ".npz"))
            key = reference_key("model")
            pointer = scope_file(root, key, "work", "later")
            ref = dict(key=key, chapter="earlier", target="later", work="work", pages=["first-page"], sha256=digest)
            pointer.write_text(json.dumps(ref), encoding="utf-8")
            self.assertIsNone(load_reference(root, ("other", "later"), "model", [], 2))
            self.assertIsNone(load_reference(root, ("work", "later"), "other model", [], 2))
            np.testing.assert_array_equal(load_reference(root, ("work", "later"), "model", ["next"], 2)["labels"], [1])
            with self.assertRaises(ValueError):
                load_reference(root, ("work", "later"), "model", ["first-page"], 2)
            for change in ({"target": "different"}, {"chapter": "later"}, {"sha256": "../unsafe"}):
                pointer.write_text(json.dumps({**ref, **change}), encoding="utf-8")
                with self.assertRaises(ValueError):
                    load_reference(root, ("work", "later"), "model", [], 2)
            pointer.write_text(json.dumps(ref), encoding="utf-8")
            (root / (digest + ".npz")).write_bytes(b"damaged")
            with self.assertRaises(ValueError):
                load_reference(root, ("work", "later"), "model", [], 2)


if __name__ == "__main__":
    unittest.main()
