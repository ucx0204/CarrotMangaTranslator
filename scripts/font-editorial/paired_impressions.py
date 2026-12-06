"""Read the same two printed characters in competing typefaces before changing their Korean setting."""
from collections import defaultdict
from functools import lru_cache
import math
from pathlib import Path
import unicodedata

import cv2
import numpy as np
from PIL import Image

from series_style import file_digest


DIGEST = "0b57210673c0ae71e9689de296b4705d759a116f29cf312658ac85669dfe6233"


@lru_cache(maxsize=1)
def load_pairs(directory):
    path = directory / "paired-impressions.npz"
    if not path.is_file() or file_digest(path) != DIGEST:
        return None
    with np.load(path, allow_pickle=False) as data:
        pairs, faces, widths = data["pair"], data["source"], data["width"]
        inks, classes = data["ink"], data["classes"]
        settings = [(str(f), int(w)) for f, w in zip(data["family"], data["weight"], strict=True)]
    bank = defaultdict(list)
    for i, pair in enumerate(pairs):
        a, b = (int(ord(c) >= 0x3400) for c in pair)
        eligible = (classes[:, a] == faces[i, 0]) & (classes[:, b] == faces[i, 1])
        bank[str(pair)].append((eligible, np.ascontiguousarray(inks[i, :, :widths[i]])))
    return bank, settings


def line_strips(gray):
    if gray.size < 64:
        return []
    if np.median(gray) < 120:
        gray = 255 - gray
    low, high = np.percentile(gray, [3, 88])
    ink = ((high - gray.astype(np.float32)) * 255 / max(64, high - low)).clip(0, 255).astype(np.uint8)
    visible = (ink > 90).sum(1) > max(1, gray.shape[1] * .012)
    ends = np.diff(np.r_[False, visible, False].astype(np.int8))
    spans = list(zip(np.flatnonzero(ends == 1), np.flatnonzero(ends == -1)))
    if not spans:
        return []
    tallest = max(b - a for a, b in spans)
    strips = []
    for a, b in spans:
        height = b - a
        if height < max(6, .54 * tallest) or 1.15 * height > ink.shape[1]:
            continue
        for size in (20, 23, 26):
            width = round(ink.shape[1] * size / height)
            if 16 <= width <= 950:
                interpolation = cv2.INTER_AREA if height >= size else cv2.INTER_LINEAR
                strip = cv2.resize(ink[a:b], (width, size), interpolation=interpolation)
                strips.append(np.pad(strip, ((4, 4), (3, 3))))
    return strips


def recognize(gray, text, bank, class_count):
    text = unicodedata.normalize("NFKC", text)
    keys = list(dict.fromkeys(a + b for a, b in zip(text, text[1:]) if a + b in bank))
    if len(keys) < 3:
        return None
    if len(keys) > 14:
        keys = [keys[i] for i in np.linspace(0, len(keys) - 1, 14).round().astype(int)]
    strips = line_strips(gray)
    if not strips:
        return None
    support = np.zeros(class_count)
    distinct = 0
    for key in keys:
        comparisons = []
        for eligible, tile in bank[key]:
            scores = (cv2.minMaxLoc(cv2.matchTemplate(strip, tile, cv2.TM_CCOEFF_NORMED))[1]
                      for strip in strips if strip.shape[0] >= tile.shape[0] and strip.shape[1] >= tile.shape[1])
            comparisons.append((max(scores, default=0.0), eligible))
        comparisons.sort(key=lambda row: -row[0])
        score, eligible = comparisons[0]
        advantage = round(score - comparisons[1][0], 5)
        score = round(score, 5)
        if score >= .86 and advantage >= .10 and eligible.any():
            support += eligible * min(.25, advantage) * (score - .86 + .06)
            distinct += 1
    if distinct < 3:
        return None
    winners = np.flatnonzero(support == support.max())
    return int(winners[0]) if len(winners) == 1 else None


