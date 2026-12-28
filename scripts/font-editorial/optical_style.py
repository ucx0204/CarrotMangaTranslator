"""Estimate Japanese print and scan characteristics to rank Korean type choices."""

from functools import cached_property, lru_cache
import json
import math

import cv2
import numpy as np

from imprint import cells
from palette_style import PaletteStyle
from print_style import leaf_nodes, load_arrays
from series_style import file_digest


def align_ink(cell):
    y, x = np.where(cell > max(24, float(cell.max()) * 0.24))
    if len(y) < 4:
        return None
    ink = cell[y.min() : y.max() + 1, x.min() : x.max() + 1]
    h, w = ink.shape
    if min(w, h) < 3 or not 0.30 < w / h < 2.8:
        return None
    tile = np.zeros((24, 24), np.uint8)
    method = cv2.INTER_AREA if max(h, w) > 20 else cv2.INTER_LINEAR
    tile[2:22, 2:22] = cv2.resize(ink, (20, 20), interpolation=method)
    return tile, math.log(w / h)


def ink_signature(tile):
    image = tile.astype(np.float32) / 255
    coarse = cv2.resize(
        cv2.GaussianBlur(image, (5, 5), 1.1), (10, 10), interpolation=cv2.INTER_AREA
    )
    fine = cv2.resize(image, (16, 16), interpolation=cv2.INTER_AREA)
    return np.concatenate((0.72 * fine.ravel(), coarse.ravel()))


def resize_template_channels(images, size):
    """Resize independent float images, respecting OpenCV's four-channel area filter."""
    resized = []
    for start in range(0, images.shape[2], 4):
        group = np.ascontiguousarray(images[:, :, start : start + 4])
        reduced = cv2.resize(group, (size, size), interpolation=cv2.INTER_AREA)
        resized.append(reduced.reshape(size * size, group.shape[2]).T)
    return np.concatenate(resized)


def scanned_templates(tiles, kernel):
    # OpenCV filters channels independently. Sharing the call keeps each glyph's own borders.
    images = np.ascontiguousarray(tiles.transpose(1, 2, 0))
    thinner = cv2.addWeighted(images, 0.48, cv2.erode(images, kernel), 0.52, 0)
    thicker = cv2.addWeighted(images, 0.48, cv2.dilate(images, kernel), 0.52, 0)
    widths = np.concatenate((thinner.reshape(images.shape), images, thicker.reshape(images.shape)), axis=2)
    signatures = []
    for blur in (0.26, 0.92):
        image = cv2.GaussianBlur(widths, (5, 5), blur).astype(np.float32) / 255
        coarse = resize_template_channels(cv2.GaussianBlur(image, (5, 5), 1.1), 10)
        fine = resize_template_channels(image, 16)
        signatures.append(np.column_stack((0.72 * fine, coarse)).reshape(3, len(tiles), 356))
    return np.stack(signatures, axis=2).transpose(1, 0, 2, 3).reshape(len(tiles), 6, 356)


class PackedPrintTiles:
    """Retain only the glyphs that scan_variants can select from the sealed R31 atlas."""

    def __init__(self, stream, valid):
        # The compressed tiles member is 400 MB when expanded. Stream complete
        # rows in C order so the dense and packed arrays never coexist.
        if np.lib.format.read_magic(stream) != (1, 0):
            raise ValueError("Unexpected print atlas format.")
        shape, fortran, dtype = np.lib.format.read_array_header_1_0(stream)
        if fortran or dtype != np.uint8 or shape != (*valid.shape, 24, 24):
            raise ValueError("Unexpected print tile dimensions.")
        self.positions = valid.cumsum(dtype=np.int32).reshape(valid.shape)
        self.positions[~valid] = 0
        self.pixels = np.empty((np.count_nonzero(valid) + 1, 24, 24), np.uint8)
        self.pixels[0] = 0
        offset = 1
        for start in range(0, len(valid), 256):
            rows = valid[start:start + 256].ravel()
            block = np.frombuffer(stream.read(len(rows) * 24 * 24), np.uint8).reshape(len(rows), 24, 24)
            indices = np.flatnonzero(rows)
            end = offset + len(indices)
            # All indices come from this block. Avoid np.take's default temporary copy.
            np.take(block, indices, axis=0, out=self.pixels[offset:end], mode="clip")
            offset = end
        if stream.read(1):
            raise ValueError("Trailing bytes in print tiles.")

    def __getitem__(self, key):
        return self.pixels[self.positions[key]]


