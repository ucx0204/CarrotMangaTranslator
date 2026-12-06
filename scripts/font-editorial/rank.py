"""Two visual encoders, example retrieval and chapter-local agreement for ambiguous faces."""

import numpy as np


def softmax(x):
    x = np.exp(x - x.max(1, keepdims=True))
    return x / x.sum(1, keepdims=True)


def predict(logits, features, gallery, values, config):
    scores = softmax(logits / max(0.1, config["temperature"]))
    if config["retrieval"] > 0:
        sim = features @ gallery.T
        k = min(12, len(gallery))
        idx = np.argpartition(sim, -k, axis=1)[:, -k:]
        weight = softmax(np.take_along_axis(sim, idx, axis=1) * 18)
        votes = np.zeros_like(scores)
        np.add.at(votes, (np.arange(len(features))[:, None], values[idx]), weight)
        scores = scores * (1 - config["retrieval"]) + votes * config["retrieval"]
    if len(features) > 1 and config["chapter"] > 0:
        # Compare different original blocks only. Similar peers vote softly; expressive outliers keep their local evidence.
        sim = features @ features.T
        np.fill_diagonal(sim, -10)
        k = min(7, len(features) - 1)
        idx = np.argpartition(sim, -k, axis=1)[:, -k:]
        near = np.take_along_axis(sim, idx, axis=1)
        weight = softmax(near * 20)
        blend = np.clip((near.max(1) - 0.64) * 3, 0, 1)[:, None] * config["chapter"]
        consensus = (scores[idx] * weight[:, :, None]).sum(1)
        scores = (1 - blend) * scores + blend * consensus
    return scores
