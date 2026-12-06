"""Estimate expensive visual features from measurements of representative type in the same chapter."""

from typing import NamedTuple

import cv2
import numpy as np

from match_chapter import Matcher
from palette_style import document_patches, script_strokes
from sequence_style import SequenceStyle
from vision_style import visual_inputs


class Region(NamedTuple):
    sequence: tuple
    strokes: np.ndarray
    optical: np.ndarray
    thumbnail: np.ndarray
    png: np.ndarray
    text: str
    patches: np.ndarray


def squared_distances(descriptors):
    values = np.stack(descriptors).reshape(len(descriptors), -1).astype(np.float32)
    low, center, high = np.quantile(values, [.15, .5, .85], axis=0).astype(np.float32)
    floor = max(.0001, float(np.median(high - low)) * .12)
    scaled = ((values - center) / np.maximum(high - low, floor)).clip(-3, 3)
    gram = scaled @ scaled.T / scaled.shape[1]
    diagonal = gram.diagonal().copy()
    return np.maximum(0, diagonal[:, None] + diagonal - 2 * gram)


def representative_weights(regions):
    count = len(regions)
    budget = min(count, max(8, int(np.ceil(count * .38))))
    if budget == count:
        return list(range(count)), np.eye(count, dtype=np.float32)

    descriptors = (
        ([r.sequence[0][0].mean(0) for r in regions], .28),
        ([r.sequence[0][-1] for r in regions], .27),
        ([r.strokes for r in regions], .14),
        ([r.optical for r in regions], .12),
        ([r.thumbnail for r in regions], .19),
    )
    distance = sum(weight * squared_distances(values) for values, weight in descriptors)
    radius = max(float(np.median(distance)), .01)
    kernel = np.exp(-distance / radius).astype(np.float64)

    # Each new measurement covers the region least explained by previous measurements.
    selected = []
    basis = np.empty((count, budget))
    variance = np.ones(count)
    for column in range(budget):
        pivot = int(variance.argmax()) if column else int(distance.sum(1).argmin())
        selected.append(pivot)
        residual = kernel[:, pivot] - basis[:, :column] @ basis[pivot, :column]
        basis[:, column] = residual / max(.001, np.sqrt(max(0, variance[pivot])))
        variance = np.maximum(0, variance - basis[:, column] ** 2)
        variance[selected] = -1

    subset = kernel[np.ix_(selected, selected)]
    weights = np.linalg.solve(subset + np.eye(budget) * .035, kernel[selected]).T
    weights += (1 - weights.sum(1, keepdims=True)) / budget
    weights[selected] = np.eye(budget)
    return selected, weights.astype(np.float32)


def interpolate(features, weights):
    measured = np.stack(features)
    return (weights @ measured.reshape(len(measured), -1)).reshape(len(weights), *measured.shape[1:])


class RepresentativeChapterMatcher(Matcher):
    def __init__(self, directory):
        super().__init__(directory)
        if self.version != "editorial-reletter-v9":
            raise ValueError("Representative sampling requires the reletter-v9 model package.")
        self.version = "editorial-representative-v1"

    def sample_region(self, pixels, text, aligned_views, page_size, direction):
        sequence = SequenceStyle.sample(self.print_style, pixels, text, aligned_views, page_size)
        strokes = script_strokes(pixels, text)
        optical = self.print_style.optical_atlas.observe(pixels, text, direction)
        thumbnail = cv2.resize(pixels, (12, 12), interpolation=cv2.INTER_AREA)
        ok, png = cv2.imencode(".png", pixels, [cv2.IMWRITE_PNG_COMPRESSION, 1])
        if not ok:
            raise ValueError("Could not buffer the original font crop.")
        return Region(sequence, strokes, optical, thumbnail, png, text, aligned_views)

    def measure(self, regions):
        selected, weights = representative_weights(regions)
        visual, document = [], []
        for index in selected:
            region = regions[index]
            pixels = cv2.imdecode(region.png, cv2.IMREAD_GRAYSCALE)
            visual.append(self.print_style.vision.run(["layers"], visual_inputs(pixels, region.patches))[0])
            document.append(self.print_style.document.run(
                ["print"], document_patches(pixels, region.text, region.patches)
            )[0])
        for region, vision, printed in zip(
            regions, interpolate(visual, weights), interpolate(document, weights), strict=True
        ):
            sample, glyphs = region.sequence
            ink = np.concatenate([printed.ravel(), sample[-1], region.strokes])
            yield (((sample, glyphs, vision), ink), region.optical)

    def styles_from_observations(self, observations, scope):
        blocks, views, aligned, glyphs, regions = observations
        if not regions:
            return []
        # Bound the covariance matrix and temporary embeddings. Each group spans the chapter.
        # Restore the original order before the shared chapter decoder considers every region together.
        groups = (len(regions) + 383) // 384
        samples = [None] * len(regions)
        for group in range(groups):
            samples[group::groups] = self.measure(regions[group::groups])
        return super().styles_from_observations((blocks, views, aligned, glyphs, samples), scope)