class PrintAtlas:
    def __init__(self, path):
        with np.load(path, allow_pickle=False) as data:
            self.index = {int(code): idx for idx, code in enumerate(data["codes"])}
            self.aspects = data["aspects"]
            self.face_count = self.aspects.shape[1]
            with data.zip.open("tiles.npy") as stream:
                self.tiles = PackedPrintTiles(stream, np.isfinite(self.aspects))
        self.templates = lru_cache(maxsize=192)(self.scan_variants)

    def scan_variants(self, code):
        idx = self.index[code]
        valid = np.isfinite(self.aspects[idx])
        ratios = np.nan_to_num(self.aspects[idx])
        shapes = np.zeros((self.face_count, 6, 356), np.float32)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        indices = np.flatnonzero(valid)
        # Three stroke widths per face must fit OpenCV 5's 128-channel limit.
        # The shipped 25-face atlas still fits in one call.
        batch = 32
        for start in range(0, len(indices), batch):
            group = indices[start : start + batch]
            shapes[group] = scanned_templates(self.tiles[idx, group], kernel)
        return shapes, np.mean(shapes**2, axis=-1), ratios, valid

    def observe(self, gray, text, direction):
        found = {}
        for code, tile in cells(gray, text, direction, native=True):
            if code in found or code not in self.index:
                continue
            shape = align_ink(tile)
            if shape is not None:
                found[code] = shape
        ordered = sorted(found, key=lambda c: c * 2654435761 % 2147483629)
        kana = [c for c in ordered if c < 0x3400][:6]
        kanji = [c for c in ordered if c >= 0x3400][:5]
        result = []
        for codes in (kana, kanji):
            losses, weights = [], []
            for code in codes:
                patterns, norms, ratios, valid = self.templates(code)
                if valid.sum() < 3:
                    continue
                tile, ratio = found[code]
                observed = ink_signature(tile)
                residual = (
                    norms
                    + np.mean(observed**2)
                    - 2 * (patterns @ observed) / len(observed)
                )
                residual += 0.017 * np.abs(ratios - ratio)[:, None]
                residual[~valid] = 0.35
                error = float(residual.min())
                if error <= 0.135:
                    losses.append(residual)
                    weights.append(np.exp(-18 * error))
            mean = (
                np.average(losses, axis=0, weights=weights)
                if losses
                else np.full((self.face_count, 6), 0.25)
            )
            result.extend((len(losses), *mean.ravel()))
        return np.asarray(result, dtype=np.float32)


def chapter_print(raw):
    groups = raw.reshape(len(raw), 2, -1)
    faces = (groups.shape[-1] - 1) // 6
    features = []
    for script in groups.transpose(1, 0, 2):
        counts = script[:, 0]
        loss = script[:, 1:].reshape(-1, faces, 3, 2)
        valid = counts > 0
        blur = np.ones(2) / 2
        if valid.any():
            average = loss[valid].min((1, 2)).mean(0)
            blur = np.exp(-65 * (average - average.min()))
            blur /= blur.sum()
        density = (loss * blur).sum(-1)
        match = density.min(-1)
        context = np.median(match[valid], axis=0) if valid.any() else 0.25
        features.extend(
            (
                np.log1p(counts[:, None]),
                match,
                match - np.median(match, axis=1, keepdims=True),
                match - context,
                density.argmin(-1) / 2,
                density[:, :, 0] - density[:, :, 2],
                (loss[:, :, :, 1] - loss[:, :, :, 0]).mean(2),
            )
        )
    return np.column_stack(features).astype(np.float32)


class OpticalStyle(PaletteStyle):
    version = "editorial-optical-v7"

    def __init__(self, directory):
        super().__init__(directory)
        path = directory / "optical-manifest.json"
        manifest = json.loads(path.read_text("utf8"))
        expected = {
            "palette-manifest.json",
            "japanese-print-atlas.npz",
            "optical-forest.npz",
        }
        if (
            manifest.get("version") != OpticalStyle.version
            or set(manifest["files"]) != expected
        ):
            raise ValueError("Unexpected optical font model inventory.")
        for name in expected:
            if file_digest(directory / name) != manifest["files"][name]:
                raise ValueError("Optical model checksum mismatch: " + name)
        self.model_hash = file_digest(path)
        self.optical_weight = manifest["blend"]
        if not 0 < self.optical_weight <= 1:
            raise ValueError("Invalid optical blend.")
        # A complete chapter cache hit never samples a glyph. Verify both
        # models above, but only expand their arrays when a crop needs them.
        self.optical_directory = directory

    @cached_property
    def optical_atlas(self):
        return PrintAtlas(self.optical_directory / "japanese-print-atlas.npz")

    @cached_property
    def optical_forest(self):
        return load_arrays(self.optical_directory / "optical-forest.npz")

    def sample_region(self, gray, text, aligned_views, page_size, direction):
        return self.sample(gray, text, aligned_views, page_size), self.optical_atlas.observe(
            gray, text, direction
        )

    def score_observations(self, observations, prior):
        previous, raw = zip(*observations)
        scores, groups, normalized, features, glyphs = super().score_observations(
            previous, prior
        )
        raw = np.stack(raw)
        forest = self.optical_forest
        distribution = np.full_like(scores, 0.00001)
        nodes = leaf_nodes(forest, chapter_print(raw))
        distribution[:, forest["classes"]] += forest["leaves"][nodes].mean(
            axis=1, dtype=np.float64
        )
        counts = raw.reshape(len(raw), 2, -1)[:, :, 0].sum(1)
        weight = self.optical_weight * np.minimum(1, np.log1p(counts) / math.log(6))
        combined = np.exp(
            (1 - weight[:, None]) * np.log(scores + 1e-8)
            + weight[:, None] * np.log(distribution + 1e-8)
        )
        return (
            combined / combined.sum(1, keepdims=True),
            groups,
            normalized,
            features,
            glyphs,
        )
