"""Reuse a complete chapter's source-only casting before applying current earlier-page corrections."""

import json
import os
import sys
from pathlib import Path
from functools import cached_property
from statistics import median
from PIL import Image

import cv2
import numpy as np
import onnxruntime as ort
import PIL

from confirmed_types import cache_key, write_cache_json
from series_style import file_digest


def has_horizontal_body(pages):
    eligible = [[b for b in p["blocks"] if b.get("textRole", "ordinary") == "ordinary"
                 and sum(not c.isspace() for c in b.get("sourceText", "")) >= 4
                 and b.get("bbox", {}).get("w", 0) > 0 and b["bbox"]["h"] > 0] for p in pages]
    count = sum(map(len, eligible))
    declared = sum(b.get("sourceDirection") == "horizontal" for blocks in eligible for b in blocks)
    if not count or declared < .8 * count:
        return False
    wide_pages = observed = 0
    for page, blocks in zip(pages, eligible, strict=True):
        if len(blocks) < 3:
            continue
        ratios = []
        unit_ratio = 1.
        if any(b.get("bboxSpace") != "pixels" for b in blocks):
            with Image.open(page["imagePath"]) as image:
                unit_ratio = image.width / image.height
        for block in blocks:
            bbox = block["bbox"]
            if block.get("bboxSpace") in (None, "normalized_1000", "pixels"):
                ratios.append(bbox["w"] / bbox["h"] * (1 if block.get("bboxSpace") == "pixels" else unit_ratio))
        if len(ratios) >= 3:
            observed += 1
            wide_pages += median(ratios) > 1
    return wide_pages >= 2 and 3 * wide_pages >= 2 * observed


def chapter_record_path(cache, scope):
    return cache / "chapter-print" / (cache_key(scope) + ".json")


def chapter_record_digest(record):
    fields = ("source", "choices", "printSeries", "candidateSeries", "proof", "alternatives")
    return cache_key([record[name] for name in fields])


