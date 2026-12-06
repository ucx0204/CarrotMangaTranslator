"""Match interior text across the pages of one chapter using repeated instances of the same printed character."""

import json
import numpy as np

from optical_style import OpticalStyle, chapter_print
from print_style import (
    class_probabilities,
    glyph_similarity,
    leaf_nodes,
    load_arrays,
    unit,
)
from sequence_style import adjacent_features, best_sequence, common_characters
from series_style import adapt_scores, file_digest
from vision_style import vision_kernel


def chapter_features(visual, optical, prior):
    traits = visual[:, 512:]
    center = np.median(traits, axis=0)
    width = np.percentile(traits, 80, axis=0) - np.percentile(traits, 20, axis=0)
    relative = np.clip((traits - center) / np.maximum(0.04, width), -4, 4)
    return np.column_stack(
        (visual, chapter_print(optical), relative, np.sqrt(prior))
    ).astype(np.float32)


def distribution(forest, features, count):
    output = np.full((len(features), count), 1e-6)
    for offset in range(0, len(features), 256):
        rows = slice(offset, offset + 256)
        leaves = leaf_nodes(forest, features[rows])
        output[rows, forest["classes"]] += forest["v"][leaves].mean(axis=1)
    return output


def candidate_edges(visual, optical, prior, glyphs, pages):
    count = len(prior)
    traits = visual[:, 512:]
    scripts = optical.reshape(count, 2, -1)[:, :, 1:].reshape(count, 2, -1, 6).min(-1)
    relative = scripts - scripts.mean(axis=-1, keepdims=True)
    sources = (
        unit(visual[:, :512] - visual[:, :512].mean(axis=0)),
        unit(traits - np.median(traits, axis=0)),
        np.sqrt(prior),
        unit(relative[:, 0]),
        unit(relative[:, 1]),
    )
    weights = np.array([0.35, 0.12, 0.34, 0.12, 0.07], dtype=np.float32)
    for offset in range(0, count, 128):
        end = min(offset + 128, count)
        similarity = np.stack([x[offset:end] @ x.T for x in sources], axis=2)
        scores = similarity @ weights
        pairs, descriptors = [], []
        for i in range(offset, end):
            others = np.flatnonzero(pages != pages[i])
            if not len(others):
                others = np.flatnonzero(np.arange(count) != i)
            if not len(others):
                continue
            best = others[np.argsort(scores[i - offset, others], kind="stable")[-14:]]
            adjacent = [v for v in (i - 1, i + 1) if 0 <= v < count]
            for j in dict.fromkeys([*best, *adjacent]):
                pairs.append((i, j))
                stroke_distance = np.minimum(1, np.abs(traits[i] - traits[j]))
                descriptors.append(
                    np.concatenate(
                        (
                            similarity[i - offset, j],
                            common_characters(glyphs[i], glyphs[j]),
                            np.abs(scripts[i] - scripts[j]).mean(axis=-1),
                            stroke_distance.reshape(8, -1).mean(axis=1),
                            [
                                min(1, abs(i - j) / 40),
                                pages[i] == pages[j],
                                np.linalg.norm(prior[i] - prior[j]),
                                min(prior[i].max(), prior[j].max()),
                                max(prior[i].max(), prior[j].max()),
                            ],
                        )
                    )
                )
        if pairs:
            yield np.asarray(pairs), np.asarray(descriptors, dtype=np.float32)


def chapter_messages(forest, visual, optical, prior, glyphs, pages):
    origins, targets, weights = [], [], []
    for pairs, descriptors in candidate_edges(visual, optical, prior, glyphs, pages):
        # One source page contributes at most one vote to any target region.
        strongest = {}
        leaves = leaf_nodes(forest, descriptors)
        affinity = forest["v"][:, 1][leaves].mean(axis=1)
        for (i, j), strength in zip(pairs, affinity):
            if pages[i] == pages[j] or strength <= 0.64:
                continue
            key = (i, pages[j])
            if key not in strongest or strength > strongest[key][1]:
                strongest[key] = (j, strength)
        for (i, _), (j, strength) in strongest.items():
            origins.append(i)
            targets.append(j)
            weights.append((strength - 0.64) / 0.36)
    i = np.array(origins, dtype=np.intp)
    j = np.array(targets, dtype=np.intp)
    weights = np.asarray(weights)
    totals = np.bincount(i, weights=weights, minlength=len(prior))
    return i, j, weights / np.maximum(1, totals[i])


