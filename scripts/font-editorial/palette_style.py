"""Compare original Japanese lettering with Korean specimens across a whole chapter."""

import json
import math

import cv2
import numpy as np
import onnxruntime as ort

import editorial_raster
from aligned import aligned, scanline_lengths
from imprint import cells
from print_style import class_probabilities, load_arrays
from series_style import SeriesStyle, file_digest
from inference_options import session_options
from thread_tuning import cpu_encoder_options


def document_patches(gray, text, aligned_views):
    border = np.concatenate((gray[0], gray[-1], gray[:, 0], gray[:, -1]))
    if np.median(border) < 100:
        gray = 255 - gray
        aligned_views = aligned(gray, text)
    height, width = gray.shape
    scale = 308 / max(height, width)
    w, h = max(1, round(width * scale)), max(1, round(height * scale))
    sheet = np.full((320, 320), np.percentile(gray, 90), dtype=np.uint8)
    x, y = (320 - w) // 2, (320 - h) // 2
    method = cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC
    sheet[y : y + h, x : x + w] = cv2.resize(gray, (w, h), interpolation=method)
    a, b, c, d = aligned_views[:4]
    mosaic = cv2.resize(
        255 - np.block([[a, b], [c, d]]), (320, 320), interpolation=cv2.INTER_CUBIC
    )
    views = (np.asarray([sheet, mosaic], dtype=np.float32) - 127.5) / 127.5
    patches = (
        views.reshape(2, 10, 2, 16, 10, 2, 16)
        .transpose(0, 1, 4, 2, 5, 3, 6)
        .reshape(2, 400, 256)
    )
    ink = (1 - patches.mean(-1)) / 2
    mass = np.clip(ink - np.percentile(ink, 8, axis=1, keepdims=True), 0.015, 0.65)
    return {
        "gray": np.ascontiguousarray(patches),
        "mass": np.asarray(mass / mass.sum(1, keepdims=True), np.float32),
    }


def native_strokes(tile):
    _, binary = cv2.threshold(tile, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    measured = editorial_raster.stroke_features(tile, binary)
    if measured is not None:
        return measured or None
    y, x = np.nonzero(binary)
    if len(x) < 4:
        return None
    height, width = tile.shape
    em = max(height, width)
    ink = tile / 255.0
    mask = np.pad((binary > 0).astype(np.uint8), 2)
    distance = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    ridge = (distance > 0) & (
        distance >= cv2.dilate(distance, np.ones((3, 3), np.uint8)) - 0.001
    )
    radii = distance[ridge]
    features = [
        ink.mean(),
        ink.std(),
        min(height, width) / em,
        (x.max() - x.min() + 1) / width,
        (y.max() - y.min() + 1) / height,
    ]
    features.extend(np.percentile(2 * radii / em, [10, 35, 60, 85, 95]))
    features.append((radii == 1).mean())
    for lines in [mask, mask.T]:
        spans = scanline_lengths(lines) / em
        short = spans[spans < 0.45]
        features.extend(np.percentile(short, [20, 50, 80]) if len(short) else (0, 0, 0))
    for fraction in (0.035, 0.065, 0.11):
        radius = max(1, round(em * fraction))
        size = 2 * radius + 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size))
        features.append(cv2.erode(mask, kernel).sum() / mask.sum())
    return features


def script_strokes(gray, text):
    by_character = {}
    for code, glyph in cells(gray, text, native=True):
        profile = native_strokes(glyph)
        if profile is not None:
            by_character.setdefault(code, []).append(profile)
    shapes = {code: np.median(values, axis=0) for code, values in by_character.items()}
    result = []
    for lo, hi in ((0, 0x10FFFF), (0x3040, 0x30FF), (0x3400, 0x9FFF)):
        group = [shape for code, shape in shapes.items() if lo <= code <= hi]
        result.append(math.log1p(len(group)))
        result.extend(np.median(group, axis=0) if group else np.zeros(20))
    return np.asarray(result, np.float32)


