//! Fast path for opaque, uniformly printed dialogue. The analysis uses a
//! strided crop. JPEG cells stay anchored to the original page.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
};
use std::collections::HashMap;

struct Field<'a> {
    bitmap: &'a [u8],
    stride: usize,
    bounds: Rect,
    word: Rect,
    chroma: u8,
}

fn neutral([b, g, r]: [u8; 3], chroma: u8) -> bool {
    b.max(g).max(r) - b.min(g).min(r) <= chroma
}

/// The same sampled stock test is used before inspecting a projecting
/// balloon rim. The reading rectangle is relative to the supplied image.
pub(crate) fn paper_color(bitmap: &[u8], stride: usize, word: Rect, chroma: u8) -> Option<[u8; 3]> {
    let frame = crate::pattern::Frame::page(bitmap, stride)?;
    if !word.inside(frame.w, frame.h) {
        return None;
    }
    Field {
        bitmap,
        stride,
        bounds: word,
        word,
        chroma,
    }
    .color()
}

pub(crate) fn detached(p: Component, bounds: Rect, word: Rect) -> bool {
    let span = p.width().max(p.height());
    p.left >= 4
        && p.top >= 4
        && p.right + 4 <= bounds.w
        && p.bottom + 4 <= bounds.h
        && span as f64 <= 1.25 * word.w.min(word.h) as f64
        && span as f64 <= 0.84 * word.w.max(word.h) as f64
        && span <= 14.max(16 * p.width().min(p.height()))
}

impl Field<'_> {
    fn color(&self) -> Option<[u8; 3]> {
        let word = self.word;
        let mut histogram = [[0usize; 16]; 3];
        let mut paper = 0;
        let mut dark = 0;
        let mut white = 0;
        for y in word.rows() {
            let start = 4 * (y * self.stride + word.x);
            for p in self.bitmap[start..start + 4 * word.w].as_chunks::<4>().0 {
                if *p == [255; 4] {
                    white += 1;
                    continue;
                }
                let rgb = [p[0], p[1], p[2]];
                if p[3] != 255 || !neutral(rgb, self.chroma) {
                    return None;
                }
                dark += usize::from(p[0].max(p[1]).max(p[2]) < 150);
                if p[0].min(p[1]).min(p[2]) >= 240 {
                    paper += 1;
                    for (row, value) in histogram.iter_mut().zip(rgb) {
                        row[(value - 240) as usize] += 1;
                    }
                }
            }
        }
        paper += white;
        let area = (word.w * word.h) as f64;
        if (paper as f64) < 0.4 * area || (dark as f64) < (0.025 * area).max(24.0) {
            return None;
        }
        if white > paper / 2 {
            return Some([255; 3]);
        }
        for bins in &mut histogram {
            bins[15] += white;
        }
        let mut color = [0; 3];
        for (bins, level) in histogram.iter().zip(&mut color) {
            let mut count = 0;
            let n = bins.iter().position(|c| {
                count += c;
                count > paper / 2
            })?;
            if n < 6 {
                return None;
            }
            *level = 240 + n as u8;
        }
        Some(color)
    }

    fn overlap(&self, runs: &[Run]) -> usize {
        let w = self.bounds.w;
        let word = self.word;
        runs.iter()
            .map(|run| {
                let r = run.range();
                if !word.rows().contains(&(r.start / w)) {
                    return 0;
                }
                let x = r.start % w;
                (x + r.len())
                    .min(word.x + word.w)
                    .saturating_sub(x.max(word.x))
            })
            .sum()
    }

    // With vertical lettering the terminal dot can be wholly outside the
    // OCR rectangle. Include it only if one detached mark matches.
    fn terminal(&self, a: Component, p: Component) -> bool {
        p.right <= self.word.x
            && p.left.abs_diff(a.left) <= 1
            && p.top >= a.bottom
            && (p.top - a.bottom) as f64 <= 1.6 * a.height() as f64
            && p.bottom < self.word.y + self.word.h
            && p.width().min(p.height()) >= 3
            && p.width().max(p.height()) as f64 <= 0.32 * a.height() as f64
            && 2 * p.area >= p.width() * p.height()
            && detached(p, self.bounds, self.word)
    }

    fn selection(&self, green: u8, support: &mut [u8]) -> Option<PrintedInk> {
        let w = self.bounds.w;
        let mut seeds = vec![0; w * self.bounds.h];
        for (y, row) in seeds.chunks_exact_mut(w).enumerate() {
            let offset = 4 * y * self.stride;
            for (hit, p) in row.iter_mut().zip(self.bitmap[offset..].as_chunks::<4>().0) {
                *hit = u8::from(p[1] < green - 48);
            }
        }
        support.fill(0);
        let mut ink = PrintedInk::new(self.bounds, seeds.len());
        let mut selected = 0;
        let mut letters = 0;
        let mut marks = Vec::new();
        let mut protruding: Option<Component> = None;
        let mut stop = None;
        let mut ambiguous = false;
        scan(&mut seeds, w, Neighbors::Eight, 2, |p, runs| {
            let overlap = self.overlap(runs);
            if overlap == 0 {
                // Components are visited in scanline order. A matching stop
                // must begin below the bottom of the protruding character.
                if protruding.is_some_and(|a| self.terminal(a, p)) {
                    ambiguous = stop.is_some();
                    if !ambiguous {
                        stop = Some(runs.to_vec());
                    }
                }
                return Some(());
            }
            if (overlap as f64) < 0.6 * p.area as f64 || !detached(p, self.bounds, self.word) {
                return None;
            }
            selected += 1;
            let small = p.width().min(p.height());
            let large = p.width().max(p.height());
            letters += usize::from(small >= 3 && large >= 7 && p.area >= 18);
            if compact(p) {
                marks.push(p);
            }
            if self.word.h > self.word.w
                && p.left + 2 < self.word.x
                && small >= 12
                && protruding.is_none_or(|previous| p.area > previous.area)
            {
                // The portable list is stably sorted by descending area.
                // A larger anchor supersedes the earlier one. Its own
                // terminal stop cannot already have appeared above it.
                protruding = Some(p);
                stop = None;
                ambiguous = false;
            }
            ink.paint(runs, support);
            Some(())
        })?;
        if letters < 3 || selected > 16 * letters || repeated(&marks) {
            return None;
        }
        if let Some(runs) = stop.filter(|_| !ambiguous) {
            ink.paint(&runs, support);
        }
        Some(ink)
    }
}

