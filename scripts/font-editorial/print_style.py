"""Apply the CPU font identifier and the chapter's learned editorial style mapping."""

import hashlib
import json
import numpy as np
import onnxruntime as ort
from print_sampling import observe
from thread_tuning import cpu_encoder_options

FILES = {
    "glyphdna.onnx",
    "print-atlas.npz",
    "print-gallery.npz",
    "print-trees.npz",
    "imprint-seal.json",
}


def unit(rows):
    return (
        rows / np.maximum(1e-7, np.linalg.norm(rows, axis=1, keepdims=True))
    ).astype(np.float32)


def load_arrays(path):
    with np.load(path, allow_pickle=False) as archive:
        return {name: archive[name] for name in archive.files}


def class_probabilities(scores):
    weight = np.exp(scores - scores.max(1, keepdims=True))
    return weight / weight.sum(1, keepdims=True)


def glyph_similarity(groups, gallery):
    upright, all_letters, scripts, ink, contrast = groups
    shape = (
        0.44 * (upright @ gallery["g0"].T)
        + 0.34 * (all_letters @ gallery["g1"].T)
        + 0.22 * (scripts @ gallery["g2"].T)
    )
    distance = (
        0.74 * np.maximum(0, 1 - shape)
        + 0.12 * np.maximum(0, 1 - ink @ gallery["g3"].T)
        + 0.14 * np.maximum(0, 1 - contrast @ gallery["g4"].T)
    )
    return np.exp(-4 * distance)


def leaf_nodes(forest, features):
    nodes = np.broadcast_to(
        forest["roots"], (len(features), len(forest["roots"]))
    ).copy()
    rows = np.arange(len(features))[:, None]
    while True:
        left = forest["left"][nodes]
        active = left >= 0
        if not active.any():
            break
        column = np.maximum(0, forest["features"][nodes])
        child = np.where(
            features[rows, column] <= forest["cut"][nodes], left, forest["right"][nodes]
        )
        nodes = np.where(active, child, nodes)
    return nodes


def forest_probabilities(forest, features):
    return forest["values"][leaf_nodes(forest, features)].mean(axis=1)


class PrintStyle:
    version = "editorial-print-v2"

    def __init__(self, directory):
        manifest = json.loads((directory / "print-manifest.json").read_text("utf-8"))
        if (
            manifest.get("version") != PrintStyle.version
            or set(manifest["files"]) != FILES
        ):
            raise ValueError("Unexpected editorial print model inventory.")
        for name in FILES:
            with (directory / name).open("rb") as stream:
                if (
                    hashlib.file_digest(stream, "sha256").hexdigest()
                    != manifest["files"][name]
                ):
                    raise ValueError("Editorial print model checksum mismatch: " + name)
        options = cpu_encoder_options(directory / "glyphdna.onnx")
        self.session = ort.InferenceSession(
            str(directory / "glyphdna.onnx"),
            options,
            providers=["CPUExecutionProvider"],
        )
        self.atlas = load_arrays(directory / "print-atlas.npz")
        self.gallery = load_arrays(directory / "print-gallery.npz")
        self.forest = load_arrays(directory / "print-trees.npz")

    def sample_region(self, gray, text, aligned_views, page_size, direction):
        return self.sample(gray, text, aligned_views, page_size)

    def sample(self, gray, text, aligned_views, page_size):
        return observe(self.session, self.atlas, gray, text, aligned_views, page_size)

    def predict(self, observations, prior, pages=None):
        scores, _, _, _ = self.score(observations, prior)
        return scores

    def score(self, observations, prior):
        embedded, attributes, morphology, atlas, press = [
            np.stack(part) for part in zip(*observations)
        ]
        model = self.gallery
        upright = unit(embedded[:, 0])
        all_letters = unit(embedded[:, 1])
        scripts = unit(unit(embedded[:, 2]) + unit(embedded[:, 3]))
        raw = np.concatenate([attributes.mean(1), morphology], axis=1).astype(
            np.float32
        )
        ink = unit(np.clip((raw - model["center0"]) / model["scale0"], -4, 4))
        contrast = unit(np.clip((atlas - model["center1"]) / model["scale1"], -4, 4))
        groups = (upright, all_letters, scripts, ink, contrast)
        glyph_kernel = glyph_similarity(groups, model)
        normalized = unit(np.clip((press - model["pcenter"]) / model["pscale"], -5, 5))
        press_kernel = np.exp(-2.5 * np.maximum(0, 1 - normalized @ model["pg"].T))
        press_weight, tree_weight, prior_weight, _ = model["mix"]
        kernel = (1 - press_weight) * glyph_kernel + press_weight * press_kernel
        learned = class_probabilities((kernel @ model["coef"]) * 6)
        chapter = [
            press - np.percentile(press, p, axis=0).astype(press.dtype)
            for p in (30, 50, 75)
        ]
        values = np.concatenate(
            [upright, all_letters, raw, atlas, press, *chapter], axis=1
        ).astype(np.float32)
        trees = forest_probabilities(self.forest, values)
        scores = (1 - prior_weight) * (
            (1 - tree_weight) * learned + tree_weight * trees
        ) + prior_weight * prior
        return (
            scores,
            groups,
            normalized,
            glyph_kernel,
        )
