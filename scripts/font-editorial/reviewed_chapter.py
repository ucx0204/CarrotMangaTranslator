"""Register a reviewed earlier chapter as a local reference for specified later chapters."""

import argparse
import json
import os
import tempfile
from pathlib import Path

import numpy as np

from match_chapter import Matcher, read
from series_style import SeriesStyle, file_digest, scope_file


def register(matcher, chapter, targets, directory):
    model = matcher.print_style
    if not isinstance(model, SeriesStyle):
        raise ValueError("A series model package is required.")
    work, source = chapter["workId"], chapter["id"]
    if not work or not source or not all(targets) or source in targets:
        raise ValueError("Select a different, later chapter in the same work.")
    blocks, views, aligned_views, glyphs, samples = matcher.observations(chapter, True)
    if not blocks:
        raise ValueError("The reference has no reviewed ordinary text.")
    catalog = {
        (c["id"], c["weight"]): i for i, c in enumerate(matcher.policy["choices"])
    }
    labels = [
        catalog[(block["fontFamily"], block["fontWeight"])] for _, block in blocks
    ]
    prior = matcher.source_prior(views, aligned_views, glyphs)
    scores, groups, normalized, features, _ = model.score_observations(samples, prior)
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as handle:
        temp = Path(handle.name)
    try:
        with temp.open("wb") as stream:
            np.savez_compressed(
                stream,
                scores=scores,
                labels=np.array(labels),
                pg=normalized,
                **features,
                **{f"g{i}": v for i, v in enumerate(groups)},
            )
        digest = file_digest(temp)
        os.replace(temp, directory / (digest + ".npz"))
        for target in targets:
            pointer = dict(
                model=model.model_hash,
                work=work,
                chapter=source,
                target=target,
                pages=[p["id"] for p in chapter["pages"]],
                sha256=digest,
            )
            with tempfile.NamedTemporaryFile(
                dir=directory, delete=False, mode="w", encoding="utf-8"
            ) as out:
                temp = Path(out.name)
                json.dump(pointer, out, ensure_ascii=True)
            os.replace(temp, scope_file(directory, model.model_hash, work, target))
    finally:
        temp.unlink(missing_ok=True)
    return len(labels)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "chapter",
        type=Path,
        help="Earlier saved chapter with reviewed fonts and explicit weights",
    )
    parser.add_argument("--assets", type=Path, required=True)
    parser.add_argument("--references", type=Path, required=True)
    parser.add_argument("--later-chapter-id", action="append", required=True)
    parser.add_argument("--compact-encoder", type=Path, help="Verified PP-OCRv6 print encoder for the reviewed profile")
    args = parser.parse_args()
    chapter = read(args.chapter)
    if args.compact_encoder:
        from representative_chapter import RepresentativeChapterMatcher
        from reviewed_print_reference import register_print

        count = register_print(RepresentativeChapterMatcher(args.assets), chapter, args.later_chapter_id,
                               args.references, args.compact_encoder)
    else:
        count = register(Matcher(args.assets), chapter, args.later_chapter_id, args.references)
    print(count, "reviewed ordinary choices registered")


if __name__ == "__main__":
    main()
