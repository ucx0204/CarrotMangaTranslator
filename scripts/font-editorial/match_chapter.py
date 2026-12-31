"""Apply local editorial font matching to an independent copy of a saved manga chapter."""

import argparse
import hashlib
import json
import math
import os
import tempfile
from pathlib import Path
import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image
from aligned import sample_views
from rank import predict
from imprint import cells, evidence, refine, share_cell_alignment
from inference_options import session_options

HERE = Path(__file__).resolve().parent


def read(path):
    return json.loads(path.read_text("utf-8-sig"))


class Matcher:
    def __init__(self, directory=HERE, use_imprints=True):
        for name, digest in read(directory / "model-seal.json").items():
            if hashlib.sha256((directory / name).read_bytes()).hexdigest() != digest:
                raise ValueError("Model bundle checksum mismatch: " + name)
        cv2.setNumThreads(1)
        options = session_options()
        self.nets = [
            ort.InferenceSession(
                str(directory / f), options, providers=["CPUExecutionProvider"]
            )
            for f in ("reader.onnx", "reader-aligned.onnx")
        ]
        with np.load(directory / "gallery.npz", allow_pickle=False) as gallery:
            self.gallery = gallery["emb"]
            self.labels = gallery["y"]
        self.policy = read(directory / "policy.json")
        self.imprint_settings = None
        self.print_style = None
        self.version = "editorial-glyph-v1"
        if (directory / "impression-manifest.json").is_file():
            from impression_style import ImpressionStyle

            self.print_style = ImpressionStyle(directory)
            self.version = self.print_style.version
        elif (directory / "optical-manifest.json").is_file():
            from optical_style import OpticalStyle

            self.print_style = OpticalStyle(directory)
            self.version = self.print_style.version
        elif (directory / "palette-manifest.json").is_file():
            from palette_style import PaletteStyle

            self.print_style = PaletteStyle(directory)
            self.version = self.print_style.version
        elif (directory / "series-manifest.json").is_file():
            from series_style import SeriesStyle

            self.print_style = SeriesStyle(directory)
            self.version = self.print_style.version
        elif (directory / "vision-manifest.json").is_file():
            from vision_style import VisionStyle

            self.print_style = VisionStyle(directory)
            self.version = self.print_style.version
        elif (directory / "sequence-manifest.json").is_file():
            from sequence_style import SequenceStyle

            self.print_style = SequenceStyle(directory)
            self.version = self.print_style.version
        elif (directory / "print-manifest.json").is_file():
            from print_style import PrintStyle

            self.print_style = PrintStyle(directory)
            self.version = self.print_style.version
        if use_imprints:
            for name, digest in read(directory / "imprint-seal.json").items():
                if (
                    hashlib.sha256((directory / name).read_bytes()).hexdigest()
                    != digest
                ):
                    raise ValueError("Imprint checksum mismatch: " + name)
            with np.load(directory / "imprints.npz", allow_pickle=False) as stored:
                self.bank = {
                    k: (
                        stored[k]
                        if k != "glyphs"
                        else stored[k].astype(np.float32) / 950
                    )
                    for k in stored
                }
            self.imprint_settings = read(directory / "imprint-policy.json")["settings"]

    def probabilities(self, views, aligned_views):
        config = self.policy["config"]
        a = config["aligned"]
        outputs = []
        for net, source in zip(self.nets, (views, aligned_views)):
            batches = [
                net.run(
                    ["logits", "embedding"], {"patches": np.stack(source[j : j + 24])}
                )
                for j in range(0, len(source), 24)
            ]
            outputs.append([np.concatenate([b[i] for b in batches]) for i in range(2)])
        (log0, emb0), (log1, emb1) = outputs
        emb = np.concatenate([emb0 * np.sqrt(1 - a), emb1 * np.sqrt(a)], axis=1).astype(
            np.float32
        )
        return predict(
            log0 * (1 - a) + log1 * a, emb, self.gallery, self.labels, config
        )

    def source_prior(self, views, aligned_views, glyphs):
        pred = self.probabilities(views, aligned_views)
        if self.imprint_settings is not None:
            votes, links = evidence(glyphs, self.bank, len(self.policy["choices"]))
            pred = refine(pred, votes, links, self.imprint_settings)
        return pred

    def choose(
        self,
        views,
        aligned_views,
        glyphs=None,
        print_samples=None,
        pages=None,
        scope=None,
    ):
        pred = self.source_prior(views, aligned_views, glyphs)
        if print_samples and hasattr(self.print_style, "predict_scoped"):
            pred = self.print_style.predict_scoped(print_samples, pred, pages, scope)
        elif self.print_style is not None and print_samples:
            pred = self.print_style.predict(print_samples, pred, pages)
        return [self.policy["choices"][i] for i in pred.argmax(1)]

    def sample_region(self, pixels, text, aligned_views, page_size, direction):
        return self.print_style.sample_region(pixels, text, aligned_views, page_size, direction)

    def observations(self, chapter, require_translation, into=None, *, preserve_horizontal=False):
        if into is None:
            into = ([], [], [], [], [])
        blocks, views, aligned_views, glyphs, print_samples = into
        for p in chapter["pages"]:
            eligible = [
                b
                for b in p["blocks"]
                if b.get("textRole", "ordinary") == "ordinary"
                and b.get("sourceText", "").strip()
                and (not require_translation or b.get("translatedText", "").strip())
            ]
            if not eligible:
                continue
            with Image.open(p["imagePath"]) as image:
                gray = image.convert("L")
            for b in eligible:
                box = b["bbox"]
                x, y, width, height = [box[k] for k in ("x", "y", "w", "h")]
                denominator = 1
                if b.get("bboxSpace") in (None, "normalized_1000"):
                    if getattr(self.print_style, "use_training_boxes", False):
                        # Match the training crops' operation order at integer pixel boundaries.
                        sx, sy, denominator = gray.width, gray.height, 1000
                    else:
                        sx, sy = gray.width / 1000, gray.height / 1000
                elif b.get("bboxSpace") == "pixels":
                    sx, sy = 1, 1
                else:
                    raise ValueError(
                        "Unsupported bboxSpace: " + str(b.get("bboxSpace"))
                    )
                roi = (
                    max(0, math.floor(x * sx / denominator)),
                    max(0, math.floor(y * sy / denominator)),
                    min(gray.width, math.ceil((x + width) * sx / denominator)),
                    min(gray.height, math.ceil((y + height) * sy / denominator)),
                )
                if roi[2] <= roi[0] or roi[3] <= roi[1]:
                    continue
                pixels = np.array(gray.crop(roi))
                context, body, source = sample_views(pixels, b["sourceText"])
                views.append(context)
                aligned_views.append(body)
                with share_cell_alignment(
                    pixels, b["sourceText"], preserve_horizontal=preserve_horizontal, source=source
                ):
                    if self.print_style is not None:
                        print_samples.append(
                            self.sample_region(
                                pixels,
                                b["sourceText"],
                                aligned_views[-1],
                                gray.size,
                                b.get("sourceDirection"),
                            )
                        )
                    if self.imprint_settings is not None:
                        occ = cells(pixels, b["sourceText"], b.get("sourceDirection"))
                        glyphs.append(([ch for ch, v in occ], [v for ch, v in occ]))
                blocks.append((p["id"], b))
        return into

    def styles_for(self, chapter, *, require_translation=True, scope=None):
        return self.styles_from_observations(self.observations(chapter, require_translation), scope)

    def styles_from_observations(self, observations, scope):
        blocks, views, aligned_views, glyphs, print_samples = observations
        if not blocks:
            return []
        return [
            (p, b, s)
            for (p, b), s in zip(
                blocks,
                self.choose(
                    views,
                    aligned_views,
                    glyphs,
                    print_samples,
                    [page for page, _ in blocks],
                    scope,
                ),
            )
        ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("chapter", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--assets", type=Path, default=HERE)
    parser.add_argument("--vision-device", choices=("cpu", "directml"))
    args = parser.parse_args()
    if args.vision_device:
        if (
            args.vision_device == "directml"
            and not (args.assets / "vision-manifest.json").is_file()
        ):
            parser.error("DirectML requires a package containing the visual encoder.")
        os.environ["MGT_EDITORIAL_FONT_VISION_DEVICE"] = args.vision_device
    chapter = read(args.chapter)
    styles = Matcher(args.assets).styles_for(
        chapter, scope=(chapter.get("workId"), chapter.get("id"))
    )
    for _, block, style in styles:
        block.update(
            fontFamily=style["id"],
            fontWeight=style["weight"],
            bold=style["weight"] >= 600,
        )
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf8", dir=args.output.parent, delete=False
        ) as handle:
            temporary = Path(handle.name)
            json.dump(chapter, handle, ensure_ascii=False, indent=2)
        # Atomically publish a complete copy and fail if the requested output already exists.
        os.link(temporary, args.output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    print(len(styles), "ordinary regions styled")


if __name__ == "__main__":
    main()