// Expand while the connected components are still in horizontal runs.
// A radius-four circle has only four distinct horizontal reaches. Mark the
// JPEG cells from the same runs so neither path has to rescan empty paper.
struct PrintedInk {
    bounds: Rect,
    ink: Vec<u8>,
    cells: Vec<bool>,
    cols: usize,
}

impl PrintedInk {
    fn new(bounds: Rect, n: usize) -> Self {
        let cols = (bounds.w + bounds.x % 8).div_ceil(8);
        Self {
            bounds,
            ink: vec![0; n],
            cols,
            cells: vec![false; cols * (bounds.h + bounds.y % 8).div_ceil(8)],
        }
    }

    fn paint(&mut self, runs: &[Run], support: &mut [u8]) {
        let Rect { x, y, w, h } = self.bounds;
        for run in runs {
            let r = run.range();
            let row = r.start / w;
            let left = r.start % w;
            let right = left + r.len();
            self.ink[r].fill(1);
            let bank = ((row + y % 8) / 8) * self.cols;
            self.cells[bank + (left + x % 8) / 8..=bank + (right - 1 + x % 8) / 8].fill(true);
            for dst in row.saturating_sub(4)..h.min(row + 5) {
                let radius = [4, 3, 3, 2, 0][dst.abs_diff(row)];
                support[dst * w + left.saturating_sub(radius)..dst * w + (right + radius).min(w)]
                    .fill(1);
            }
        }
    }
}

// Horizontal and vertical dotted rules veto a flat fill. A row of
// round stops still counts as punctuation unless it also repeats down.
pub(crate) fn repeated(marks: &[Component]) -> bool {
    if marks.len() < 4 {
        return false;
    }
    let aligned = alignment(marks);
    marks.iter().copied().any(aligned)
}

pub(crate) fn compact(p: Component) -> bool {
    p.area <= 32 && p.width().min(p.height()) <= 4 && 4 * p.area >= 3 * p.width() * p.height()
}

pub(crate) fn alignment(marks: &[Component]) -> impl Fn(Component) -> bool + use<> {
    let keys = |p: Component| {
        [
            (true, p.top, p.width(), p.height()),
            (false, p.left, p.width(), p.height()),
        ]
    };
    let mut counts = HashMap::new();
    for &p in marks {
        for key in keys(p) {
            *counts.entry(key).or_insert(0usize) += 1;
        }
    }
    move |p| {
        let [across, down] = keys(p).map(|k| counts.get(&k).is_some_and(|&n| n >= 4));
        (p.width() < p.height() || across) && (p.width() > p.height() || down)
    }
}