def apply_pairs(rows, pages, choices, glyphs, caption_digest, context_digest=None, short_digest=None, chart_digest=None,
                directory=Path(__file__).parent):
    # The reference impressions were printed in horizontal lines. Their geometry matters.
    if not rows or sum(b.get("sourceDirection") == "horizontal" for _, b, _ in rows) < .7 * len(rows):
        return rows
    from caption_evidence import caption_setting, load_caption_verifier

    pairs = load_pairs(directory)
    if pairs is None:
        return rows
    captions = load_caption_verifier(directory) if caption_digest else None
    bank, settings = pairs
    catalog = {(v["id"], v["weight"]): v for v in choices}
    by_page = defaultdict(list)
    for i, (page, block, _) in enumerate(rows):
        if block.get("sourceDirection") == "horizontal":
            by_page[page].append((i, block))
    chart = None
    chart_rows = []
    if chart_digest:
        from chart_headings import load_headings, chart_votes

        chart = load_headings(directory)
    seen_prints = defaultdict(list)
    proposed = defaultdict(list)
    corroborated = defaultdict(set)
    caption_votes = defaultdict(list)
    fallback_votes = defaultdict(list)
    if context_digest:
        from explanation_context import page_votes
    for page in pages:
        if page["id"] not in by_page:
            continue
        with Image.open(page["imagePath"]) as image:
            gray = np.asarray(image.convert("L"))
            rgb = np.asarray(image.convert("RGB")) if captions is not None or context_digest else None
        height, width = gray.shape
        if chart and chart[0] in catalog:
            accepted = chart_votes(page, gray, chart[1])
            chart_rows.extend(i for i, b in by_page[page["id"]]
                              if b["id"] in accepted and b.get("textRole", "ordinary") == "ordinary")
        if context_digest:
            page_votes(directory, page, by_page[page["id"]], gray, rgb, fallback_votes)
        for i, block in by_page[page["id"]]:
            b = block["bbox"]
            sx, sy = (1, 1) if block.get("bboxSpace") == "pixels" else (width / 1000, height / 1000)
            left, top = max(0, math.floor(b["x"] * sx)), max(0, math.floor(b["y"] * sy))
            right = min(width, math.ceil((b["x"] + b["w"]) * sx))
            bottom = min(height, math.ceil((b["y"] + b["h"]) * sy))
            if captions is not None and block.get("textRole", "ordinary") == "ordinary":
                typ = caption_setting(rgb[top:bottom, left:right], block["sourceText"], captions)
                if typ in catalog:
                    caption_votes[typ].append((page["id"], i))
            index = recognize(gray[top:bottom, left:right], block["sourceText"], bank, len(settings))
            if index is not None:
                seen_prints[index].append(i)
            if index is not None and settings[index] in catalog:
                proposed[index].append(i)
                corroborated[index].add(page["id"])
    result = list(rows)
    for typ, votes in fallback_votes.items():
        if typ in catalog and len({page for page, _ in votes}) >= 2:
            for _, i in votes:
                result[i] = (*rows[i][:2], catalog[typ])
    if short_digest:
        from short_printed_lines import apply_short_lines
        result = apply_short_lines(result, pages, seen_prints, settings, catalog, directory)
    for index, positions in proposed.items():
        if len(corroborated[index]) >= 2:
            for i in positions:
                result[i] = (*rows[i][:2], catalog[settings[index]])
    from contrasting_letters import spread
    anchors = {index: positions for index, positions in proposed.items() if len(corroborated[index]) >= 2}
    result = spread(result, glyphs, anchors, directory, settings, catalog)
    for typ, votes in caption_votes.items():
        if len({page for page, _ in votes}) >= 2:
            for _, i in votes:
                result[i] = (*result[i][:2], catalog[typ])
    for i in chart_rows:
        result[i] = (*result[i][:2], catalog[chart[0]])
    return result
