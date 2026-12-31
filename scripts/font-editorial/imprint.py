"""Align Japanese text to estimated glyph cells, then compare occurrences of the same glyph."""

import math
import unicodedata
from contextlib import contextmanager
from contextvars import ContextVar
import cv2
import numpy as np
import editorial_raster
from aligned import runs


def style_char(c):
    return (
        "ぁ" <= c <= "ゖ" or "ァ" <= c <= "ヺ" or "㐀" <= c <= "鿿"
    ) and c not in "ー一ノへハいこくつしりろソレトニ"


def normalize_cell(tile):
    points = np.argwhere(tile > 64)
    if len(points) < 8:
        return None
    y, x = points.min(0)
    yy, xx = points.max(0) + 1
    tile = tile[y:yy, x:xx]
    h, w = tile.shape
    if min(h, w) < 4 or not 0.36 < w / h < 2.3:
        return None
    f = 22 / max(w, h)
    ww, hh = max(1, round(w * f)), max(1, round(h * f))
    result = np.zeros((24, 24), np.float32)
    x, y = (24 - ww) // 2, (24 - hh) // 2
    result[y : y + hh, x : x + ww] = cv2.resize(
        tile, (ww, hh), interpolation=cv2.INTER_AREA if f < 1 else cv2.INTER_LINEAR
    )
    result = cv2.GaussianBlur(result, (3, 3), 0.6)
    v = result.ravel()
    v -= v.mean()
    v /= max(np.linalg.norm(v), 1.0)
    return v


def _align_cells(gray, text, directions, source=None):
    chars = [ch for ch in unicodedata.normalize("NFKC", text) if not ch.isspace()]
    if not chars or len(chars) > 180:
        return {}
    if source is not None:
        normalized, mask, lo, hi = source
        regions = editorial_raster.impressions(mask, len(chars))
        if regions is not None:
            if not regions:
                return {}
            levels = np.arange(256, dtype=np.float32)
            lut = np.clip((hi - levels) * 255 / max(48, hi - lo), 0, 255)
            ink = cv2.LUT(normalized, lut.astype(np.uint8))
            possible = {}
            for vertical in directions:
                if vertical in regions:
                    score, boxes = regions[vertical]
                    glyphs = [
                        (ord(ch), ink[y:yy, x:xx])
                        for ch, (x, y, xx, yy) in zip(chars, boxes, strict=True)
                        if style_char(ch)
                    ]
                    possible[vertical] = score, glyphs
            return possible
    _, mask = cv2.threshold(
        np.ascontiguousarray(gray), 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU
    )
    if mask.mean() > 127.5:
        mask = 255 - mask
        gray = 255 - gray
    lo, hi = np.percentile(gray, [2, 90])
    ink = np.clip(
        (hi - gray.astype(np.float32)) * 255 / max(48, hi - lo), 0, 255
    ).astype(np.uint8)
    possible = {}
    for vertical in directions:
        mat = mask if vertical else mask.T
        across = np.count_nonzero(mat, axis=0)
        spans = runs(across > max(0, mat.shape[0] * 0.012))
        if not spans:
            continue
        largest = max(b - a for a, b in spans)
        spans = [(a, b) for a, b in spans if b - a >= max(4, largest * 0.53)]
        if vertical:
            spans = spans[::-1]
        blocks = []
        for a, b in spans:
            band = mat[:, a:b]
            profile = np.count_nonzero(band, axis=1)
            active = np.flatnonzero(profile > 0)
            if not len(active):
                continue
            first, last = int(active[0]), int(active[-1]) + 1
            width = b - a
            nominal = max(1, round((last - first) / max(4, 1.04 * width)))
            blocks.append((a, b, first, last, nominal, profile))
        if not blocks or len(blocks) > len(chars):
            continue
        # Choose line lengths that tile the known source. Boundaries prefer valleys in ink.
        costs = []
        for a, b, first, last, n, profile in blocks:
            length = last - first
            width = b - a
            options = {}
            for nn in range(max(1, n - 4), min(len(chars), n + 5) + 1):
                pitch = length / nn
                if not 0.50 * width <= pitch <= 2.05 * width:
                    continue
                bounds = [first]
                penalty = 0.0
                for k in range(1, nn):
                    expected = first + k * pitch
                    pos = np.arange(
                        max(bounds[-1] + 1, round(expected - 0.27 * pitch)),
                        min(last, round(expected + 0.27 * pitch) + 1),
                    )
                    if not len(pos):
                        break
                    v = (
                        profile[pos] / max(1, width)
                        + 0.23 * abs(pos - expected) / pitch
                    )
                    ix = v.argmin()
                    bounds.append(int(pos[ix]))
                    penalty += v[ix]
                if len(bounds) != nn:
                    continue
                options[nn] = (
                    penalty + 0.5 * nn * abs(math.log(max(0.1, pitch / width) / 1.06)),
                    bounds + [last],
                )
            costs.append(options)
        dp = {0: (0.0, [])}
        for opts in costs:
            new = {}
            for used, (old, path) in dp.items():
                for nn, (v, bounds) in opts.items():
                    n = used + nn
                    if n <= len(chars) and (n not in new or old + v < new[n][0]):
                        new[n] = (old + v, path + [bounds])
            dp = new
        if len(chars) not in dp:
            continue
        cost, bounds = dp[len(chars)]
        if cost / max(1, len(chars)) > 0.39:
            continue
        glyphs = []
        idx = 0
        for (a, b, *_), line in zip(blocks, bounds):
            for start, end in zip(line, line[1:]):
                ch = chars[idx]
                idx += 1
                if style_char(ch):
                    tile = ink[start:end, a:b] if vertical else ink[a:b, start:end]
                    glyphs.append((ord(ch), tile))
        possible[vertical] = cost, glyphs
    return possible


