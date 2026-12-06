"""Rehearse the previous chapter's Korean lettering on withheld pages before applying it forward."""

import os
from pathlib import Path
import tempfile
import zipfile

import numpy as np

from confirmed_types import confirmed_choices, reference_inputs, votes_by_page
from reviewed_print import PrintEncoder, assign_print_groups, print_probabilities, print_weights
from series_print_palette import GALLERY_NAME, registered_palette


VERSION = "editorial-series-palette-v1"
STRENGTHS = (.04, .15, .32)


def compare_choices(ink, target_ink, earlier, labels, current, count):
    weights = print_weights(ink, target_ink)
    probabilities = print_probabilities(weights, labels, count)
    return [assign_print_groups(current, probabilities, earlier, labels, strength) for strength in STRENGTHS]


def rehearse(ink, pages, earlier, labels, families):
    scores = []
    for page in np.unique(pages):
        test = pages == page
        votes = votes_by_page(pages[~test], earlier[~test], labels[~test], len(families))
        variants = np.stack([
            earlier[test], confirmed_choices(votes, earlier[test]),
            *compare_choices(ink[~test], ink[test], earlier[~test], labels[~test], earlier[test], len(families)),
        ])
        hits = variants == labels[test]
        family = families[variants] == families[labels[test]]
        scores.append(.9 * hits.mean(1) + .1 * hits.all(1) + .12 * family.mean(1))
    # Every page has one vote, including pages with many repeated speech balloons.
    gain = np.asarray(scores) - np.asarray(scores)[:, 1:2]
    merit = gain.mean(0) - .01 * gain.std(0) / np.sqrt(len(scores))
    merit[1] += .0001
    return int(merit.argmax())


def load_sample(path, identity, count):
    try:
        with zipfile.ZipFile(path) as archive:
            sizes = {f.filename: f.file_size for f in archive.infolist()}
            if set(sizes) != {k + ".npy" for k in ("identity", "ink", "pages", "earlier", "labels", "method")}:
                return None
            if sum(sizes.values()) > 650_000:
                return None
        with np.load(path, allow_pickle=False) as record:
            if str(record["identity"]) != identity:
                return None
            ink, pages, earlier, labels = (record[k] for k in ("ink", "pages", "earlier", "labels"))
            method = int(record["method"].item())
        n = len(ink)
        if not (2 <= n <= 256 and ink.shape == (n, 576) and np.isfinite(ink).all()
                and 2 <= len(np.unique(pages)) <= 8 and 0 <= method < 2 + len(STRENGTHS)):
            return None
        for values, limit in ((pages, 8), (earlier, count), (labels, count)):
            if values.shape != (n,) or values.dtype.kind not in "iu" or np.any((values < 0) | (values >= limit)):
                return None
        return ink, pages, earlier, labels, method
    except (OSError, ValueError, KeyError, TypeError, EOFError, zipfile.BadZipFile):
        return None


def save_sample(path, identity, ink, pages, earlier, labels, method):
    temporary = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            np.savez_compressed(handle, identity=identity, ink=ink, pages=pages, earlier=earlier, labels=labels, method=method)
        os.replace(temporary, path)
    except OSError:
        pass
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def measure_previous(matcher, source, catalog, families, encoder):
    observations = matcher.observations({"pages": source}, False)
    rows = matcher.styles_from_observations(observations, None)
    selected = [
        (index, page, catalog[style["id"], style["weight"]], target)
        for index, (page, block, style) in enumerate(rows)
        if (target := catalog.get((block["fontFamily"], block["fontWeight"]))) is not None
    ]
    if len({page for _, page, _, _ in selected}) < 2:
        return None
    indices, page_ids, earlier, labels = zip(*selected, strict=True)
    pages = np.unique(page_ids, return_inverse=True)[1]
    earlier, labels = np.asarray(earlier), np.asarray(labels)
    ink = encoder().measure([observations[2][i] for i in indices])
    return ink, pages, earlier, labels, rehearse(ink, pages, earlier, labels, families)


def apply_rehearsed(matcher, directory, graph, rows, command):
    source = reference_inputs(matcher, command["reference"], command["workId"], command["chapterId"], command["targets"], VERSION)
    if source is None or not rows:
        return rows, False
    pages, name, identity = source
    choices = matcher.policy["choices"]
    catalog = {(c["id"], c["weight"]): i for i, c in enumerate(choices)}
    families = np.array([c["id"] for c in choices])
    session = None

    def encoder():
        nonlocal session
        if session is None:
            session = PrintEncoder(graph)
        return session

    path = directory / "rehearsed-types" / (name + ".npz")
    sample = load_sample(path, identity, len(catalog))
    if sample is None:
        sample = measure_previous(matcher, pages, catalog, families, encoder)
        if sample is None:
            return rows, False
        save_sample(path, identity, *sample)
    ink, prior_pages, earlier, labels, method = sample
    if method == 0:
        return rows, False
    current = np.array([catalog[v["id"], v["weight"]] for _, _, v in rows])
    if method == 1:
        votes = votes_by_page(prior_pages, earlier, labels, len(catalog))
        chosen = confirmed_choices(votes, current)
    else:
        palette = registered_palette(graph.with_name(GALLERY_NAME), matcher.print_style.model_hash,
                                     ink, prior_pages, earlier, labels, len(catalog))
        chosen = palette[current]
    if np.array_equal(current, chosen):
        return rows, False
    return [(p, b, choices[i]) for (p, b, _), i in zip(rows, chosen, strict=True)], True
