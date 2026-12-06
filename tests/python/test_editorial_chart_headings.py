import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
import chart_headings as charts


def entry(name, text, x, y, width=40, height=10):
    return charts.Entry(name, text, x, y, x + width, y + height)


class ChartHeadingTest(unittest.TestCase):
    def test_ranked_chart_requires_two_aligned_columns_and_four_rows(self):
        title = entry("title", "仕事の種類", 10, 4, 60, 12)
        note = entry("note", "参考資料と注記", 32, 90, 65, 8)
        rows = []
        for index in range(4):
            y = 24 + index * 16
            rows.extend([entry(f"rank-{index}", str(index + 1), 10, y, 8),
                         entry(f"name-{index}", "原因", 28, y, 22),
                         entry(f"value-{index}", "13件", 75, y, 22)])
        self.assertEqual(charts.headings([note, *rows, title]), {title})
        self.assertFalse(charts.headings([*rows[:-1], title, note]))
        self.assertFalse(charts.headings([r for r in [title, *rows] if "value" not in r.key]))

    def test_mixed_direction_and_single_source_evidence(self):
        blocks = [entry("title", "正常です", 10, 4, 65, 12)]
        blocks.extend(entry(str(i), "・点検", 10, 24 + i * 15, 55) for i in range(4))
        gray = np.full((110, 120), 250, np.uint8)
        page = {"blocks": [{"id": b.key, "sourceText": b.word, "sourceDirection": "horizontal",
                            "bboxSpace": "pixels", "bbox": {"x": b.left, "y": b.top,
                            "w": b.right - b.left, "h": b.height}} for b in blocks]}
        vec = np.array([1., 0.], dtype=np.float32)
        letters = {"正": [vec], "常": [vec]}
        with patch.object(charts, "printed_letters", return_value=letters):
            self.assertEqual(charts.chart_votes(page, gray, [letters, letters]), {"title"})
            self.assertFalse(charts.chart_votes(page, gray, [letters, {"正": [vec]}]))
            self.assertFalse(charts.chart_votes(page, gray, [letters, {"正": [-vec], "常": [-vec]}]))
            page["blocks"][1]["sourceDirection"] = "vertical"
            self.assertFalse(charts.chart_votes(page, gray, [letters, letters]))

    def test_empty_ink_and_unbound_asset(self):
        self.assertFalse(charts.printed_letters(np.full((20, 80), 255, np.uint8), "未確認"))
        self.assertFalse(charts.printed_letters(np.zeros((0, 0), np.uint8), "小"))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            self.assertIsNone(charts.load_headings(path))
            (path / "chart-headings.npz").write_bytes(b"unbound")
            charts.load_headings.cache_clear()
            self.assertIsNone(charts.load_headings(path))


if __name__ == "__main__":
    unittest.main()