class ChapterPrintCache:
    def __init__(self, cache, model, matcher, command, archive_digest=None):
        self.scope = (command["workId"], command["chapterId"])
        self.path = chapter_record_path(cache, self.scope)
        self.pages = command["pages"]
        self.blocks = [(p["id"], b) for p in self.pages for b in p["blocks"]]
        self.choices = matcher.policy["choices"]
        self.observed = 0
        self.alternatives = {}
        self.print_series = None
        self.candidate_series = None
        # The installed matcher has already verified the model chain. Also bind both independent glyph
        # seals and the worker implementation so a local app update cannot revive incompatible casts.
        scripts = [(p.name, file_digest(p)) for p in sorted(Path(__file__).parent.glob("*.py"))]
        self.runtime = cache_key([
            matcher.version, matcher.print_style.model_hash,
            file_digest(model / "model-seal.json"), file_digest(model / "imprint-seal.json"),
            scripts, sys.platform, sys.version, ort.__version__, cv2.__version__, np.__version__,
            PIL.__version__, os.environ.get("MGT_EDITORIAL_FONT_VISION_DEVICE", "cpu"), archive_digest,
        ])
        self.version = cache_key([self.runtime, self.scope])
        self.image_hashes = self.page_hashes()
        self.identity = self.fingerprint(self.image_hashes)

    @cached_property
    def horizontal_body(self):
        return has_horizontal_body(self.pages)

    def page_hashes(self):
        return [file_digest(Path(p["imagePath"])) for p in self.pages]

    def fingerprint(self, image_hashes):
        return cache_key([self.version, [
            (p["id"], digest, p["blocks"]) for p, digest in zip(self.pages, image_hashes, strict=True)
        ]])

    def read(self):
        try:
            if self.path.stat().st_size > record_limit(self.pages, len(self.blocks)):
                return None
            record = json.loads(self.path.read_text("utf8"))
            indexes = record["choices"]
            alternatives = record["alternatives"]
            series = record["printSeries"]
            candidate = record["candidateSeries"]
            if (record["source"] != self.identity or not isinstance(indexes, list)
                    or len(indexes) != len(self.blocks)
                    or any(s is not None and (type(s) is not int or s < 0) for s in (series, candidate))
                    or record["digest"] != chapter_record_digest(record)
                    or not isinstance(alternatives, list)
                    or any(not isinstance(pair, list) or len(pair) != 2 for pair in alternatives)
                    or any(type(i) is not int or not 0 <= i < len(self.choices) for pair in alternatives for i in pair)
                    or any(type(i) is not int or not 0 <= i < len(self.choices) for i in indexes)):
                return None
            self.alternatives = dict(alternatives)
            self.print_series = series
            self.candidate_series = candidate
            return [(p, b, self.choices[i]) for (p, b), i in zip(self.blocks, indexes, strict=True)]
        except (ValueError, OSError, TypeError, KeyError, RecursionError):
            return None

    def observe(self, pages):
        end = self.observed + len(pages)
        if self.pages[self.observed:end] != pages:
            return False
        self.observed = end
        return True

    def store(self, rows):
        if self.observed != len(self.pages) or [(p, b) for p, b, _ in rows] != self.blocks:
            return
        try:
            if self.fingerprint(self.page_hashes()) != self.identity:
                return
            catalog = {(s["id"], s["weight"]): i for i, s in enumerate(self.choices)}
            indexes = [catalog[s["id"], s["weight"]] for _, _, s in rows]
            proof = None
            if self.print_series is not None:
                page_ids = [p["id"] for p in self.pages]
                proof = dict(pages=page_ids, digest=cache_key([self.runtime, self.scope, self.identity,
                             self.print_series, page_ids, self.image_hashes]))
            record = dict(source=self.identity, choices=indexes, printSeries=self.print_series,
                          candidateSeries=self.candidate_series, proof=proof,
                          alternatives=list(self.alternatives.items()))
            record["digest"] = chapter_record_digest(record)
            write_cache_json(self.path, record)
        except (OSError, KeyError, ValueError):
            return

    def unreviewed_choices(self, rows):
        """Only use uncertain print alternatives without a review or matching archived series."""
        if not self.alternatives:
            return rows
        replacements = {(self.choices[i]["id"], self.choices[i]["weight"]): self.choices[j]
                        for i, j in self.alternatives.items()}
        return [(p, b, replacements.get((s["id"], s["weight"]), s)) for p, b, s in rows]

    def series_for(self, preceding):
        """Only an independent identification on distinct, still-present original pages may confirm a candidate."""
        if self.print_series is not None or self.candidate_series is None or not preceding:
            return self.print_series
        scope = preceding["workId"], preceding["chapterId"]
        if scope[0] != self.scope[0] or scope[1] == self.scope[1]:
            return None
        path = self.path.parent / (cache_key(scope) + ".json")
        try:
            pages = preceding["pages"]
            if path.stat().st_size > record_limit(pages, preceding["blockCount"]):
                return None
            record = json.loads(path.read_text("utf8"))
            if type(record["printSeries"]) is not int or record["printSeries"] != self.candidate_series:
                return None
            proof = record["proof"]
            if (record["candidateSeries"] is not None or chapter_record_digest(record) != record["digest"]
                    or not isinstance(proof, dict)):
                return None
            paths = {p["id"]: Path(p["imagePath"]) for p in pages}
            ids = proof["pages"]
            if (not isinstance(ids, list) or len(ids) < 2 or len(ids) != len(set(ids))
                    or set(paths).intersection(p["id"] for p in self.pages)):
                return None
            hashes = [file_digest(paths[i]) for i in ids]
            if set(hashes).intersection(self.image_hashes):
                return None
            if cache_key([self.runtime, scope, record["source"], self.candidate_series, ids, hashes]) == proof["digest"]:
                return self.candidate_series
        except (OSError, ValueError, KeyError, TypeError, RecursionError):
            pass
        return None


def record_limit(pages, blocks):
    return 2048 + 12 * blocks + sum(len(json.dumps(p["id"])) + 2 for p in pages)
