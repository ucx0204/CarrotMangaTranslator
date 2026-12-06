"""Estimate glyph cells from line projections, then sample upright whole glyphs and strokes."""

import cv2
import numpy as np
from patches import extract_patches


def runs(v):
    vals = np.diff(np.r_[False, v, False].astype(np.int8))
    return list(zip(np.flatnonzero(vals == 1), np.flatnonzero(vals == -1)))


def scanline_lengths(mask):
    """Lengths of contiguous ink runs in row order for a binary 0/1 mask."""
    padded = np.pad(mask.astype(np.int8, copy=False), ((0, 0), (1, 1)))
    edges = np.diff(padded, axis=1)
    # Both ends of a run lie on the same padded row, so flat offsets give its width.
    return np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)


def aligned(gray, text, *, fallback=None):
    if fallback is None:
        fallback = extract_patches(gray, text)
    g = np.ascontiguousarray(gray, dtype=np.uint8)
    _, m = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    if m.mean() > 127.5:
        m = 255 - m
        g = 255 - g
    h, w = m.shape
    # Evaluate both writing directions. Reward regular square cells, penalize skinny fragments.
    options = []
    for trans in [False, True]:
        mat = m.T if trans else m
        across = np.count_nonzero(mat, axis=0)
        spans = runs(across > max(0, mat.shape[0] * 0.013))
        cells = []
        for a, b in spans:
            width = b - a
            if width < max(4, min(mat.shape) * 0.10):
                continue
            part = mat[:, a:b]
            active = np.count_nonzero(part, axis=1) > max(0, width * 0.032)
            chunks = runs(active)
            if not chunks:
                continue
            thick = [j - i for i, j in chunks if 0.60 * width <= j - i <= 1.5 * width]
            em = max(4, int(np.median(thick) if thick else width))
            merged = []
            for i, j in chunks:
                if (
                    merged
                    and j - merged[-1][0] < em * 1.23
                    and i - merged[-1][1] <= em * 0.18
                ):
                    merged[-1] = (merged[-1][0], j)
                else:
                    merged.append((i, j))
            for i, j in merged:
                n = max(1, round((j - i) / em)) if j - i > 1.55 * em else 1
                for start, end in zip(
                    np.linspace(i, j, n + 1)[:-1], np.linspace(i, j, n + 1)[1:]
                ):
                    y, z = round(start), round(end)
                    aspect = (z - y) / width
                    if not 0.52 <= aspect <= 1.65:
                        continue
                    ink = part[y:z]
                    mass = np.count_nonzero(ink) / ink.size
                    if not 0.055 < mass < 0.82:
                        continue
                    box = (y, a, z, b) if trans else (a, y, b, z)
                    cells.append((box, abs(np.log(aspect)), mass))
        n = max(1, len("".join(text.split())))
        quality = sum(np.exp(-2 * c[1]) for c in cells) / max(len(cells), n) ** 0.72
        options.append((quality, cells))
    cells = max(options, key=lambda x: x[0])[1]
    if not cells:
        return fallback
    lo, hi = np.percentile(g, [3, 92])
    ink = np.clip((hi - g.astype(np.float32)) * 255 / max(48, hi - lo), 0, 255).astype(
        np.uint8
    )
    # Prefer legible body cells to occasional furigana and punctuation. Retain two context views.
    sizes = [max(c[0][2] - c[0][0], c[0][3] - c[0][1]) for c in cells]
    median = np.percentile(sizes, 65)
    cells = [c for c, size in zip(cells, sizes) if size >= 0.68 * median]
    cells.sort(key=lambda c: c[2])
    out = []
    for idx in np.linspace(0, len(cells) - 1, 4).round().astype(int):
        (x, y, xx, yy), _, _ = cells[idx]
        tile = ink[y:yy, x:xx]
        th, tw = tile.shape
        factor = 42 / max(th, tw)
        rw, rh = max(1, round(tw * factor)), max(1, round(th * factor))
        canv = np.zeros((48, 48), np.uint8)
        a, b = (48 - rh) // 2, (48 - rw) // 2
        canv[a : a + rh, b : b + rw] = cv2.resize(
            tile,
            (rw, rh),
            interpolation=cv2.INTER_AREA if factor < 1 else cv2.INTER_LINEAR,
        )
        out.append(canv)
    return np.stack([*out, *fallback[-2:]])
