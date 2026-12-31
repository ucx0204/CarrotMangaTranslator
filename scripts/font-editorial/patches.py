"""CPU sampling of glyph neighborhoods at multiple scales. No OCR or GPU dependency."""

import math
import cv2
import numpy as np


def normalize_source(gray):
    g = np.ascontiguousarray(gray, dtype=np.uint8)
    if g.size == 0:
        raise ValueError("empty source region")
    # Normalize source polarity using its estimated paper fraction.
    _, m = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    if m.mean() > 127.5:
        g = 255 - g
        m = 255 - m
    return g, m


def extract_patches(gray, text):
    g, m = normalize_source(gray)
    lo, hi = np.percentile(g, (3, 90))
    ink = np.clip(
        (hi - g.astype(np.float32)) * (255 / max(48.0, hi - lo)), 0, 255
    ).astype(np.uint8)
    h, w = g.shape
    n = max(1, len("".join(text.split())))
    ncc, labels, stats, _ = cv2.connectedComponentsWithStats(m, 8)
    face = math.sqrt(h * w / n)
    major = np.maximum(stats[1:, 2], stats[1:, 3])
    keep = major[(major >= face * 0.35) & (major <= face * 1.7)]
    if len(keep) >= 2:
        face = np.sqrt(face * max(5.0, np.percentile(keep, 80)))
    face = max(7.0, min(face, max(8, min(h, w) * 1.25)))
    ys, xs = np.nonzero(m)
    if not xs.size:
        xs, ys = np.array([w // 2]), np.array([h // 2])
    order = np.lexsort((xs, ys)) if h >= w else np.lexsort((ys, xs))
    boxes = []
    for q, scale in (
        (0.12, 1.35),
        (0.38, 1.35),
        (0.65, 1.35),
        (0.88, 1.35),
        (0.25, 2.4),
        (0.75, 2.4),
    ):
        idx = order[int(q * (len(order) - 1))]
        side = max(8, round(face * scale))
        x0 = max(0, min(w - side, int(xs[idx]) - side // 2))
        y0 = max(0, min(h - side, int(ys[idx]) - side // 2))
        boxes.append((x0, y0, min(w, x0 + side), min(h, y0 + side)))
    return patch_tiles(ink, boxes)


def patch_tiles(ink, boxes):
    out = []
    for x0, y0, x1, y1 in boxes:
        box = ink[y0:y1, x0:x1]
        hh, ww = box.shape
        factor = 44 / max(hh, ww)
        rw = max(1, round(ww * factor))
        rh = max(1, round(hh * factor))
        img = np.zeros((48, 48), np.uint8)
        xx = (48 - rw) // 2
        yy = (48 - rh) // 2
        img[yy : yy + rh, xx : xx + rw] = cv2.resize(
            box,
            (rw, rh),
            interpolation=cv2.INTER_AREA if factor < 1 else cv2.INTER_LINEAR,
        )
        out.append(img)
    return np.stack(out)
