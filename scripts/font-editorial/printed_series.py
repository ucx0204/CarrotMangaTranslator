"""Recognize a previously lettered printing from repeated original glyphs across distinct pages."""

from collections import defaultdict
from functools import lru_cache
from pathlib import Path

import numpy as np

from confirmed_types import apply_confirmed, cache_key
from series_style import file_digest


FILENAME = "print-sketch.npz"
DIGEST = "764423dc989f94c2cb84d5eaf7ebedee5a856f229be6b8f40e516b7843d88af3"
CATALOG = "ea6da1c0a3a428b22daff5057c07e2014b4bfdd778fe5deb491d0b522b6b99ff"


def unit(rows):
    return rows / np.maximum(1e-6, np.linalg.norm(rows, axis=-1, keepdims=True))


def neighborhood_offsets(archive):
    """Estimate how much each printed reference resembles its five nearest other editions."""
    n = len(archive["votes"])
    matrices = np.zeros((n, len(archive["codes"]), archive["residual"].shape[1]), np.float32)
    present = np.zeros(matrices.shape[:2], bool)
    index = archive["series"], archive["glyph"]
    matrices[index] = archive["residual"]
    present[index] = True
    neighbors = [[] for _ in range(n)]
    for i in range(n):
        for j in range(i):
            common = present[i] & present[j]
            if common.sum() < 6:
                continue
            scores = np.sort((matrices[i, common] * matrices[j, common]).sum(axis=1))
            cut = len(scores) // 5
            similarity = float(scores[cut:len(scores)-cut].mean())
            neighbors[i].append(similarity)
            neighbors[j].append(similarity)
    return [0.25 * np.mean(sorted(row)[-5:]) if row else 0.0 for row in neighbors]


@lru_cache(maxsize=1)
def open_archive(directory):
    path = directory / FILENAME
    if not path.is_file() or file_digest(path) != DIGEST:
        return None
    with np.load(path, allow_pickle=False) as saved:
        archive = {key: saved[key] for key in saved.files}
    archive["lookup"] = {int(c): i for i, c in enumerate(archive["codes"])}
    archive["projection"] = archive["projection"].astype(np.float32)
    archive["residual"] = unit(archive["residual"].astype(np.float32))
    archive["offsets"] = neighborhood_offsets(archive)
    return archive


def print_candidates(archive, blocks, glyphs, source_hashes):
    """Return an independent identification and, on abstention, a possible match for a preceding issue."""
    if not glyphs or len(blocks) != len(glyphs):
        return None, None
    by_char = defaultdict(lambda: defaultdict(list))
    lookup = archive["lookup"]
    for (page, _), (codes, vectors) in zip(blocks, glyphs, strict=True):
        seen = set()
        for code, vector in zip(codes, vectors, strict=True):
            if code in lookup and code not in seen:
                seen.add(code)
                by_char[lookup[code]][page].append(np.rint(vector * 120).astype(np.int8))
    common = [code for code, pages in by_char.items() if len(pages) >= 2]
    minimum, cutoff, gap = archive["policy"]
    if len(common) < minimum:
        return None, None
    # Balance pages before projection so dense pages cannot determine the print style.
    source = np.stack([
        np.mean([np.mean(v, axis=0) for v in by_char[code].values()], axis=0)
        for code in common
    ]).astype(np.float32)
    query = np.zeros(archive["background"].shape, np.float32)
    query[common] = unit(unit(source) @ archive["projection"] - archive["background"][common])
    codes = archive["glyph"]
    present = np.isin(codes, common)
    similarities = (query[codes] * archive["residual"]).sum(1)
    ranking = []
    for index in range(len(archive["votes"])):
        samples = np.sort(similarities[present & (archive["series"] == index)])
        if len(samples) >= 6:
            cut = len(samples) // 5
            ranking.append((float(samples[cut:len(samples)-cut].mean()), len(samples), index))
    if len(ranking) < 2:
        return None, None
    ranking.sort(reverse=True)
    def eligible(row):
        strength, count, index = row
        return (count >= minimum and strength >= cutoff and archive["votes"][index].any()
                and not any(int(owner) == index and digest in source_hashes for owner, digest in archive["excludes"]))

    if ranking[0][0] - ranking[1][0] >= gap and eligible(ranking[0]):
        return ranking[0][2], None
    offsets = archive.get("offsets")
    if offsets is None:
        return None, None
    adjusted = sorted(((s - offsets[i], i, s, n) for s, n, i in ranking), reverse=True)
    score, index, strength, count = adjusted[0]
    if score - adjusted[1][0] >= 0.15 and eligible((strength, count, index)):
        return None, index
    return None, None


def recognize(archive, blocks, glyphs, source_hashes):
    return print_candidates(archive, blocks, glyphs, source_hashes)[0]


def installed_archive(choices, directory=Path(__file__).parent):
    if cache_key([[v["id"], v["weight"]] for v in choices]) != CATALOG:
        return None
    return open_archive(directory)


def apply_archive(rows, archive, index, choices):
    if index is None or not 0 <= index < len(archive["votes"]):
        return rows, False
    return apply_confirmed(rows, archive["votes"][index], choices)