def peer_probabilities(emissions, identities):
    choices = []
    for scores, keys in zip(emissions, identities):
        first = class_probabilities(scores)
        count = len(first)
        if count == 1:
            choices.append(first)
            continue
        # Keep the full chapter in the vote while bounding the temporary affinity matrix.
        row_count = max(1, min(256, 1_048_576 // count))
        adjusted = np.empty_like(scores)
        for start in range(0, count, row_count):
            end = min(count, start + row_count)
            affinity = 10 * (keys[start:end] @ keys.T)
            affinity[np.arange(end - start), np.arange(start, end)] = -1000
            vote = class_probabilities(affinity) @ first
            adjusted[start:end] = scores[start:end] + 0.28 * np.log(vote + 0.025)
        choices.append(class_probabilities(adjusted))
    return np.mean(choices, axis=0)


class PaletteStyle(SeriesStyle):
    version = "editorial-palette-v6"

    def __init__(self, directory):
        super().__init__(directory)
        path = directory / "palette-manifest.json"
        manifest = json.loads(path.read_text("utf8"))
        expected = {
            "series-manifest.json",
            "chapter-palette.onnx",
            "chapter-calibration.npz",
            "kanana-strokes-fp32.onnx",
        }
        if (
            manifest.get("version") != PaletteStyle.version
            or set(manifest["files"]) != expected
        ):
            raise ValueError("Unexpected editorial palette model inventory.")
        for name in expected:
            if file_digest(directory / name) != manifest["files"][name]:
                raise ValueError("Editorial palette checksum mismatch: " + name)
        self.model_hash = file_digest(path)
        self.blend = manifest["blend"]
        if not 0 < self.blend <= 1:
            raise ValueError("Invalid editorial palette blend.")
        self.calibration = load_arrays(directory / "chapter-calibration.npz")
        options = self.vision.get_session_options()
        providers = self.vision.get_providers()
        if providers[0] == "CPUExecutionProvider":
            options = cpu_encoder_options(directory / "kanana-strokes-fp32.onnx")
        self.document = ort.InferenceSession(
            str(directory / "kanana-strokes-fp32.onnx"), options, providers=providers
        )
        if self.document.get_providers()[0] != providers[0]:
            raise RuntimeError(
                "Unable to initialize the document encoder on " + providers[0]
            )
        chapter_options = session_options()
        chapter_options.enable_mem_pattern = options.enable_mem_pattern
        self.chapter_reader = ort.InferenceSession(
            str(directory / "chapter-palette.onnx"),
            chapter_options,
            providers=["CPUExecutionProvider"],
        )

    def sample(self, gray, text, aligned_views, page_size):
        previous = super().sample(gray, text, aligned_views, page_size)
        encoded = self.document.run(
            ["print"], document_patches(gray, text, aligned_views)
        )[0]
        # The existing native print vector is also a component of the palette's training input.
        region = np.concatenate(
            [encoded.ravel(), previous[0][-1], script_strokes(gray, text)]
        )
        return previous, region

    def score_observations(self, observations, prior):
        previous, regions = zip(*observations)
        scores, groups, normalized, features, glyphs = super().score_observations(
            previous, prior
        )
        z = np.clip(
            (np.stack(regions) - self.calibration["mean"]) / self.calibration["scale"],
            -5,
            5,
        )
        lower, median, upper = np.percentile(z, (10, 50, 90), axis=0).astype(np.float32)
        relative = np.clip((z - median) / np.maximum(0.55, upper - lower), -4, 4)
        outputs = self.chapter_reader.run(
            None, {"print": np.column_stack([z, relative]).astype(np.float32)}
        )
        palette = peer_probabilities(*outputs)
        combined = class_probabilities(
            (1 - self.blend) * np.log(scores + 1e-8)
            + self.blend * np.log(palette + 1e-8)
        )
        return combined, groups, normalized, features, glyphs
