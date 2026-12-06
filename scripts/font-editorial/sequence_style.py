"""Infer a chapter's style sequence from native print and the evidence that adjacent styles change."""

import hashlib
import json

import numpy as np
from imprint import cells
from print_sampling import observe
from print_style import PrintStyle, leaf_nodes, load_arrays


def common_characters(first, second):
    matches = []
    for char in sorted(first.keys() & second.keys()):
        matches.append(np.max(first[char] @ second[char].T))
    if not matches:
        return np.zeros(7, dtype=np.float32)
    matches = np.array(matches, dtype=np.float32)
    return np.array(
        [
            len(matches),
            matches.mean(),
            max(0.0, matches.max()),
            *(
                np.maximum(0, matches - cut).sum() / (1 - cut)
                for cut in (0.72, 0.82, 0.89, 0.94)
            ),
        ],
        dtype=np.float32,
    )


def adjacent_features(groups, normalized, glyphs, pages):
    def inner(values):
        return np.einsum("ij,ij->i", values[1:], values[:-1])

    ink, contrast = groups[-2:]
    similarities = [inner(g) for g in groups]
    for start, end in ((0, 11), (11, 32), (32, 53), (53, 74)):
        similarities.append(inner(ink[:, start:end]))
    size = (contrast.shape[1] - 2) // 3
    for start in (0, size, 2 * size):
        similarities.append(inner(contrast[:, start : start + size]))
    columns = [0, 4, 5, 11, 13, 15, 26, 32, 36, 47, 51, 53, 57, 68]
    same_glyph = np.stack([common_characters(a, b) for a, b in zip(glyphs, glyphs[1:])])
    one = np.ones(len(glyphs) - 1, dtype=np.float32)
    return np.column_stack(
        [
            *similarities,
            np.abs(np.diff(ink[:, columns], axis=0)),
            same_glyph,
            one,
            np.abs(np.diff(normalized, axis=0)),
            np.equal(pages[1:], pages[:-1]),
            one,
        ]
    )


def best_sequence(scores, rewards):
    """Exact MAP on the chapter chain. A negative reward favors a style change."""
    log_scores = np.log(np.maximum(scores, 1e-8))
    count, styles = scores.shape
    back = np.empty((count - 1, styles), dtype=np.intp)
    suffix = log_scores[-1].copy()
    for index in reversed(range(count - 1)):
        paths = np.broadcast_to(suffix, (styles, styles)).copy()
        paths[np.diag_indices(styles)] += rewards[index]
        back[index] = paths.argmax(1)
        suffix = log_scores[index] + paths.max(1)
    chosen = [int(suffix.argmax())]
    for candidates in back:
        chosen.append(int(candidates[chosen[-1]]))
    return np.asarray(chosen)


class SequenceStyle(PrintStyle):
    version = "editorial-sequence-v3"
    use_training_boxes = True

    def __init__(self, directory):
        super().__init__(directory)
        manifest = json.loads((directory / "sequence-manifest.json").read_text("utf-8"))
        files = {"sequence-trees.npz", "print-manifest.json"}
        if (
            manifest.get("version") != SequenceStyle.version
            or set(manifest["files"]) != files
        ):
            raise ValueError("Unexpected editorial sequence model inventory.")
        for name in files:
            with (directory / name).open("rb") as stream:
                if (
                    hashlib.file_digest(stream, "sha256").hexdigest()
                    != manifest["files"][name]
                ):
                    raise ValueError("Editorial sequence checksum mismatch: " + name)
        self.transitions = load_arrays(directory / "sequence-trees.npz")

    def sample(self, gray, text, aligned_views, page_size):
        glyphs = cells(gray, text, None)
        observation = observe(
            self.session, self.atlas, gray, text, aligned_views, page_size, glyphs
        )
        distinct = {}
        for char, glyph in glyphs:
            distinct.setdefault(char, []).append(glyph)
        return observation, {
            char: np.stack(shapes) for char, shapes in distinct.items()
        }

    def predict(self, observations, prior, pages):
        samples, glyphs = zip(*observations)
        scores, groups, normalized, _ = self.score(samples, prior)
        return self.decode(scores, groups, normalized, glyphs, pages)

    def decode(self, scores, groups, normalized, glyphs, pages):
        if len(scores) < 2:
            return scores
        features = adjacent_features(groups, normalized, glyphs, pages)
        model = self.transitions
        logits = model["values"][leaf_nodes(model, features)].sum(1) + model["bias"]
        rewards = np.clip(logits, -3.0, 3.0) * model["strength"]
        chosen = best_sequence(scores, rewards)
        return np.eye(scores.shape[1], dtype=np.float32)[chosen]