_active_region = ContextVar("font_cell_region", default=None)


@contextmanager
def share_cell_alignment(gray, text, *, preserve_horizontal=False, source=None):
    """Share the two possible text alignments only while reading this source crop."""
    token = _active_region.set((gray, text, {"source": source}, preserve_horizontal))
    try:
        yield
    finally:
        _active_region.reset(token)


def cells(gray, text, direction=None, *, native=False):
    active = _active_region.get()
    shared = active is not None and active[0] is gray and active[1] == text
    cache = active[2] if shared else {}
    vertical = direction == "vertical" if direction in ("horizontal", "vertical") else None
    if "aligned" not in cache:
        directions = (True, False) if shared or vertical is None else (vertical,)
        cache["aligned"] = _align_cells(gray, text, directions, cache.get("source"))
    aligned = cache["aligned"]
    keep_declared = shared and active[3] and vertical is False
    if shared and vertical is not None and not keep_declared and (not vertical) in aligned:
        opposite_cost, opposite_glyphs = aligned[not vertical]
        count = sum(not ch.isspace() for ch in unicodedata.normalize("NFKC", text))
        if (len(opposite_glyphs) >= 4 and opposite_cost <= .15 * count
                and (vertical not in aligned or aligned[vertical][0] - opposite_cost >= .06 * count)):
            vertical = not vertical
    if vertical is None and aligned:
        vertical = min(aligned, key=lambda key: aligned[key][0])
    if vertical not in aligned:
        return []
    key = vertical, native
    if key not in cache:
        tiles = aligned[vertical][1]
        if native:
            cache[key] = [
                (code, tile) for code, tile in tiles
                if min(tile.shape) >= 4 and tile.max() >= 96
            ]
        else:
            cache[key] = [
                (code, vector) for code, tile in tiles
                if (vector := normalize_cell(tile)) is not None
            ]
    return cache[key]


def make_bank(rows, styles):
    keys = []
    glyphs = []
    owners = []
    labels = []
    for i, ((cs, vs), label) in enumerate(zip(rows, styles)):
        keys.extend(cs)
        glyphs.extend(vs)
        owners.extend([i] * len(cs))
        labels.extend([label] * len(cs))
    return dict(
        chars=np.array(keys, np.int32),
        glyphs=np.asarray(glyphs, np.float32).reshape(-1, 576),
        owners=np.array(owners, np.int32),
        labels=np.array(labels, np.int32),
    )


def evidence(rows, bank, classes):
    chapter = make_bank(rows, [0] * len(rows))
    local = np.zeros((len(rows), len(rows)), np.float32)
    votes = np.zeros((len(rows), classes), np.float32)
    for ch in np.unique(chapter["chars"]):
        q = np.flatnonzero(chapter["chars"] == ch)
        pixel = chapter["glyphs"][q]
        owners = chapter["owners"][q]
        pairs = pixel @ pixel.T
        for i, owner in enumerate(owners):
            sims = pairs[i]
            keep = (owners != owner) & (sims > 0.84)
            if np.any(keep):
                np.maximum.at(
                    local[owner],
                    owners[keep],
                    np.minimum(1, (sims[keep] - 0.84) / 0.14) ** 2,
                )
        g = np.flatnonzero(bank["chars"] == ch)
        if not len(g):
            continue
        sims = pixel @ bank["glyphs"][g].T
        for i, owner in enumerate(owners):
            row = sims[i]
            top = min(12, len(row))
            nearest = np.argpartition(row, -top)[-top:]
            best = {}
            for j in nearest:
                label = bank["labels"][g[j]]
                strength = max(0, (float(row[j]) - 0.78) / 0.20) ** 3
                best[label] = max(best.get(label, 0), strength)
            for label, v in best.items():
                votes[owner, label] += v
    return votes, local


def refine(base, votes, local, settings):
    amount = votes.sum(1, keepdims=True)
    blend = amount / (amount + 1.2) * settings["glyph"]
    score = (1 - blend) * base + blend * votes / np.maximum(amount, 1e-8)
    affinity = local**2
    weights = affinity.sum(1, keepdims=True)
    blend = weights / (weights + 1.5) * settings["coherence"]
    return (1 - blend) * score + blend * (affinity @ score) / np.maximum(weights, 1e-8)
