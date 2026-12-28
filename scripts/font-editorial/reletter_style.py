"""Choose a distinct built-in Hangul face for each style already recognized in a chapter."""

from contextlib import contextmanager
from contextvars import ContextVar
import json

import numpy as np

from series_style import file_digest


_collisions = ContextVar("chapter_font_collisions", default=None)


@contextmanager
def track_print_collisions():
    """Keep unreviewed alternatives separate from the calibrated source labels."""
    candidates = {}
    token = _collisions.set(candidates)
    try:
        yield candidates
    finally:
        _collisions.reset(token)


def distinct_columns(scores):
    """Maximum-weight rectangular assignment. Rows are occupied print classes."""
    row_count, column_count = scores.shape
    preferred = scores.argmax(axis=1)
    if len(np.unique(preferred)) == row_count:
        return preferred

    # Extend a minimum-cost matching by one shortest augmenting path per row.
    row_price = np.zeros(row_count + 1)
    column_price = np.zeros(column_count + 1)
    owner = np.zeros(column_count + 1, dtype=np.intp)
    previous = np.zeros_like(owner)
    for row in range(1, row_count + 1):
        owner[0] = row
        column = 0
        slack = np.full(column_count + 1, np.inf)
        visited = np.zeros(column_count + 1, dtype=bool)
        while owner[column]:
            visited[column] = True
            active = owner[column]
            free = np.flatnonzero(~visited)
            cost = -scores[active - 1, free - 1] - row_price[active] - column_price[free]
            improve = cost < slack[free]
            slack[free[improve]] = cost[improve]
            previous[free[improve]] = column
            column = free[np.argmin(slack[free])]
            step = slack[column]
            row_price[owner[visited]] += step
            column_price[visited] -= step
            slack[free] -= step
        while column:
            parent = previous[column]
            owner[column] = owner[parent]
            column = parent
    cols = np.flatnonzero(owner[1:])
    assignment = np.empty(row_count, dtype=np.intp)
    assignment[owner[cols + 1] - 1] = cols
    return assignment


class ChapterReletter:
    version = "editorial-reletter-v9"

    def __init__(self, directory):
        path = directory / "reletter-manifest.json"
        manifest = json.loads(path.read_text("utf8"))
        names = {"impression-manifest.json", "editorial-print.npz"}
        if manifest["version"] != self.version or set(manifest["files"]) != names:
            raise ValueError("Unexpected reletter model inventory.")
        for name, digest in manifest["files"].items():
            if file_digest(directory / name) != digest:
                raise ValueError("Reletter model checksum mismatch: " + name)
        self.model_hash = file_digest(path)
        with np.load(directory / "editorial-print.npz", allow_pickle=False) as arrays:
            p = arrays["p"]
            old, new = arrays["old"], arrays["new"]
            self.weight = arrays["weights"]
            self.bandwidth = float(arrays["bandwidth"].item())
        if (
            p.ndim != 2 or not 0 < len(p) <= 4096 or p.shape[1] != 38
            or not np.isfinite(p).all() or np.any((p < 0) | (p > 1.001))
            or not np.allclose(p.sum(axis=1), 1, atol=.002)
            or not 0 < self.bandwidth <= 2
            or self.weight.shape != (len(p),) or not np.isfinite(self.weight).all()
            or np.any((self.weight <= 0) | (self.weight > 1))
            or any(v.shape != (len(p),) or v.dtype.kind not in "iu"
                   or np.any((v < 0) | (v >= p.shape[1])) for v in (old, new))
        ):
            raise ValueError("Invalid reletter calibration.")
        self.examples = np.sqrt(p.clip(0, 1)).T.copy()
        self.count = p.shape[1]
        targets = np.eye(self.count)[new]
        self.transitions = [(i, old == i, targets[old == i]) for i in np.unique(old)]

    def assign(self, scores, choices):
        labels, groups, frequency = np.unique(choices, return_inverse=True, return_counts=True)
        totals = np.zeros((len(labels), self.count))
        alternatives = _collisions.get()
        if alternatives is not None:
            influence = np.zeros(len(self.weight))
        for start in range(0, len(choices), 128):
            rows = slice(start, start + 128)
            p = scores[rows]
            similarity = np.sqrt(p.clip(0, 1)) @ self.examples
            weights = np.exp((similarity.clip(0, 1) - 1) * (1.5 / self.bandwidth)) * self.weight
            translated = p.astype(np.float64, copy=True)
            for original, mask, targets in self.transitions:
                selected = weights[:, mask]
                mass = selected.sum(axis=1)
                gain = p[:, original] / (1 + mass)
                if alternatives is not None:
                    # Only direct transfers from this source style can explain its fallback.
                    influence[mask] += (gain * (choices[rows] == original)) @ selected
                translated[:, original] -= gain * mass
                translated += gain[:, None] * (selected @ targets)
            np.add.at(totals, groups[rows], translated)
        columns = distinct_columns(totals / np.sqrt(frequency[:, None]))
        if alternatives is not None:
            for row, (source, assigned) in enumerate(zip(labels, columns, strict=True)):
                if totals[row].argmax() == assigned or source in columns:
                    continue
                if scores[choices == source].sum(axis=0).argmax() != source:
                    continue
                # A stronger class claimed the preferred face. Keep the unused source
                # face if one calibration example alone outweighs the fallback's lead.
                margin = totals[row, assigned] - totals[row, source]
                for original, mask, targets in self.transitions:
                    if original == source:
                        support = influence[mask][targets[:, assigned] > 0]
                        if np.any(support > margin):
                            alternatives[int(assigned)] = int(source)
                        break
        return columns[groups]
