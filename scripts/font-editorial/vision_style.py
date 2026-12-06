"""Compare Japanese print at two scales with the 2026 Qwen visual encoder on CPU."""

import hashlib
import json
import os

import cv2
import numpy as np
import onnxruntime as ort

from print_style import class_probabilities, load_arrays, unit
from sequence_style import SequenceStyle
from inference_options import session_options
from thread_tuning import cpu_encoder_options


def visual_inputs(gray, aligned_views):
    size = 192
    height, width = gray.shape
    scale = (size - 12) / max(height, width)
    w = max(1, round(width * scale))
    h = max(1, round(height * scale))
    whole = np.full((size, size), np.percentile(gray, 90), dtype=np.uint8)
    x, y = (size - w) // 2, (size - h) // 2
    method = cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC
    whole[y : y + h, x : x + w] = cv2.resize(gray, (w, h), interpolation=method)
    mosaic = 255 - np.block(
        [[aligned_views[0], aligned_views[1]], [aligned_views[2], aligned_views[3]]]
    )
    views = np.asarray(
        [whole, cv2.resize(mosaic, (size, size), interpolation=cv2.INTER_CUBIC)],
        dtype=np.float32,
    )
    values = views / 127.5 - 1
    # Match the published processor's 2x2 spatial merging and two identical video frames.
    tiles = (
        values.reshape(2, 6, 2, 16, 6, 2, 16)
        .transpose(0, 1, 4, 2, 5, 3, 6)
        .reshape(2, 144, 1, 1, 16, 16)
    )
    ink = (1 - tiles[:, :, 0, 0].mean((2, 3))) / 2
    mass = np.clip(ink - np.percentile(ink, 8, axis=1, keepdims=True), 0.02, 0.65)
    pixels = np.broadcast_to(tiles, (2, 144, 3, 2, 16, 16))
    return {
        "patches": np.ascontiguousarray(pixels.reshape(2, 144, -1)),
        "mass": mass.astype(np.float32),
    }


def visual_features(layers, gallery):
    features = {}
    for view in range(2):
        for depth in range(4):
            moments = []
            for moment, values in enumerate(
                np.split(layers[:, view, depth], 2, axis=1)
            ):
                suffix = f"{view}{depth}{moment}"
                moments.append(
                    unit(
                        (values - gallery["center" + suffix])
                        / gallery["scale" + suffix]
                    )
                )
            features[f"gallery{view}{depth}"] = unit(np.concatenate(moments, axis=1))
    return features


def vision_kernel(features, gallery, glyph_kernel):
    similarity = np.zeros_like(glyph_kernel)
    for view, weight in enumerate((0.9, 0.1)):
        for depth, contribution in enumerate((0.45, 0.35, 0.15, 0.05)):
            key = f"gallery{view}{depth}"
            similarity += weight * contribution * (features[key] @ gallery[key].T)
    return 0.3 * glyph_kernel + 0.7 * np.exp(-1.2 * np.maximum(0, 1 - similarity))


def compare_candidates(kernel, scores, gallery, correction):
    # A support-vector comparison is trained for each sufficiently represented pair of choices.
    margins = np.clip(2 * (kernel @ gallery["support"].T + gallery["intercept"]), -5, 5)
    logits = np.log(np.maximum(scores, 1e-7))
    adjusted = logits.copy()
    shortlist = np.argsort(logits, axis=1)[:, -3:]
    pairs = gallery["pairs"]
    table = np.zeros((scores.shape[1], scores.shape[1]), dtype=np.intp)
    table[pairs[:, 0], pairs[:, 1]] = -(np.arange(len(pairs)) + 1)
    table[pairs[:, 1], pairs[:, 0]] = np.arange(len(pairs)) + 1
    rows = np.arange(len(scores))
    for rank in range(3):
        choice = shortlist[:, rank]
        delta = np.zeros(len(scores))
        count = np.zeros(len(scores))
        for peer in range(3):
            if peer == rank:
                continue
            other = shortlist[:, peer]
            index = table[choice, other]
            margin = np.sign(index) * margins[rows, np.maximum(0, np.abs(index) - 1)]
            observed = margin != 0
            delta += np.where(
                observed, margin - logits[rows, choice] + logits[rows, other], 0
            )
            count += observed
        adjusted[rows, choice] += correction * delta / np.maximum(1, count)
    return class_probabilities(adjusted)


class VisionStyle(SequenceStyle):
    version = "editorial-vision-v4"

    def __init__(self, directory):
        super().__init__(directory)
        manifest = json.loads((directory / "vision-manifest.json").read_text("utf-8"))
        files = {"vision.onnx", "fusion-gallery.npz", "sequence-manifest.json"}
        if (
            manifest.get("version") != VisionStyle.version
            or set(manifest["files"]) != files
        ):
            raise ValueError("Unexpected editorial vision model inventory.")
        for name in files:
            with (directory / name).open("rb") as stream:
                if (
                    hashlib.file_digest(stream, "sha256").hexdigest()
                    != manifest["files"][name]
                ):
                    raise ValueError("Editorial vision checksum mismatch: " + name)
        device = os.environ.get("MGT_EDITORIAL_FONT_VISION_DEVICE", "cpu")
        options = cpu_encoder_options(directory / "vision.onnx") if device == "cpu" else session_options()
        providers = ["CPUExecutionProvider"]
        if device == "directml":
            if "DmlExecutionProvider" not in ort.get_available_providers():
                raise ValueError(
                    "Install requirements-directml.txt in the Windows font environment."
                )
            options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            options.enable_mem_pattern = False
            providers.insert(0, "DmlExecutionProvider")
        elif device != "cpu":
            raise ValueError("Unknown editorial vision device: " + device)
        self.vision = ort.InferenceSession(
            str(directory / "vision.onnx"), options, providers=providers
        )
        if self.vision.get_providers()[0] != providers[0]:
            raise RuntimeError(
                "Unable to initialize editorial vision device: " + device
            )
        self.visual_gallery = load_arrays(directory / "fusion-gallery.npz")

    def sample(self, gray, text, aligned_views, page_size):
        sample, glyphs = super().sample(gray, text, aligned_views, page_size)
        layers = self.vision.run(["layers"], visual_inputs(gray, aligned_views))[0]
        return sample, glyphs, layers

    def score_observations(self, observations, prior):
        samples, glyphs, layers = zip(*observations)
        scores, groups, normalized, glyph_kernel = self.score(samples, prior)
        features = visual_features(np.stack(layers), self.visual_gallery)
        kernel = vision_kernel(features, self.visual_gallery, glyph_kernel)
        visual = class_probabilities((kernel @ self.visual_gallery["coef"]) * 6)
        amount, geometric, correction, _ = self.visual_gallery["policy"]
        if geometric:
            scores = (scores + 1e-7) ** (1 - amount) * (visual + 1e-7) ** amount
        else:
            scores = (1 - amount) * scores + amount * visual
        scores = compare_candidates(kernel, scores, self.visual_gallery, correction)
        return scores, groups, normalized, features, glyphs

    def predict(self, observations, prior, pages):
        scores, groups, normalized, _, glyphs = self.score_observations(
            observations, prior
        )
        return (
            self.decode(scores, groups, normalized, glyphs, pages)
            if self.visual_gallery["policy"][3]
            else scores
        )
