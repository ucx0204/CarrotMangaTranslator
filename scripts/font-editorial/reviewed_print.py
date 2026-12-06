"""Use an earlier episode's reviewed Korean type while keeping distinct chapter print groups distinct."""

import hashlib
import json
import os
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

from inference_options import session_options
from reletter_style import distinct_columns
from representative_chapter import RepresentativeChapterMatcher
from series_style import file_digest, scope_file


VERSION = "editorial-reviewed-print-v1"
ENCODER_HASH = "91b315c958c9a4dc6b52f44b8d3b3e2cf71ae31c4067fa3b36082da2fa468940"
OUTPUTS = ["p2o.pd_op.relu.3.0", "p2o.pd_op.relu.6.0", "p2o.pd_op.relu.8.0"]


def reference_key(model_hash):
    return hashlib.sha256(f"{VERSION}/{model_hash}/{ENCODER_HASH}".encode()).hexdigest()


class PrintEncoder:
    def __init__(self, path):
        if file_digest(path) != ENCODER_HASH:
            raise ValueError("Reviewed print encoder checksum mismatch.")
        self.session = ort.InferenceSession(str(path), session_options(), providers=["CPUExecutionProvider"])

    def measure(self, patches):
        kernel = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
        outputs = []
        for start in range(0, len(patches), 8):
            batch = []
            for tiles in patches[start:start + 8]:
                band = np.concatenate(tiles, axis=1)
                thin = cv2.addWeighted(band, .5, cv2.erode(band, kernel), .5, 0)
                thick = cv2.addWeighted(band, .5, cv2.dilate(band, kernel), .5, 0)
                batch.extend((thin, band, thick))
            pixels = 1 - np.stack(batch).astype(np.float32) / 127.5
            levels, changes = [], []
            for layer in self.session.run(OUTPUTS, {"x": np.repeat(pixels[:, None], 3, axis=1)}):
                mean = layer.mean((2, 3))
                spread = np.sqrt(np.maximum(0, np.mean(layer ** 2, axis=(2, 3)) - mean ** 2))
                views = np.hstack((mean, spread)).reshape(len(batch) // 3, 3, -1)
                levels.append(views[:, 1])
                changes.append(views[:, 2] - views[:, 0])
            outputs.append(np.hstack([*levels, *changes]))
        return np.concatenate(outputs)


def normalized_print(joined):
    low, middle, high = np.quantile(joined, [.2, .5, .8], axis=0)
    spread = high - low
    useful = spread > 1e-4
    if not useful.any():
        return np.zeros((len(joined), 1), np.float32)
    scale = np.maximum(spread[useful], max(.012, .12 * np.median(spread[useful])))
    normalized = ((joined[:, useful] - middle[useful]) / scale).clip(-3, 3).astype(np.float32)
    return normalized / np.float32(np.sqrt(normalized.shape[1]))


def print_distances(target, source):
    return np.maximum(0, (target ** 2).sum(1)[:, None] + (source ** 2).sum(1) - 2 * target @ source.T)


def print_weights(earlier, current):
    source, target = np.split(normalized_print(np.vstack((earlier, current))), [len(earlier)])
    distance = print_distances(target, source)
    logits = -distance / (max(.02, np.median(distance)) * .4)
    weights = np.exp(logits - logits.max(1, keepdims=True))
    return weights / weights.sum(1, keepdims=True)


def print_probabilities(weights, earlier_labels, count):
    scores = weights @ np.eye(count)[earlier_labels]
    return .75 * scores + .25 * scores.mean(0)


def assign_print_groups(native, probabilities, earlier_native, earlier_labels, strength):
    count = probabilities.shape[1]
    merit = np.eye(count) * 1e-8
    reviewed = np.eye(count)[earlier_labels]
    for style in np.unique(native):
        group = native == style
        examples = earlier_native == style
        local = probabilities[group].mean(0)
        prior = (reviewed[examples].sum(0) + 2 * local) / (2 + examples.sum())
        weight = np.sqrt(group.sum())
        merit[style] += weight * (.8 * local + .2 * prior)
        merit[style, style] += weight * strength
    return distinct_columns(merit)[native]


def load_reference(directory, scope, model_hash, pages, count):
    identity = reference_key(model_hash)
    path = scope_file(directory, identity, *scope)
    if not path.is_file():
        return None
    ref = json.loads(path.read_text("utf-8"))
    if (ref["key"], ref["work"], ref["target"]) != (identity, *scope):
        raise ValueError("Reviewed print chapter scope mismatch.")
    if ref["chapter"] == scope[1] or set(ref["pages"]).intersection(pages):
        raise ValueError("Reviewed print requires a different earlier episode.")
    digest = ref["sha256"]
    if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
        raise ValueError("Invalid reviewed print file identity.")
    path = directory / (digest + ".npz")
    if file_digest(path) != digest:
        raise ValueError("Reviewed print reference checksum mismatch.")
    with np.load(path, allow_pickle=False) as data:
        arrays = {key: data[key] for key in ("ink", "native", "labels", "advantage", "strength")}
    labels = arrays["labels"]
    if labels.ndim != 1:
        raise ValueError("Invalid reviewed print labels.")
    size = len(labels)
    if not (1 <= size <= 10 and arrays["ink"].shape == (size, 576) and np.isfinite(arrays["ink"]).all()
            and all(arrays[key].shape == (size,) and arrays[key].dtype.kind in "iu"
                    and np.all((0 <= arrays[key]) & (arrays[key] < count)) for key in ("native", "labels"))
            and arrays["advantage"].shape == (size,) and np.isin(arrays["advantage"], (-1, 0, 1)).all()
            and arrays["strength"].shape == () and float(arrays["strength"]) in (.04, .15, .32)):
        raise ValueError("Invalid reviewed print observations.")
    return arrays


class ReviewedPrintMatcher(RepresentativeChapterMatcher):
    def __init__(self, directory):
        super().__init__(directory)
        self.encoder = None
        self.catalog_indices = {(c["id"], c["weight"]): i for i, c in enumerate(self.policy["choices"])}

    def styles_from_observations(self, observations, scope):
        self.version = "editorial-representative-v1"
        configured = os.environ.get("MGT_EDITORIAL_FONT_REFERENCES")
        if not (configured and scope and all(scope) and observations[0]):
            return super().styles_from_observations(observations, scope)
        directory = Path(configured)
        catalog = self.policy["choices"]
        reference = load_reference(directory, scope, self.print_style.model_hash,
                                   {p for p, _ in observations[0]}, len(catalog))
        if reference is None:
            return super().styles_from_observations(observations, scope)
        rows = super().styles_from_observations(observations, None)
        if not np.any(reference["advantage"] > 0):
            return rows
        if self.encoder is None:
            self.encoder = PrintEncoder(directory / (ENCODER_HASH + ".onnx"))
        weights = print_weights(reference["ink"], self.encoder.measure(observations[2]))
        if weights.mean(0) @ reference["advantage"] <= 0:
            return rows
        native = np.array([self.catalog_indices[style["id"], style["weight"]] for _, _, style in rows])
        probabilities = print_probabilities(weights, reference["labels"], len(catalog))
        choices = assign_print_groups(native, probabilities, reference["native"],
                                      reference["labels"], float(reference["strength"]))
        self.version = VERSION
        return [(p, b, catalog[choice]) for (p, b, _), choice in zip(rows, choices, strict=True)]
