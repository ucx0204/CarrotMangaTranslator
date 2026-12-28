from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
from chapter_print_cache import ChapterPrintCache, chapter_record_digest
from confirmed_types import cache_key


class ChapterPrintCacheTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        for name in ("model-seal.json", "imprint-seal.json", "scan-one", "scan-two"):
            (self.dir / name).write_text(name)
        self.pages = [
            {"id": p, "imagePath": str(self.dir / p), "blocks": [
                {"id": "one", "sourceText": "朝", "bbox": {"x": 10, "y": 5, "w": 10, "h": 15}}
            ]} for p in ("scan-one", "scan-two")
        ]
        self.styles = [{"id": "a", "weight": 400}, {"id": "a", "weight": 700}]
        self.matcher = SimpleNamespace(version="editorial-reletter-v9", policy={"choices": self.styles},
                                       print_style=SimpleNamespace(model_hash="a"))

    def cache(self, pages=None, chapter="one"):
        return ChapterPrintCache(self.dir, self.dir, self.matcher, {
            "workId": "work", "chapterId": chapter, "pages": self.pages if pages is None else pages,
        })

    def test_two_pages_bind_the_source_before_any_earlier_lettering_is_applied(self):
        cache = self.cache()
        self.assertIsNone(cache.read())
        rows = [(p["id"], p["blocks"][0], s) for p, s in zip(self.pages, self.styles)]
        cache.observe(self.pages[:1])
        cache.store(rows)
        self.assertFalse(cache.path.exists())
        cache.observe(self.pages[1:])
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(cache.store, (rows, rows)))
        self.assertEqual(self.cache().read(), rows)
        self.assertNotIn("sourceText", cache.path.read_text())
        self.assertIsNone(self.cache(list(reversed(self.pages))).read())
        self.assertIsNone(self.cache(chapter="elsewhere").read())
        self.matcher.print_style.model_hash = "b"
        self.assertIsNone(self.cache().read())
        self.matcher.print_style.model_hash = "a"
        self.pages[0]["blocks"][0]["bbox"]["x"] += 1
        self.assertIsNone(self.cache().read())
        self.pages[0]["blocks"][0]["bbox"]["x"] -= 1
        (self.dir / "scan-one").write_text("new scan")
        self.assertIsNone(self.cache().read())

    def test_modified_source_during_inference_and_damaged_records_recompute(self):
        cache = self.cache()
        self.assertFalse(cache.observe(self.pages[1:]))
        self.assertTrue(cache.observe(self.pages))
        (self.dir / "scan-two").write_text("replacement")
        cache.store([(p["id"], p["blocks"][0], self.styles[1]) for p in self.pages])
        self.assertFalse(cache.path.exists())
        cache.path.parent.mkdir()
        for record in ("[]", "{", "x" * 9000, json.dumps(dict(source=cache.identity,
                           choices=[0, -1], digest=cache_key([cache.identity, [0, -1]])))):
            cache.path.write_text(record)
            self.assertIsNone(cache.read())

    def test_print_reference_is_bound_to_the_cached_source_choices(self):
        cache = self.cache()
        cache.print_series = 2
        cache.observe(self.pages)
        rows = [(p["id"], p["blocks"][0], self.styles[0]) for p in self.pages]
        cache.store(rows)
        restored = self.cache()
        self.assertEqual(restored.read(), rows)
        self.assertEqual(restored.print_series, 2)
        record = json.loads(cache.path.read_text())
        record["printSeries"] = 3
        cache.path.write_text(json.dumps(record))
        self.assertIsNone(self.cache().read())

    def test_cached_alternative_preserves_the_cast_used_for_previous_page_reviews(self):
        original = [(p["id"], p["blocks"][0], self.styles[0]) for p in self.pages]
        automatic = [(p["id"], p["blocks"][0], self.styles[1]) for p in self.pages]
        cache = self.cache()
        cache.observe(self.pages)
        cache.alternatives = {0: 1}
        cache.store(original)
        self.assertEqual(cache.unreviewed_choices(original), automatic)
        restored = self.cache()
        rows = restored.read()
        self.assertEqual(rows, original)
        self.assertEqual(restored.unreviewed_choices(rows), automatic)
        self.assertEqual(restored.read(), original)
        record = json.loads(cache.path.read_text())
        record["alternatives"] = []
        cache.path.write_text(json.dumps(record))
        self.assertIsNone(self.cache().read())
        for invalid in (None, [0], [[0, False]], [[2, 1]], [[0, -1]]):
            record["alternatives"] = invalid
            record["digest"] = chapter_record_digest(record)
            cache.path.write_text(json.dumps(record))
            self.assertIsNone(self.cache().read())

    def test_only_a_strong_hit_on_distinct_originals_from_the_same_work_can_confirm_a_candidate(self):
        donor = self.cache()
        donor.print_series = 2
        donor.observe(self.pages)
        rows = [(p["id"], p["blocks"][0], self.styles[0]) for p in self.pages]
        donor.store(rows)
        prior = dict(workId="work", chapterId="one", pages=self.pages, blockCount=2)
        target_pages = []
        for p in self.pages:
            path = self.dir / ("next-" + p["id"])
            path.write_text(path.name)
            target_pages.append(dict(p, id=path.name, imagePath=str(path)))
        target = self.cache(target_pages, "two")
        target.candidate_series = 2
        self.assertIsNone(target.series_for(None))
        self.assertIsNone(target.series_for(dict(prior, workId="another")))
        self.assertIsNone(target.series_for(dict(prior, chapterId="two")))
        self.assertEqual(target.series_for(prior), 2)
        target.observe(target_pages)
        target.store([(p["id"], p["blocks"][0], self.styles[1]) for p in target_pages])
        target = self.cache(target_pages, "two")
        self.assertIsNotNone(target.read())
        self.assertEqual(target.series_for(prior), 2)
        self.assertIsNone(json.loads(target.path.read_text())["proof"])
        (self.dir / "scan-one").write_text("changed scan")
        self.assertIsNone(target.series_for(prior))
        (self.dir / "scan-one").write_text("scan-one")
        (self.dir / "next-scan-one").write_text("scan-one")
        duplicate = self.cache(target_pages, "two")
        duplicate.candidate_series = 2
        self.assertIsNone(duplicate.series_for(prior))
        donor.print_series = None
        donor.candidate_series = 2
        donor.store(rows)
        self.assertIsNone(target.series_for(prior))
