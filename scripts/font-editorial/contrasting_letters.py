"""Corroborate repeated type across pages using competing printed variants of the same character."""
from collections import defaultdict
from functools import lru_cache

import numpy as np

from series_style import file_digest


DIGEST = "f14cf7bf224aa2deb136800b9556c827b4a14ca3f6cae3712bc6ca2c81ddbb32"


@lru_cache(maxsize=1)
def load_letters(path):
    if not path.is_file() or file_digest(path) != DIGEST:
        return None
    with np.load(path, allow_pickle=False) as saved:
        codes, faces = saved["code"], saved["face"]
        vectors, classes = saved["vector"].astype(np.float32), saved["classes"]
    vectors /= np.maximum(1e-8, np.linalg.norm(vectors, axis=1, keepdims=True))
    return classes, {int(c): (faces[codes == c], vectors[codes == c]) for c in np.unique(codes)}


def page_samples(rows, glyphs, anchors):
    bank = {}
    for label, indices in anchors.items():
        by_code = defaultdict(list)
        for i in indices:
            page = rows[i][0]
            for code, vector in zip(*glyphs[i], strict=True):
                by_code[code].append((page, vector))
        bank[label] = {c: (np.array([p for p, _ in samples]), np.stack([v for _, v in samples]))
                       for c, samples in by_code.items()}
    return bank


def identified(raw, page, sources, classes, examples):
    scripts = defaultdict(set)
    for code, tiles in raw.items():
        if code not in examples:
            continue
        forms, training = examples[code]
        script = int(code >= 0x3400)
        physical = np.stack(tiles) @ training.T
        for label, samples in sources.items():
            if code not in samples:
                continue
            same = forms == classes[label, script]
            if not same.any() or same.all():
                continue
            score = float(physical[:, same].max())
            if round(score, 6) < .87 or round(score - float(physical[:, ~same].max()), 6) < .035:
                continue
            pages, seen = samples[code]
            earlier = pages != page
            if earlier.any() and round(float((np.stack(tiles) @ seen[earlier].T).max()), 6) >= .84:
                scripts[label].add(script)
    candidates = []
    for label, supported in scripts.items():
        # Shared kanji from a different kana/kanji combination cannot establish that combination.
        if not any(i != label and all(other[s] == classes[label, s] for s in supported)
                   for i, other in enumerate(classes)):
            candidates.append(label)
    return candidates[0] if len(candidates) == 1 else None


def spread(rows, glyphs, anchors, directory, settings, catalog):
    if not anchors or len(glyphs) != len(rows):
        return rows
    comparisons = load_letters(directory / "contrasting-letters.npz")
    if comparisons is None:
        return rows
    classes, examples = comparisons
    sources = page_samples(rows, glyphs, anchors)
    decided = {i for indices in anchors.values() for i in indices}
    result = list(rows)
    for i, (page, block, _) in enumerate(rows):
        if i in decided or block.get("sourceDirection") != "horizontal":
            continue
        raw = defaultdict(list)
        for code, tile in zip(*glyphs[i], strict=True):
            raw[code].append(tile)
        chosen = identified(raw, page, sources, classes, examples)
        if chosen is not None:
            result[i] = (page, block, catalog[settings[chosen]])
    return result
