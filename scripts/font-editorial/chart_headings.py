"""Read a heading only when its table layout and two independent samples of printed type agree."""

import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
from statistics import median

import cv2
import numpy as np

from explanation_context import pixel_box
from imprint import normalize_cell
from series_style import file_digest


DIGEST = "49cdd305a22a16ff76753de8161d2b617a712864e6da7a63483047794416039f"
NUMBER = re.compile(r"[+-]?\d[\d.,]*(?:[%人件名円個歳台]|[千百万億]円?)?(?:\([\d.,]+%\))?")
JAPANESE = re.compile(r"[ぁ-ヿ㐀-鿿]")


@dataclass(frozen=True)
class Entry:
    key: str
    word: str
    left: int
    top: int
    right: int
    bottom: int

    @property
    def middle(self):
        return (self.top + self.bottom) / 2

    @property
    def height(self):
        return self.bottom - self.top


def aligned_rows(entries, ranked):
    entries = sorted(entries, key=lambda box: (box.middle, box.left, box.key))
    assigned = set()
    for start in entries:
        if start in assigned or (ranked and start.word != "1"):
            continue
        group = [start]
        gaps = []
        for box in entries:
            gap = box.middle - group[-1].middle
            if not .81 * start.height < gap < 3.3 * start.height:
                continue
            if abs(box.left - start.left) > .68 * start.height or not .62 <= box.height / start.height <= 1.45:
                continue
            if ranked and box.word != str(len(group) + 1):
                continue
            if gaps and abs(gap - median(gaps)) > .34 * median(gaps):
                continue
            group.append(box)
            gaps.append(gap)
        if len(group) >= 4:
            assigned.update(group)
            yield group


def table_cells(ranks, entries, unit):
    left = median(box.left for box in ranks)
    rows = []
    for rank in ranks:
        peers = [box for box in entries if box not in ranks and box.left >= rank.right - .2 * unit
                 and box.right - left <= 23 * unit and abs(box.middle - rank.middle) <= .42 * unit
                 and .54 <= box.height / unit <= 1.8]
        values = [box for box in peers if NUMBER.fullmatch(box.word)]
        names = [box for box in peers if box not in values and JAPANESE.search(box.word)]
        pairs = [(name, value) for name in names for value in values if name.right <= value.left + .1 * unit
                 and name.left - rank.right < 7 * unit and value.left - rank.left >= 2.3 * unit]
        if pairs:
            rows.append((rank, *min(pairs, key=lambda pair: (pair[0].left, pair[1].left))))
    if len(rows) < 4:
        return []
    # Column contents may be left-, center- or right-aligned.
    for column in zip(*rows, strict=True):
        coords = np.array([(box.left, (box.left + box.right) / 2, box.right) for box in column])
        if np.ptp(coords, axis=0).min() > 1.2 * unit:
            return []
    return [box for row in rows for box in row]


def nearest_heading(members, entries, unit):
    if not members:
        return None
    left, right = min(b.left for b in members), max(b.right for b in members)
    top = min(b.top for b in members)
    candidates = [b for b in entries if b not in members and left - 1.9 * unit <= b.left <= left + 1.8 * unit
                  and b.right <= right + 6 * unit and .78 * unit <= b.height <= 2.15 * unit
                  and -.12 * unit <= top - b.bottom <= 2.1 * unit and len(b.word) >= 3]
    return max(candidates, key=lambda box: (box.height, -abs(left - box.left)), default=None)


def headings(entries):
    ranks = [box for box in entries if re.fullmatch(r"[1-9]|1[0-9]", box.word)]
    bullets = [box for box in entries if len(box.word) >= 3 and box.word[0] in "・●•▪○■◆▶"]
    found = set()
    for ranked, anchors in ((True, ranks), (False, bullets)):
        for group in aligned_rows(anchors, ranked):
            unit = median(box.height for box in group)
            members = table_cells(group, entries, unit) if ranked else group
            candidate = nearest_heading(members, entries, unit)
            if candidate is not None:
                found.add(candidate)
    return found