class ImpressionStyle(OpticalStyle):
    version = "editorial-impression-v8"

    def __init__(self, directory):
        super().__init__(directory)
        path = directory / "impression-manifest.json"
        manifest = json.loads(path.read_text("utf8"))
        expected = {
            "optical-manifest.json",
            "earlier.npz",
            "recent.npz",
            "impressions.npz",
        }
        if manifest["version"] != self.version or set(manifest["files"]) != expected:
            raise ValueError("Unexpected impression model inventory.")
        for name in expected:
            if file_digest(directory / name) != manifest["files"][name]:
                raise ValueError("Impression model checksum mismatch: " + name)
        self.model_hash = file_digest(path)
        self.impression_policy = manifest["policy"]
        a, b, g, s = self.impression_policy
        if not (0 <= a <= 1 and 0 <= b <= 1 and 0 <= g <= 8 and 0 <= s <= 2):
            raise ValueError("Invalid impression calibration.")
        self.earlier = load_arrays(directory / "earlier.npz")
        self.recent = load_arrays(directory / "recent.npz")
        self.impressions = load_arrays(directory / "impressions.npz")
        for model in (self.earlier, self.recent, self.impressions):
            model["features"] = model.pop("feature")
        self.reletter = None
        if (directory / "reletter-manifest.json").is_file():
            from reletter_style import ChapterReletter

            self.reletter = ChapterReletter(directory)
            self.version = self.reletter.version
            self.model_hash = self.reletter.model_hash

    def predict_scoped(self, observations, prior, pages, scope):
        v7, groups, normalized, features, glyphs = self.score_observations(
            observations, prior
        )
        visual = np.stack([sample[0][1] for sample in observations]).astype(np.float32)
        raw = np.stack([sample[1] for sample in observations])
        v7 = v7.astype(np.float32)
        input_features = chapter_features(visual, raw, v7)
        earlier = distribution(self.earlier, input_features, v7.shape[1])
        recent = distribution(self.recent, input_features, v7.shape[1])
        era, optical, gain, sequence = self.impression_policy
        scores = (1 - optical) * ((1 - era) * earlier + era * recent) + optical * v7
        if gain and len(pages) > 1:
            i, j, w = chapter_messages(
                self.impressions, visual, raw, v7, glyphs, np.asarray(pages)
            )
            base = np.log(np.maximum(scores, 1e-6))
            for _ in range(2):
                peers = np.zeros_like(scores)
                np.add.at(peers, i, w[:, None] * scores[j])
                scores = class_probabilities(base + gain * peers)
        reference = self.reference_for(scope, pages)
        if reference is not None:
            kernel = vision_kernel(
                features, reference, glyph_similarity(groups, reference)
            )
            ink = np.exp(-2.5 * np.maximum(0, 1 - normalized @ reference["pg"].T))
            adjusted = adapt_scores(
                v7, 0.72 * kernel + 0.28 * ink, reference, *self.policy
            )
            scores *= adjusted / np.maximum(1e-8, v7)
        if len(pages) < 2:
            if len(pages) and self.reletter is not None and reference is None:
                picks = self.reletter.assign(scores, scores.argmax(axis=1))
                return np.eye(scores.shape[1], dtype=np.float32)[picks]
            return scores
        transitions = self.transitions
        delta = adjacent_features(groups, normalized, glyphs, pages)
        rewards = (
            transitions["values"][leaf_nodes(transitions, delta)].sum(1)
            + transitions["bias"]
        )
        picks = best_sequence(
            scores, np.clip(rewards, -3, 3) * transitions["strength"] * sequence
        )
        if self.reletter is not None and reference is None:
            picks = self.reletter.assign(scores, picks)
        return np.eye(scores.shape[1], dtype=np.float32)[picks]
