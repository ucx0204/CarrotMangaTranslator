"""Transfer reviewed choices from an earlier chapter within one local work."""

import hashlib
import json
import os
from pathlib import Path

import numpy as np

from print_style import class_probabilities, glyph_similarity, load_arrays
from vision_style import VisionStyle, vision_kernel


def file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def scope_file(directory, model_hash, work, target):
    identity = json.dumps([model_hash, work, target], ensure_ascii=True).encode("ascii")
    return directory / (hashlib.sha256(identity).hexdigest() + ".json")


def adapt_scores(scores, affinity, reference, power, prior, amount):
    weights = np.maximum(affinity, 1e-8) ** power
    weights /= weights.sum(1, keepdims=True)
    labels = np.eye(scores.shape[1])[reference["labels"]]
    observed = weights @ labels
    expected = weights @ reference["scores"]
    base = scores.astype(np.float64)
    smoothing = prior * (base + 0.01)
    shift = np.log(observed + smoothing) - np.log(expected + smoothing)
    return class_probabilities(np.log(base + 1e-8) + amount * np.clip(shift, -4, 4))


class SeriesStyle(VisionStyle):
    version = "editorial-series-v5"

    def __init__(self, directory):
        super().__init__(directory)
        path = directory / "series-manifest.json"
        manifest = json.loads(path.read_text("utf-8"))
        self.model_hash = file_digest(path)
        if manifest.get("version") != SeriesStyle.version or manifest[
            "visionManifestHash"
        ] != file_digest(directory / "vision-manifest.json"):
            raise ValueError("Editorial series model identity mismatch.")
        power, prior, amount, method = manifest["policy"]
        if method != "residual" or not (power > 0 and prior > 0 and 0 < amount <= 1):
            raise ValueError("Invalid chapter transfer policy.")
        self.policy = power, prior, amount

    def reference_for(self, scope, pages):
        configured = os.environ.get("MGT_EDITORIAL_FONT_REFERENCES")
        if not configured or not scope or not all(scope):
            return None
        directory = Path(configured)
        work, target = scope
        path = scope_file(directory, self.model_hash, work, target)
        if not path.is_file():
            return None
        source = json.loads(path.read_text("utf-8"))
        if [self.model_hash, work, target] != [
            source["model"],
            source["work"],
            source["target"],
        ]:
            raise ValueError("Reviewed chapter scope mismatch.")
        if source["chapter"] == target or not set(source["pages"]).isdisjoint(pages):
            raise ValueError(
                "A chapter cannot use its own pages as an editorial reference."
            )
        digest = source["sha256"]
        if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("Unexpected chapter reference file identity.")
        path = directory / (digest + ".npz")
        if digest != file_digest(path):
            raise ValueError("Chapter reference checksum mismatch.")
        return load_arrays(path)

    def predict_scoped(self, observations, prior, pages, scope):
        scores, groups, normalized, features, glyphs = self.score_observations(
            observations, prior
        )
        reference = self.reference_for(scope, pages)
        if reference is not None:
            kernel = vision_kernel(
                features, reference, glyph_similarity(groups, reference)
            )
            press = np.exp(-2.5 * np.maximum(0, 1 - normalized @ reference["pg"].T))
            scores = adapt_scores(
                scores, 0.72 * kernel + 0.28 * press, reference, *self.policy
            )
        return self.decode(scores, groups, normalized, glyphs, pages)
