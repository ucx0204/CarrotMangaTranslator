"""Prepare a small, work-scoped sample of a previously lettered chapter."""

import json
import os
import shutil
import tempfile
from contextlib import contextmanager
from pathlib import Path

import numpy as np

from reviewed_print import (
    ENCODER_HASH, PrintEncoder, assign_print_groups, normalized_print, print_distances,
    print_probabilities, print_weights, reference_key,
)
from series_style import file_digest, scope_file


def select_samples(ink):
    if len(ink) <= 10:
        return np.arange(len(ink))
    scaled = normalized_print(ink)
    distance = print_distances(scaled, scaled)
    density = np.exp(-distance / max(.01, np.median(distance))).mean(0)
    used = [int(density.argmax())]
    while len(used) < 10:
        merit = distance[:, used].min(1) * density ** 2
        merit[used] = -1
        used.append(int(merit.argmax()))
    return np.sort(used)


def evaluate_previous(ink, pages, native, labels, count):
    strengths = (.04, .15, .32)
    compact = native.copy()
    matches = np.zeros(len(strengths))
    for page in np.unique(pages):
        test = pages == page
        if test.all():
            break
        weights = print_weights(ink[~test], ink[test])
        probabilities = print_probabilities(weights, labels[~test], count)
        compact[test] = probabilities.argmax(1)
        for i, strength in enumerate(strengths):
            choices = assign_print_groups(native[test], probabilities, native[~test], labels[~test], strength)
            matches[i] += np.count_nonzero(choices == labels[test])
    strength = max(zip(matches, strengths))[1]
    advantage = (compact == labels).astype(np.int8) - (native == labels).astype(np.int8)
    return strength, advantage


@contextmanager
def staged_file(directory):
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as handle:
        path = Path(handle.name)
    try:
        yield path
    finally:
        path.unlink(missing_ok=True)


def register_print(matcher, chapter, targets, directory, encoder_path):
    work, source = chapter["workId"], chapter["id"]
    if not work or not source or not targets or not all(targets) or source in targets:
        raise ValueError("Select a different, later chapter in the same work.")
    candidates = [
        (page["id"], b["id"]) for page in chapter["pages"] for b in page["blocks"]
        if b.get("textRole", "ordinary") == "ordinary" and not b.get("fontRole", "").startswith("sfx_")
        and b.get("sourceText", "").strip() and b.get("translatedText", "").strip()
    ]
    allowed = {candidates[i] for i in np.linspace(0, len(candidates) - 1, min(256, len(candidates)), dtype=int)}
    pages = [
        {**page, "blocks": [b for b in page["blocks"] if (page["id"], b["id"]) in allowed]}
        for page in chapter["pages"]
    ]
    observations = matcher.observations({**chapter, "pages": pages}, True)
    if not observations[0]:
        raise ValueError("The reference has no reviewed ordinary text.")
    encoder = PrintEncoder(encoder_path)
    ink = encoder.measure(observations[2])
    indices = select_samples(ink)
    ink = ink[indices]
    subset = tuple([items[i] for i in indices] if items else [] for items in observations)
    rows = matcher.styles_from_observations(subset, None)
    catalog = {(c["id"], c["weight"]): i for i, c in enumerate(matcher.policy["choices"])}
    native = np.array([catalog[s["id"], s["weight"]] for _, _, s in rows])
    labels = np.array([catalog[b["fontFamily"], b["fontWeight"]] for _, b, _ in rows])
    strength, advantage = evaluate_previous(ink, np.array([p for p, _, _ in rows]), native, labels, len(catalog))
    key = reference_key(matcher.print_style.model_hash)
    directory.mkdir(parents=True, exist_ok=True)
    graph = directory / (ENCODER_HASH + ".onnx")
    if not graph.is_file() or file_digest(graph) != ENCODER_HASH:
        with staged_file(directory) as stage:
            shutil.copyfile(encoder_path, stage)
            if file_digest(stage) != ENCODER_HASH:
                raise ValueError("Reviewed print encoder changed during registration.")
            os.replace(stage, graph)
    with staged_file(directory) as stage:
        with stage.open("wb") as stream:
            np.savez_compressed(stream, ink=ink, native=native, labels=labels, advantage=advantage, strength=strength)
        digest = file_digest(stage)
        os.replace(stage, directory / (digest + ".npz"))
    for target in targets:
        pointer = dict(key=key, work=work, chapter=source, target=target,
                       pages=[p["id"] for p in chapter["pages"]], sha256=digest)
        with staged_file(directory) as stage:
            stage.write_text(json.dumps(pointer), encoding="utf-8")
            os.replace(stage, scope_file(directory, key, work, target))
    return len(rows)