def heading_ink(gray):
    if min(gray.shape) < 5:
        return None
    if np.median(np.r_[gray[0], gray[-1], gray[:, 0], gray[:, -1]]) < 120:
        gray = 255 - gray
    low, high = np.percentile(gray, [2, 88])
    if high - low < 28:
        return None
    ink = np.clip((high - gray.astype(np.float32)) * 255 / max(45, high - low), 0, 255).astype(np.uint8)
    h, w = ink.shape
    count, labels, stats, _ = cv2.connectedComponentsWithStats((ink > 68).astype(np.uint8))
    keep = np.ones(count, np.uint8)
    keep[0] = 0
    for i, (x, y, width, height, area) in enumerate(stats[1:], 1):
        edge = x == 0 or y == 0 or x + width == w or y + height == h
        rule = (width > .85 * w and height < .18 * h) or (height > .87 * h and width < .09 * w and w > 2 * h)
        if area < 2 or (edge and rule):
            keep[i] = 0
    mask = keep[labels]
    yy, xx = np.nonzero(mask)
    if len(xx) < 12:
        return None
    ink *= cv2.dilate(mask, np.ones((3, 3), np.uint8))
    return ink[yy.min():yy.max() + 1, xx.min():xx.max() + 1]


def printed_letters(crop, word):
    ink = heading_ink(crop)
    if ink is None:
        return {}
    h, w = ink.shape
    if w < 2 * len(word) or h < 5 or w / h < len(word) * .23:
        return {}
    widths = np.array([1 if unicodedata.east_asian_width(c) in "WF" else .59 for c in word])
    pitch = w / widths.sum()
    profile = (ink > 68).mean(0)
    cuts = [0]
    for i, center in enumerate(np.cumsum(widths)[:-1] * pitch):
        radius = max(2, int(.33 * min(widths[i:i + 2]) * pitch))
        left = max(cuts[-1] + 2, int(center) - radius)
        right = min(w - 2 * (len(word) - i - 1), int(center) + radius)
        positions = np.arange(left, right + 1)
        if not len(positions):
            return {}
        scores = profile[positions] + profile[positions - 1] + .085 * abs(positions - center) / radius
        cuts.append(int(positions[scores.argmin()]))
    cuts.append(w)
    result = defaultdict(list)
    for char, left, right in zip(word, cuts[:-1], cuts[1:], strict=True):
        if char.isalnum():
            cell = normalize_cell(ink[:, left:right])
            if cell is not None:
                coeff = cv2.dct(cell.reshape(24, 24))[:13, :13].ravel()
                result[char].append(coeff / max(1e-8, float(np.linalg.norm(coeff))))
    return result


@lru_cache(maxsize=1)
def load_headings(directory):
    path = directory / "chart-headings.npz"
    if not path.is_file() or file_digest(path) != DIGEST:
        return None
    samples = [defaultdict(list), defaultdict(list)]
    with np.load(path, allow_pickle=False) as data:
        for c, source, coeff in zip(data["codes"], data["sources"], data["coeff"], strict=True):
            samples[int(source)][chr(c)].append(coeff)
        return (str(data["font"].item()), int(data["weight"].item())), samples


def agrees(letters, sample):
    shared = letters.keys() & sample.keys()
    if len(shared) < 2:
        return False
    scores = [np.median((np.stack(letters[c]) @ np.stack(sample[c]).T).max(axis=1)) for c in shared]
    return round(float(np.median(scores)), 5) >= .925


def chart_votes(page, gray, samples):
    h, w = gray.shape
    entries = []
    for block in page["blocks"]:
        if block.get("sourceDirection") != "horizontal" or not block.get("sourceText"):
            continue
        left, top, right, bottom = pixel_box(block, w, h)
        if right > left and bottom > top:
            word = "".join(unicodedata.normalize("NFKC", block["sourceText"]).split())
            entries.append(Entry(block["id"], word, left, top, right, bottom))
    approved = set()
    for entry in headings(entries):
        letters = printed_letters(gray[entry.top:entry.bottom, entry.left:entry.right], entry.word)
        if all(agrees(letters, sample) for sample in samples):
            approved.add(entry.key)
    return approved