impl Field<'_> {
    // Only called outside occupied JPEG cells. The remaining possible
    // contributor is a nearby dark stroke on this reading's ink grid.
    fn fringe(&self, ink: &[u8], x: usize, y: usize, paper: [u8; 3]) -> bool {
        let w = self.bounds.w;
        let p = 4 * (y * self.stride + x);
        let pixels = self.bitmap;
        let level = pixels[p + 1];
        if level < 224
            || paper[1] < 247
            || level > paper[1] - 6
            || x < 8
            || y < 8
            || x + 8 >= w
            || y + 8 >= self.bounds.h
            || !neutral([pixels[p], level, pixels[p + 2]], 4)
            || !neutral(paper, 4)
        {
            return false;
        }
        let mut blank = 0;
        let mut darker = 0;
        for v in y - 2..=y + 2 {
            for u in x - 2..=x + 2 {
                if ink[v * w + u] != 0 {
                    continue;
                }
                let offset = 4 * (v * self.stride + u);
                let g = pixels[offset + 1];
                if g < 224 || pixels[offset + 3] != 255 {
                    return false;
                }
                blank += usize::from(g.abs_diff(paper[1]) <= 3);
                darker += usize::from(g <= paper[1] - 6);
            }
        }
        if blank < 8 || darker > 7 {
            return false;
        }
        for step in [1, self.stride - 1, self.stride, self.stride + 1] {
            if (1..=8).any(|gap| {
                let d = 4 * gap * step;
                pixels[p + 1 - d] == level && pixels[p + 1 + d] == level
            }) {
                return false;
            }
        }
        let dark =
            |u: usize, v: usize| ink[v * w + u] != 0 && pixels[4 * (v * self.stride + u) + 1] < 188;
        if (y - 5..=y + 5).any(|v| (x - 5..=x + 5).any(|u| dark(u, v))) {
            return true;
        }
        // Only the gradient path can visit an occupied JPEG cell.
        // The 8px inset above proves the complete page-aligned cell is local.
        let x0 = x - ((self.bounds.x + x) % 8);
        let y0 = y - ((self.bounds.y + y) % 8);
        (y0..y0 + 8).any(|v| (x0..x0 + 8).any(|u| dark(u, v)))
    }

    fn support(&self, selected: &PrintedInk, color: [u8; 3], out: &mut [u8]) -> bool {
        let ink = &selected.ink;
        let Rect { x, y, w, .. } = self.bounds;
        let (mut samples, mut stable, mut marks, mut ring, mut clean) =
            (0usize, 0usize, 0usize, 0usize, 0usize);
        let word = self.word;
        for (v, row) in out.chunks_exact_mut(w).enumerate() {
            let pixels = &self.bitmap[4 * v * self.stride..];
            let cells = &selected.cells[((v + y % 8) / 8) * selected.cols..];
            let word_row = word.rows().contains(&v);
            for (u, (value, p)) in row.iter_mut().zip(pixels.as_chunks::<4>().0).enumerate() {
                let diff = p[0]
                    .abs_diff(color[0])
                    .max(p[1].abs_diff(color[1]))
                    .max(p[2].abs_diff(color[2]));
                let occupied = cells[(u + x % 8) / 8];
                if *value == 0 && !occupied {
                    if word_row && (word.x..word.x + word.w).contains(&u) {
                        samples += 1;
                        stable += usize::from(diff <= 3);
                        marks += usize::from(diff > 12);
                        if diff >= 6 {
                            *value = u8::from(self.fringe(ink, u, v, color));
                        }
                    }
                    continue;
                }
                if *value == 0 || !occupied {
                    ring += 1;
                    clean += usize::from(diff <= 6);
                }
                if (ink[v * w + u] == 0 && diff > 56)
                    || p[3] != 255
                    || !neutral([p[0], p[1], p[2]], self.chroma)
                {
                    return false;
                }
                *value = u8::from(diff > 1);
            }
        }
        marks as f64 <= samples as f64 * 0.01
            && ring >= 64
            && clean as f64 >= ring as f64 * 0.68
            && if samples >= 128 {
                stable as f64 >= samples as f64 * 0.96
            } else {
                clean as f64 >= ring as f64 * 0.99
            }
    }
}

