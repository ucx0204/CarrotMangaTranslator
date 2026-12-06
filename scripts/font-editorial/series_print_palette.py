"""Register one Hangul substitution per source style before reading the next episode."""

import numpy as np

from confirmed_types import votes_by_page
from reletter_style import distinct_columns
from reviewed_print import print_probabilities, print_weights
from series_style import file_digest


GALLERY_NAME = "series-print-v1.npz"
GALLERY_SHA256 = "3ab5ab1fb86835a163b22e0931c09155d6a2820e53febb6bde1f9b84c5224181"
RELETTER_SHA256 = "aabd0e94ab9e2699b0c1d906895f58cb0906deefc8bcbe92701fbd2a1f04db9c"


def series_palette(ink, pages, earlier, labels, gallery, groups, weight, count):
    probabilities = print_probabilities(print_weights(ink, gallery), labels, count)
    examples = votes_by_page(pages, earlier, labels, count).sum(1)
    frequency = np.bincount(groups, weights=weight, minlength=count)
    frequency /= frequency.sum()
    prior = np.mean([np.bincount(labels[pages == p], minlength=count) / (pages == p).sum()
                     for p in np.unique(pages)], axis=0)
    merit = np.eye(count) * 1e-6
    for style in np.flatnonzero((frequency > 0) | (examples > 0)):
        indices = groups == style
        score = np.average(probabilities[indices], axis=0, weights=weight[indices]) if indices.any() else prior
        influence = np.sqrt(.55 * frequency[style] + .45 * examples[style] / examples.sum())
        merit[style] += influence * score
        merit[style, style] += influence * .04
    return distinct_columns(merit)


def registered_palette(path, model_hash, ink, pages, earlier, labels, count):
    if model_hash != RELETTER_SHA256 or file_digest(path) != GALLERY_SHA256:
        raise ValueError("Earlier print gallery does not match the font model.")
    with np.load(path, allow_pickle=False) as sample:
        return series_palette(ink, pages, earlier, labels, sample["ink"], sample["groups"], sample["weight"], count)
