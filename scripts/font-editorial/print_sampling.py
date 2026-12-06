"""Measure native print and recognize upright Japanese glyph strips in either writing direction."""

import cv2
import numpy as np
from aligned import scanline_lengths
from imprint import cells


def make_word_strip(tiles):
    glyphs = []
    for tile in tiles:
        pixels = np.asarray(tile, dtype=np.float32)
        if pixels.shape == (576,):
            pixels = pixels.reshape(24, 24)
            pixels = (pixels - pixels.min()) * (
                255 / max(1e-6, float(pixels.max() - pixels.min()))
            )
        size = 38
        method = cv2.INTER_AREA if pixels.shape[0] > size else cv2.INTER_CUBIC
        glyph = cv2.resize(pixels, (size, size), interpolation=method)
        glyphs.append(np.pad(np.clip(glyph, 0, 255), 1))
    return np.concatenate(glyphs, axis=1)


def evenly_spaced(items):
    if len(items) <= 7:
        return items
    return [items[i] for i in np.linspace(0, len(items) - 1, 7).round().astype(int)]


def word_strips(aligned_views, glyphs):
    distinct = dict(glyphs)
    fallback = make_word_strip(aligned_views[:4])
    if not distinct:
        return [fallback] * 4
    kana = [v for ch, v in distinct.items() if ch < 0x3400]
    han = [v for ch, v in distinct.items() if ch >= 0x3400]
    all_letters = make_word_strip(evenly_spaced(list(distinct.values())))
    if not kana or not han:
        return [fallback, all_letters, all_letters, all_letters]
    return [
        fallback, all_letters,
        make_word_strip(evenly_spaced(kana)), make_word_strip(evenly_spaced(han)),
    ]