/// BGRA cropped at the top left of bounds, with a page stride in pixels.
/// The word uses page coordinates. None means a malformed request, false
/// means the surface is ineligible. The caller discards out in either case.
pub fn flat_dialogue(
    bitmap: &[u8],
    stride: usize,
    bounds: Rect,
    word: Rect,
    chroma: u8,
    out: &mut [u8],
    color: &mut [u8],
) -> Option<bool> {
    let n = bounds.pixels()?;
    word.pixels()?;
    if n > 260_000
        || n != out.len()
        || color.len() != 3
        || !matches!(chroma, 8 | 18)
        || bounds.x + bounds.w > stride
        || word.x < bounds.x
        || word.y < bounds.y
        || word.w.min(word.h) < 12
        || (bounds.h - 1)
            .checked_mul(stride)?
            .checked_add(bounds.w)?
            .checked_mul(4)?
            != bitmap.len()
    {
        return None;
    }
    let word = Rect {
        x: word.x - bounds.x,
        y: word.y - bounds.y,
        ..word
    };
    if !word.inside(bounds.w, bounds.h) {
        return None;
    }
    let field = Field {
        bitmap,
        stride,
        bounds,
        word,
        chroma,
    };
    let Some(paper) = field.color() else {
        return Some(false);
    };
    let Some(ink) = field.selection(paper[1], out) else {
        out.fill(0);
        return Some(false);
    };
    if !field.support(&ink, paper, out) {
        return Some(false);
    }
    color.copy_from_slice(&paper);
    Some(true)
}

/// A completion callback can supply an extra support test. The host
/// retains that case; this path handles unrestricted ringing only.
pub fn ringing(
    stride: usize,
    bitmap: &[u8],
    ink: &[u8],
    pixels: &[u8],
    frames: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let bounds = Rect::read(frames)?;
    let word = Rect::read(frames.get(4..)?)?;
    let n = bounds.pixels()?;
    if n > 260_000
        || frames.len() != 8
        || !word.inside(bounds.w, bounds.h)
        || bounds.x + bounds.w > stride
        || out.len() != n
        || ink.len() != n
        || (pixels.len() != 3 && pixels.len() != 3 * n)
    {
        return None;
    }
    crate::pattern::rows(bitmap, stride, bounds.w, n)?;
    let field = Field {
        bitmap,
        stride,
        bounds,
        word,
        chroma: 4,
    };
    for y in word.rows() {
        for x in word.x..word.x + word.w {
            let i = y * bounds.w + x;
            if out[i] != 0 {
                continue;
            }
            let offset = if pixels.len() == 3 { 0 } else { 3 * i };
            if field.fringe(
                ink,
                x,
                y,
                [pixels[offset], pixels[offset + 1], pixels[offset + 2]],
            ) {
                out[i] = 1;
            }
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    const CROP: Rect = Rect {
        x: 13,
        y: 5,
        w: 74,
        h: 56,
    };
    const WORD: Rect = Rect {
        x: 24,
        y: 13,
        w: 50,
        h: 40,
    };
    const STRIDE: usize = 112;
    fn scan_sample(page: &[u8], mask: &mut [u8]) -> Option<bool> {
        let mut tint = [0; 3];
        let result = flat_dialogue(page, STRIDE, CROP, WORD, 8, mask, &mut tint);
        if result == Some(true) {
            assert_eq!(tint, [255; 3]);
        }
        result
    }
    #[test]
    fn strided_crop_keeps_frame_and_supported_residual() {
        let mut page = vec![255; 4 * (STRIDE * 55 + 74)];
        let mut mask = vec![0; 74 * 56];
        assert_eq!(scan_sample(&page, &mut mask), Some(false));
        for x in [16, 32, 49] {
            for y in 18..34 {
                page[4 * (y * STRIDE + x)..4 * (y * STRIDE + x + 4)]
                    .as_chunks_mut::<4>()
                    .0
                    .iter_mut()
                    .for_each(|p| p[..3].fill(0));
            }
        }
        let p = 4 * (25 * STRIDE + 23);
        page[p..p + 3].fill(243);
        assert_eq!(scan_sample(&page, &mut mask), Some(true));
        assert_eq!(mask.iter().filter(|&&b| b != 0).count(), 193);
        assert_eq!(mask[25 * 74 + 23], 1);
        for y in 0..56 {
            page[4 * (y * STRIDE + 16) + 1] = 0;
        }
        assert_eq!(scan_sample(&page, &mut mask), Some(false));
        assert_eq!(scan_sample(&page[4..], &mut mask), None);
    }
    #[test]
    fn dots_in_one_row_need_another_axis_to_count_as_screen() {
        let mut dots = Vec::new();
        for x in 0..4 {
            for y in 0..4 {
                dots.push(Component {
                    left: x * 10,
                    top: y * 10,
                    right: x * 10 + 2,
                    bottom: y * 10 + 2,
                    area: 4,
                });
            }
        }
        assert!(!repeated(&dots[..4]));
        assert!(repeated(&dots));
    }
}
