
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
import reletter_style as reletter


class EditorialReletterAssignmentTest(unittest.TestCase):
    def model(self, support):
        # Three examples recommend face 1, the remaining examples recommend face 2.
        # Face 1 is already needed by a stronger style in this chapter.
        model = object.__new__(reletter.ChapterReletter)
        model.count, model.bandwidth = 4, 1.0
        model.weight = np.array([.8, .8, .8, *support])
        model.examples = np.eye(4)[[0] * len(model.weight)].T
        targets = np.eye(4)[[1] * 3 + [2] * len(support)]
        model.transitions = [(0, np.ones(len(targets), dtype=bool), targets)]
        return model

    def test_calibrated_assignment_is_preserved_for_reference_readers(self):
        classes = np.array([1, 0, 0, 1], dtype=np.intp)
        scores = np.eye(4)[classes]
        model = self.model([.65, .6])
        self.assertEqual(model.assign(scores, classes).tolist(), [1, 2, 2, 1])
        self.assertEqual(model.assign(scores[1:3], classes[1:3]).tolist(), [1, 1])

    def test_recover_only_a_contested_fallback_that_depends_on_one_example(self):
        classes = np.array(([0, 1] * 80) + [0], dtype=np.intp)
        scores = np.eye(4)[classes]
        model = self.model([.65, .6])
        with reletter.track_print_collisions() as recovered:
            old = model.assign(scores, classes)
        np.testing.assert_array_equal(old, np.where(classes == 0, 2, 1))
        self.assertEqual(recovered, {2: 0})
        self.assertEqual([recovered.get(i, i) for i in old], classes.tolist())

        for support, labels in (([.65, .6, .6], classes), ([.65, .6], np.zeros(8, dtype=np.intp))):
            with reletter.track_print_collisions() as recovered:
                self.model(support).assign(np.eye(4)[labels], labels)
            self.assertEqual(recovered, {})

    def test_a_weak_source_or_a_face_already_used_elsewhere_cannot_be_restored(self):
        model = self.model([.65, .6])
        scores = np.array([[.4, .6, 0., 0.], [0., 1., 0., 0.]])
        model.examples = np.sqrt(scores[[0] * len(model.weight)]).T
        with reletter.track_print_collisions() as recovered:
            self.assertEqual(model.assign(scores, np.array([0, 1])).tolist(), [2, 1])
        self.assertEqual(recovered, {})

        model = self.model([.65, .6])
        model.bandwidth = .005
        scores = np.eye(4)[[0, 1, 0]]
        scores[2] = [.95, 0, 0, .05]
        with reletter.track_print_collisions() as recovered:
            self.assertEqual(model.assign(scores, np.array([0, 1, 3])).tolist(), [2, 1, 0])
        self.assertEqual(recovered, {})

    def test_nested_readers_do_not_share_alternatives(self):
        model = self.model([.65, .6])
        classes = np.array([0, 1], dtype=np.intp)
        with reletter.track_print_collisions() as outer:
            with self.assertRaises(RuntimeError):
                with reletter.track_print_collisions() as inner:
                    model.assign(np.eye(4)[classes], classes)
                    self.assertEqual(inner, {2: 0})
                    raise RuntimeError()
            self.assertEqual(outer, {})
            model.assign(np.eye(4)[classes], classes)
        self.assertEqual(outer, {2: 0})