def encode_words(session, strips):
    # Missing scripts reuse an existing strip. Restore all four ordered views for the ranker.
    unique = {id(strip): strip for strip in strips}
    count = len(unique)
    width = max(s.shape[1] for s in unique.values()) if session.get_providers()[0] == "CPUExecutionProvider" else 280
    inputs = np.zeros((count, 1, 40, width), np.float32)
    columns = []
    for i, strip in enumerate(unique.values()):
        paper = 1 - strip / 255
        inputs[i, 0, :, : strip.shape[1]] = (paper - paper.mean()) / (
            paper.std() + 1e-4
        )
        columns.append(strip.shape[1] // 8)
    result = session.run(None, {"img": inputs, "cols": np.asarray(columns, np.int64)})
    embedding = result[0].reshape(count, -1)
    embedding /= np.maximum(np.linalg.norm(embedding, axis=1, keepdims=True), 1e-7)
    auxiliary = np.concatenate([v.reshape(count, -1) for v in result[1:]], axis=1)
    if count != len(strips):
        positions = {key: i for i, key in enumerate(unique)}
        order = [positions[id(strip)] for strip in strips]
        return embedding[order], auxiliary[order]
    return embedding, auxiliary


def template_contrast(glyphs, atlas):
    grouped = [[], []]
    for character, vector in glyphs:
        index = int(np.searchsorted(atlas["chars"], character))
        if index >= len(atlas["chars"]) or atlas["chars"][index] != character:
            continue
        affinities = atlas["glyphs"][index].astype(np.float32) @ vector / 950
        if affinities.max() >= 0.52:
            grouped[int(character >= 0x3400)].append(affinities)
    features = []
    for group in (grouped[0] + grouped[1], *grouped):
        if group:
            scores = np.stack(group)
            relative = scores - scores.mean(1, keepdims=True)
            features.extend([relative.mean(0), np.percentile(relative, 70, axis=0)])
        else:
            features.extend([np.zeros(atlas["glyphs"].shape[1])] * 2)
    return np.concatenate([*features, np.log1p([len(g) for g in grouped])]).astype(
        np.float32
    )


def ink_measurements(tile):
    ink = np.clip(
        cv2.resize(tile, (48, 48), interpolation=cv2.INTER_AREA).astype(np.float32)
        / 255,
        0,
        1,
    )
    mask = np.uint8(ink > 0.40)
    if not mask.any():
        return np.zeros(21, np.float32)
    distance = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    ridge = (distance >= cv2.dilate(distance, np.ones((3, 3), np.uint8)) - 0.02) & (
        distance > 0
    )
    width = np.percentile(distance[ridge], [10, 25, 50, 75, 90, 97])
    dx = cv2.Sobel(ink, cv2.CV_32F, 1, 0)
    dy = cv2.Sobel(ink, cv2.CV_32F, 0, 1)
    angles = np.mod(np.arctan2(dy, dx), np.pi)
    hist = np.histogram(angles, bins=8, range=(0, np.pi), weights=np.hypot(dx, dy))[0]
    return np.r_[
        width,
        hist / max(1.0, hist.sum()),
        ink.mean(),
        mask.mean(),
        ridge.mean(),
        (ink > 0.8).mean(),
        (ink > 0.12).mean(),
        np.abs(dx).mean(),
        np.abs(dy).mean(),
    ]


def glyph_profile(views, glyphs):
    measurements = [ink_measurements(v) for v in views[:4]]
    for _, vector in glyphs:
        tile = vector.reshape(24, 24)
        measurements.append(
            ink_measurements(
                (tile - tile.min()) * 255 / max(1e-8, float(tile.max() - tile.min()))
            )
        )
    return np.percentile(measurements, [15, 50, 85], axis=0).ravel()


def native_profile(gray, source, page_width, page_height):
    _, binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    reversed_ink = float(np.median(gray)) < 100
    if reversed_ink:
        binary = 255 - binary
        gray = 255 - gray
    height, width = gray.shape
    letter_count = max(1, len(source.strip()))
    pitch = max(5.0, np.sqrt(height * width / letter_count))
    mask = (binary > 0).astype(np.uint8)
    distance = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    ridge = (distance >= cv2.dilate(distance, np.ones((3, 3), np.uint8)) - 0.001) & (
        distance > 0
    )
    result = []
    for sigma in (0.58, 1.25):
        blur = cv2.GaussianBlur(gray.astype(np.float32), (0, 0), sigma)
        dx = cv2.Sobel(blur, cv2.CV_32F, 1, 0)
        dy = cv2.Sobel(blur, cv2.CV_32F, 0, 1)
        hist = np.histogram(
            np.mod(np.arctan2(dy, dx), np.pi),
            bins=12,
            range=(0, np.pi),
            weights=np.hypot(dx, dy),
        )[0]
        result.extend(hist / max(1.0, hist.sum()))
    widths = np.percentile(
        distance[ridge] if ridge.any() else np.zeros(1), [10, 25, 50, 75, 90, 98]
    )
    result.extend(widths)
    result.extend(widths / pitch)
    result.extend(widths / max(0.5, widths[2]))
    count, _, stats, _ = cv2.connectedComponentsWithStats(binary, 8)
    components = stats[1:]
    sizes = (
        np.maximum(components[:, 2], components[:, 3])
        if len(components)
        else np.ones(1)
    )
    body = sizes[(sizes >= max(3, pitch * 0.28)) & (sizes < pitch * 2.2)]
    em = np.percentile(body, 80) if len(body) else pitch
    result.extend(
        [
            np.log1p(pitch),
            np.log1p(em),
            np.log1p(em * 1000 / page_width),
            np.log(width / height),
            np.log1p(letter_count),
            np.log1p(height * width / (page_width * page_height) * 10000),
            mask.mean(),
            ridge.mean(),
            float(reversed_ink),
            np.mean((gray > 64) & (gray < 196)),
            (gray < 35).mean(),
            gray.std() / 255,
            np.log1p(count / letter_count),
            np.percentile(gray, 2) / 255,
            np.percentile(gray, 90) / 255,
        ]
    )
    for scanlines in (mask, mask.T):
        lengths = scanline_lengths(scanlines)
        short = lengths[lengths < max(3, em * 0.6)]
        result.extend(np.percentile(short if short.size else [1], [20, 50, 75, 90]) / max(1.0, em))
    return np.asarray(result, np.float32)


def observe(session, atlas, gray, source, aligned_views, page_size, glyphs=None):
    if glyphs is None:
        glyphs = cells(gray, source, None)
    embeddings, attributes = encode_words(session, word_strips(aligned_views, glyphs))
    return (
        embeddings,
        attributes,
        glyph_profile(aligned_views, glyphs),
        template_contrast(glyphs, atlas),
        native_profile(gray, source, *page_size),
    )
