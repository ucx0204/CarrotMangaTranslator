import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
import thread_tuning as tuning


class EditorialFontThreadTuning(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.cache = Path(temp.name)
        self.path = Path("vision.onnx")
        env = patch.dict(os.environ, {
            "MGT_EDITORIAL_FONT_PROCESSORS": "8",
            "MGT_EDITORIAL_FONT_ENCODER_THREADS": "6",
            "MGT_EDITORIAL_FONT_CPU_MODEL": "unit-test-cpu",
            "MANGA_TRANSLATOR_FONT_MATCHING_THREADS": "",
        })
        env.start()
        self.addCleanup(env.stop)
        cpu_count = patch("inference_options.os.cpu_count", return_value=8)
        cpu_count.start()
        self.addCleanup(cpu_count.stop)
        self.addCleanup(setattr, tuning, "_database", None)
        tuning.configure(self.cache, "edition")

    def pick(self):
        return tuning.cpu_encoder_options(self.path).intra_op_num_threads

    def test_near_tie_prefers_fewer_threads_and_a_warm_cache_skips_all_probes(self):
        with patch.object(tuning, "measure", side_effect=lambda _, n, __: {2: 1.04, 4: 1, 6: 1.7}.get(n, 3)) as run:
            self.assertEqual(self.pick(), 2)
            self.assertGreater(run.call_count, 1)
            run.reset_mock()
            self.assertEqual(self.pick(), 2)
            run.assert_not_called()
            tuning.configure(self.cache, "different-edition")
            self.assertEqual(self.pick(), 2)
            self.assertGreater(run.call_count, 1)

    def test_concurrent_or_unwritable_cache_can_fall_back(self):
        with patch.object(tuning, "measure", return_value=1):
            self.pick()
        tuning.configure(self.cache, "new")
        db = sqlite3.connect(self.cache / "cpu-font-timing.sqlite3")
        try:
            db.execute("BEGIN IMMEDIATE")
            with patch.object(tuning, "measure") as run:
                self.assertEqual(self.pick(), 6)
                run.assert_not_called()
        finally:
            db.close()
        tuning.configure(self.cache / "cpu-font-timing.sqlite3", "new")
        self.assertEqual(self.pick(), 6)

    def test_manual_settings_and_single_cpu_skip_the_benchmark(self):
        with patch.object(tuning, "measure") as run:
            with patch.dict(os.environ, {"MGT_EDITORIAL_FONT_PROCESSORS": ""}):
                self.assertEqual(self.pick(), 6)
            with patch.dict(os.environ, {"MGT_EDITORIAL_FONT_PROCESSORS": "1", "MGT_EDITORIAL_FONT_ENCODER_THREADS": "1"}):
                self.assertEqual(self.pick(), 1)
            run.assert_not_called()

    def test_profiles_are_separate_for_cpu_model_and_available_processors(self):
        with patch.object(tuning, "measure", return_value=1) as run:
            self.pick()
            for changes in ({"MGT_EDITORIAL_FONT_CPU_MODEL": "other-cpu"},
                            {"MGT_EDITORIAL_FONT_PROCESSORS": "4", "MGT_EDITORIAL_FONT_ENCODER_THREADS": "3"}):
                with patch.dict(os.environ, changes):
                    tuning.configure(self.cache, "edition")
                    run.reset_mock()
                    self.pick()
                    self.assertGreater(run.call_count, 0)
                    for call in run.call_args_list:
                        self.assertLessEqual(call.args[1], int(os.environ["MGT_EDITORIAL_FONT_PROCESSORS"]))


if __name__ == "__main__":
    unittest.main()
