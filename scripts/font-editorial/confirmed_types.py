"""Carry a font correction forward when separate pages of an earlier episode agree."""

import hashlib
import json
import os
from pathlib import Path
import tempfile

import numpy as np

from reletter_style import distinct_columns
from series_style import file_digest


VERSION = "editorial-confirmed-types-v1"


def page_votes(rows, catalog):
    pages, sources, targets = [], [], []
    for page, block, predicted in rows:
        target = catalog.get((block["fontFamily"], block["fontWeight"]))
        if target is None:
            continue
        pages.append(page)
        sources.append(catalog[predicted["id"], predicted["weight"]])
        targets.append(target)
    return votes_by_page(np.asarray(pages), np.asarray(sources, dtype=int), np.asarray(targets, dtype=int), len(catalog))


def votes_by_page(pages, sources, targets, count):
    votes = np.zeros((count, count))
    for page in np.unique(pages):
        selected = pages == page
        tally = np.zeros_like(votes)
        np.add.at(tally, (sources[selected], targets[selected]), 1)
        votes += tally / np.maximum(1, tally.sum(1, keepdims=True))
    return votes


def confirmed_choices(votes, native):
    groups, inverse, frequency = np.unique(native, return_inverse=True, return_counts=True)
    evidence = votes[groups]
    pages = evidence.sum(1)
    preferred = evidence.argmax(1)
    confidence = evidence[np.arange(len(groups)), preferred] / np.maximum(1, pages)
    accepted = (pages >= 2 - 1e-8) & (confidence >= .88) & (preferred != groups)
    if not accepted.any():
        return native
    # A collision may retain a group's own choice. An unsupported third font cannot win.
    merit = np.full((len(groups), votes.shape[1]), -1e9)
    merit[np.arange(len(groups)), groups] = .0001
    merit[accepted, preferred[accepted]] = np.sqrt(frequency[accepted]) * confidence[accepted]
    return distinct_columns(merit)[inverse]


def confirmed_weight_steps(votes, choices):
    """Carry a series' weight offset only when two consecutive weights corroborate it."""
    families = {}
    for index, face in enumerate(choices):
        families.setdefault(face["id"], []).append(index)
    mapping = np.arange(len(choices))
    for family in families.values():
        if len(family) < 3:
            continue
        weights = sorted(family, key=lambda i: choices[i]["weight"])
        for order in (weights, weights[::-1]):
            for a, b, c in zip(order, order[1:], order[2:]):
                totals = votes[[a, b]].sum(axis=1)
                shifted = np.array([votes[a, b], votes[b, c]])
                stayed = np.array([votes[a, a], votes[b, b]])
                # A page casts one vote per source weight, regardless of its balloon count.
                if (
                    np.all(totals >= 2)
                    and totals.sum() >= 6
                    and np.all(shifted > .5 * totals)
                    and np.all(totals - shifted - stayed <= .12 * totals)
                    and shifted.sum() >= .78 * totals.sum()
                ):
                    mapping[a], mapping[b] = b, c
        resulting = [choices[mapping[i]]["weight"] for i in weights]
        if resulting != sorted(resulting):
            mapping[weights] = weights
    return mapping


def apply_confirmed(rows, votes, choices):
    if votes is None or not rows:
        return rows, False
    catalog = {(s["id"], s["weight"]): i for i, s in enumerate(choices)}
    native = np.array([catalog[s["id"], s["weight"]] for _, _, s in rows])
    result = confirmed_choices(votes, native)
    weight_steps = confirmed_weight_steps(votes, choices)
    result = np.where(result == native, weight_steps[native], result)
    if np.array_equal(native, result):
        return rows, False
    return [(p, b, choices[i]) for (p, b, _), i in zip(rows, result, strict=True)], True


def independent_pages(reference, targets):
    previous = reference["pages"]
    if len(previous) > 8 or any(len(p["blocks"]) > 32 for p in previous):
        raise ValueError("Earlier typography sample exceeds its page or block limit.")
    target_ids = {p["id"] for p in targets}
    pages = []
    sizes = set()
    for p in previous:
        if p["id"] in target_ids:
            continue
        path = Path(p["imagePath"])
        sizes.add(path.stat().st_size)
        pages.append((p, file_digest(path)))
    target_hashes = {
        file_digest(path) for t in targets
        if (path := Path(t["imagePath"])).stat().st_size in sizes
    }
    seen = set(target_hashes)
    distinct = []
    for page, digest in pages:
        if digest not in seen:
            seen.add(digest)
            distinct.append((page, digest))
    return distinct


def cache_key(value):
    data = json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def read_votes(path, identity, size):
    try:
        record = json.loads(path.read_text("utf-8"))
        if record["input"] != identity or cache_key(record["votes"]) != record["sha256"]:
            return None
        votes = np.asarray(record["votes"], dtype=float)
        if votes.shape == (size, size) and np.isfinite(votes).all() and np.all((0 <= votes) & (votes <= 8)):
            return votes
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def write_cache_json(path, record):
    temporary = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as out:
            temporary = Path(out.name)
            json.dump(record, out)
        os.replace(temporary, path)
    except OSError:
        pass
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass


def save_votes(path, identity, votes):
    data = votes.tolist()
    write_cache_json(path, dict(input=identity, votes=data, sha256=cache_key(data)))


def reference_inputs(matcher, reference, work, target, targets, version):
    if not work or not target or reference["workId"] != work or reference["chapterId"] == target:
        return None
    pages = independent_pages(reference, targets)
    if len(pages) < 2:
        return None
    source = reference["chapterId"]
    namespace = [version, work, source, matcher.print_style.model_hash,
                 os.environ.get("MGT_EDITORIAL_FONT_VISION_DEVICE", "cpu")]
    identity = cache_key([namespace, [(p["id"], digest, p["blocks"]) for p, digest in pages]])
    return [p for p, _ in pages], cache_key(namespace), identity


def reference_votes(matcher, directory, reference, work, target, targets):
    source = reference_inputs(matcher, reference, work, target, targets, VERSION)
    if source is None:
        return None
    pages, name, identity = source
    path = directory / "confirmed-types" / (name + ".json")
    choices = matcher.policy["choices"]
    votes = read_votes(path, identity, len(choices))
    if votes is not None:
        return votes
    rows = matcher.styles_for({"pages": pages}, require_translation=False, scope=None)
    catalog = {(s["id"], s["weight"]): i for i, s in enumerate(choices)}
    votes = page_votes(rows, catalog)
    save_votes(path, identity, votes)
    return votes
