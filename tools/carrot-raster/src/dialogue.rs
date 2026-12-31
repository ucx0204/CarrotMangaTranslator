//! Fast path for opaque, uniformly printed dialogue. The analysis uses a
//! strided crop. JPEG cells stay anchored to the original page.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
    white_paper::Region,
};
use std::collections::HashMap;
pub(crate) mod fringe;
pub(crate) mod packed;
use packed::PackedRows;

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

#[inline]
fn gray_mismatch(t: u32) -> u32 {
    ((t ^ (t >> 8)) & 0xffff) | (!t & 0xff00_0000)
}

/// In one reduction compare B with G, G with R, and alpha with 255.
#[inline]
pub(crate) fn opaque_gray(line: &[[u8; 4]]) -> bool {
    let mut mismatch = 0u32;
    for p in line {
        let t = u32::from_le_bytes(*p);
        mismatch |= gray_mismatch(t);
    }
    mismatch == 0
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
        crate::pattern::raster_rows(|| self.paper_tone())
    }

    #[inline(always)]
    fn paper_tone(&self) -> Option<[u8; 3]> {
        let word = self.word;
        let (mut paper, mut dark, mut white) = (0u32, 0u32, 0u32);
        // Count a possible white majority first. The channel histograms are
        // only needed for coloured stock. The 16-bit page dimensions bound
        // each counter, including a mask covering the entire page.
        for y in word.rows() {
            let start = 4 * (y * self.stride + word.x);
            let line = self.bitmap[start..start + 4 * word.w].as_chunks::<4>().0;
            // An opaque grey BGRA pixel is ordered exactly like its green
            // channel as a little-endian u32. Count and validate in one
            // pass. Discard all three counts on any chroma or alpha mismatch.
            let (mut light, mut ink, mut pure) = (0u32, 0u32, 0u32);
            let mut mismatch = 0;
            for &pixel in line {
                let t = u32::from_le_bytes(pixel);
                mismatch |= gray_mismatch(t);
                light += u32::from(t >= 0xfff0_f0f0);
                ink += u32::from(t < 0xff96_9696);
                pure += u32::from(t == u32::MAX);
            }
            if mismatch == 0 {
                paper += light;
                dark += ink;
                white += pure;
                continue;
            }
            let mut invalid = false;
            for &[b, g, r, a] in line {
                let low = b.min(g).min(r);
                let high = b.max(g).max(r);
                invalid |= (a != 255) | (high - low > self.chroma);
                dark += u32::from(high < 150);
                paper += u32::from(low >= 240);
                white += u32::from(low == 255);
            }
            if invalid {
                return None;
            }
        }
        let area = (word.w * word.h) as f64;
        if f64::from(paper) < 0.4 * area || f64::from(dark) < (0.025 * area).max(24.0) {
            return None;
        }
        if white > paper / 2 {
            return Some([255; 3]);
        }
        let mut histogram = [[0u32; 16]; 3];
        for y in word.rows() {
            let start = 4 * (y * self.stride + word.x);
            for p in self.bitmap[start..start + 4 * word.w].as_chunks::<4>().0 {
                if p[0].min(p[1]).min(p[2]) >= 240 {
                    for (bins, &value) in histogram.iter_mut().zip(p) {
                        bins[(value - 240) as usize] += 1;
                    }
                }
            }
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

    fn overlap(&self, part: Component, runs: &[Run]) -> usize {
        let w = self.bounds.w;
        let word = self.word;
        let Some(crossing) = word.intersection(part.rect()) else {
            return 0;
        };
        if crossing == part.rect() {
            return part.area;
        }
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

    fn selection(&self, green: u8, seeds: &mut [u8]) -> Option<PrintedInk> {
        let w = self.bounds.w;
        for (y, row) in seeds.chunks_exact_mut(w).enumerate() {
            let offset = 4 * y * self.stride;
            // Deinterleave fixed groups of green samples without copying the crop.
            let (runs, suffix) = row.as_chunks_mut::<16>();
            let pixels = self.bitmap[offset..offset + 4 * w].as_chunks::<4>().0;
            let (groups, tail) = pixels.as_chunks::<16>();
            for (run, p) in runs.iter_mut().zip(groups) {
                *run = p.map(|v| u8::from(v[1] < green - 48));
            }
            for (hit, p) in suffix.iter_mut().zip(tail) {
                *hit = u8::from(p[1] < green - 48);
            }
        }
        let mut ink = PrintedInk::new(self.bounds);
        let mut selected = 0;
        let mut letters = 0;
        let mut marks = Vec::new();
        let mut protruding: Option<Component> = None;
        let mut stop = None;
        let mut ambiguous = false;
        scan(seeds, w, Neighbors::Eight, 2, |p, runs| {
            let overlap = self.overlap(p, runs);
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
            ink.paint(runs);
            Some(())
        })?;
        if letters < 3 || selected > 16 * letters || repeated(&marks) {
            return None;
        }
        if let Some(runs) = stop.filter(|_| !ambiguous) {
            ink.paint(&runs);
        }
        Some(ink)
    }
}

// Each packed word covers seven page-aligned JPEG cells with four extra
// pixels on either side. A radius-four disk fits in this overlap so the
// analysis can dilate 56 pixels at a time without a second full mask.
const SPAN: usize = PackedRows::<4>::SPAN;

struct PrintedInk {
    bounds: Rect,
    rows: PackedRows<4>,
    bands: Vec<u64>,
}

impl PrintedInk {
    fn new(bounds: Rect) -> Self {
        let rows = PackedRows::new(bounds.w + bounds.x % 8, bounds.h);
        Self {
            bounds,
            bands: vec![0; rows.cols * (bounds.h + bounds.y % 8).div_ceil(8)],
            rows,
        }
    }

    fn contains(&self, x: usize, y: usize) -> bool {
        let u = x + self.bounds.x % 8;
        self.rows.line(y)[u / SPAN] & (1 << (u % SPAN + 4)) != 0
    }

    fn paint(&mut self, runs: &[Run]) {
        let w = self.bounds.w;
        for run in runs {
            let r = run.range();
            self.mark(r.start / w, r.start % w, r.len());
        }
    }

    fn mark(&mut self, row: usize, left: usize, len: usize) {
        let bank = ((row + self.bounds.y % 8) / 8) * self.rows.cols;
        self.rows
            .mark(row, left + self.bounds.x % 8, len, |col, bits| {
                self.bands[bank + col] |= bits
            });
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
    // Both scan() on success and selected_white() leave the output clear.
    // Rows outside the sample and white cells need no write.
    fn support(
        &self,
        selected: &PrintedInk,
        color: [u8; 3],
        out: &mut [u8],
        owner: Option<Region<'_>>,
    ) -> Flat {
        let Rect { x, y, w, .. } = self.bounds;
        let (mut samples, mut stable, mut marks, mut ring, mut clean) =
            (0usize, 0usize, 0usize, 0usize, 0usize);
        let word = self.word;
        let mut blocked = false;
        for (v, row) in out.chunks_exact_mut(w).enumerate() {
            let offset = 4 * v * self.stride;
            let pixels = self.bitmap[offset..offset + 4 * w].as_chunks::<4>().0;
            let bands = &selected.bands[((v + y % 8) / 8) * selected.rows.cols..];
            let current = selected.rows.line(v);
            let owned = |u: usize| owner.is_none_or(|mask| mask.contains(u + x, v + y));
            let word_row = word.rows().contains(&v);
            for (col, &band) in bands[..selected.rows.cols].iter().enumerate() {
                let expanded = selected.rows.dilated(v, col, 4);
                let ink = current[col];
                let width = (w + x % 8 - col * SPAN).min(SPAN);
                for lane in (0..width).step_by(8) {
                    let base = col * SPAN + lane;
                    let start = base.saturating_sub(x % 8);
                    let end = (base + 8 - x % 8).min(w);
                    let mask = &mut row[start..end];
                    let page = &pixels[start..end];
                    let shift = 4 + lane + (x + start) % 8;
                    let covered = (expanded >> shift) as u8;
                    let occupied = (band >> (4 + lane)) as u8 != 0;
                    if !occupied
                        && covered == 0
                        && (!word_row || end <= word.x || start >= word.x + word.w)
                    {
                        continue;
                    }
                    // A full white row of a JPEG cell contributes only clean
                    // background. Keep its support and in-word sample counts.
                    if color == [255; 3] && page == [[255; 4]; 8] {
                        let painted = covered.count_ones() as usize;
                        let edge = if occupied { 8 - painted } else { painted };
                        ring += edge;
                        clean += edge;
                        if !occupied && word_row {
                            let left = word.x.saturating_sub(start).min(8);
                            let right = (word.x + word.w).saturating_sub(start).min(8);
                            let count = if right - left == 8 {
                                8 - painted
                            } else {
                                let inside = (1usize << right) - (1usize << left);
                                (inside & !usize::from(covered)).count_ones() as usize
                            };
                            samples += count;
                            stable += count;
                        }
                        continue;
                    }
                    let dots = (ink >> shift) as u8;
                    // The complete word already passed the opacity and
                    // chroma tests in color(). Inside a registered row of
                    // an occupied cell every non-white difference counts.
                    if occupied
                        && color == [255; 3]
                        && page.len() == 8
                        && word_row
                        && start >= word.x
                        && end <= word.x + word.w
                        && owner.is_none_or(|m| owns_row(m, start + x, v + y))
                    {
                        let values = page
                            .first_chunk::<8>()
                            .unwrap()
                            .map(|[b, g, r, _]| b.min(g).min(r));
                        let mut outside = 0u8;
                        let mut dirty = 0u8;
                        for (j, v) in values.into_iter().enumerate() {
                            outside |= u8::from(v < 199) << j;
                            dirty |= u8::from(v < 249) << j;
                        }
                        mask.copy_from_slice(&values.map(|v| u8::from(v < 254)));
                        if outside & !dots != 0 {
                            return Flat::Textured;
                        }
                        let dirty = (dirty & !covered).count_ones() as usize;
                        let edge = 8 - covered.count_ones() as usize;
                        ring += edge;
                        clean += edge - dirty;
                        continue;
                    }
                    for (j, (value, p)) in mask.iter_mut().zip(page).enumerate() {
                        let u = start + j;
                        let painted = covered & (1 << j) != 0;
                        let diff = p[0]
                            .abs_diff(color[0])
                            .max(p[1].abs_diff(color[1]))
                            .max(p[2].abs_diff(color[2]));
                        if !painted && !occupied {
                            if word_row && (word.x..word.x + word.w).contains(&u) {
                                samples += 1;
                                stable += usize::from(diff <= 3);
                                marks += usize::from(diff > 12);
                                if diff >= 6 {
                                    *value = u8::from(
                                        owned(u)
                                            && self.fringe(
                                                |x, y| selected.contains(x, y),
                                                u,
                                                v,
                                                color,
                                            ),
                                    );
                                }
                            }
                            continue;
                        }
                        if !painted || !occupied {
                            ring += 1;
                            clean += usize::from(diff <= 6);
                        }
                        if (diff > 56 && dots & (1 << j) == 0)
                            || p[3] != 255
                            || !neutral([p[0], p[1], p[2]], self.chroma)
                        {
                            return Flat::Textured;
                        }
                        *value = u8::from(diff > 1 && owned(u));
                        blocked |= diff > 36 && *value == 0;
                    }
                }
            }
        }
        let eligible = marks as f64 <= samples as f64 * 0.01
            && ring >= 64
            && clean as f64 >= ring as f64 * 0.68
            && if samples >= 128 {
                stable as f64 >= samples as f64 * 0.96
            } else {
                clean as f64 >= ring as f64 * 0.99
            };
        // A failed stock test may retry a gradient. A genuine flat reading
        // split by the owner must veto the whole repair, including retries.
        if !eligible {
            Flat::Textured
        } else if blocked {
            Flat::Blocked
        } else {
            Flat::Measured(color)
        }
    }
}

fn owns_row(mask: Region<'_>, x: usize, y: usize) -> bool {
    let b = mask.bounds;
    if !b.contains(x, y, 0) || x + 8 > b.x + b.w {
        return false;
    }
    let i = (y - b.y) * b.w + x - b.x;
    let row = &mask.data[i..i + 8];
    row == [1; 8] || row == [255; 8]
}

pub(crate) enum Flat {
    Textured,
    Blocked,
    Measured([u8; 3]),
}

/// A detector has already chosen the isolated strokes. Check the white
/// patch and its JPEG cells using the same rules as the whole reading.
/// Coordinates in the supplied runs are absolute (x, y, length).
pub(crate) fn selected_white(
    bitmap: &[u8],
    stride: usize,
    bounds: Rect,
    word: Rect,
    runs: impl Iterator<Item = (usize, usize, usize)>,
    out: &mut [u8],
) -> Option<bool> {
    let n = bounds.pixels()?;
    if out.len() != n || n > 260_000 || bounds.intersection(word) != Some(word) {
        return None;
    }
    crate::pattern::rows(bitmap, stride, bounds.w, n)?;
    let field = Field {
        bitmap,
        stride,
        bounds,
        word: Rect {
            x: word.x - bounds.x,
            y: word.y - bounds.y,
            ..word
        },
        chroma: 0,
    };
    if field.color() != Some([255; 3]) {
        return Some(false);
    }
    let mut ink = PrintedInk::new(bounds);
    for (x, y, len) in runs {
        if !bounds.contains(x, y, 0) || len > bounds.x + bounds.w - x || len == 0 {
            return None;
        }
        ink.mark(y - bounds.y, x - bounds.x, len);
    }
    out.fill(0);
    Some(matches!(
        field.support(&ink, [255; 3], out, None),
        Flat::Measured(_)
    ))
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
    if color.len() != 3 {
        return None;
    }
    match flat_mask(bitmap, stride, bounds, word, chroma, out, None)? {
        Flat::Measured(bgr) => {
            color.copy_from_slice(&bgr);
            Some(true)
        }
        _ => Some(false),
    }
}

pub(crate) fn flat_mask(
    bitmap: &[u8],
    stride: usize,
    bounds: Rect,
    word: Rect,
    chroma: u8,
    out: &mut [u8],
    owner: Option<Region<'_>>,
) -> Option<Flat> {
    let n = bounds.pixels()?;
    word.pixels()?;
    if n > 260_000
        || n != out.len()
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
        return Some(Flat::Textured);
    };
    let Some(ink) = field.selection(paper[1], out) else {
        out.fill(0);
        return Some(Flat::Textured);
    };
    Some(field.support(&ink, paper, out, owner))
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
    let test = fringe::Fringe::read(stride, bitmap, ink, pixels, frames, out.len())?;
    test.visit(|i, x, y| {
        if out[i] == 0 && test.faint(i, x, y) {
            out[i] = 1;
        }
        Some(())
    })?;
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
    #[test]
    fn packed_disk_and_occupied_cells_match_pixel_planes_across_word_edges() {
        for w in [12, 49, 52, 56, 57, 60, 111, 112, 119, 249] {
            for offset in 0..8 {
                let h = 25;
                let mut ink = PrintedInk::new(Rect {
                    x: offset,
                    y: 7 - offset,
                    w,
                    h,
                });
                let source: Vec<u8> = (0..w * h)
                    .map(|i| u8::from(i / w == 12 || (i * 61 + i / w * 3 + offset) % 97 < 3))
                    .collect();
                let mut expanded = vec![0; w * h];
                assert!(crate::masks::dilate_disk(&source, w, 4, &mut expanded));
                let mut seeds = source.clone();
                scan(&mut seeds, w, Neighbors::Eight, 1, |_, runs| {
                    ink.paint(runs);
                    Some(())
                })
                .unwrap();
                assert!(seeds.iter().all(|&v| v == 0));
                for (i, &hit) in expanded.iter().enumerate() {
                    let (x, y) = (i % w, i / w);
                    let u = x + offset;
                    let k = u / SPAN;
                    let position = 4 + u % SPAN;
                    let area = ink.rows.dilated(y, k, 4);
                    assert_eq!(area >> position & 1, u64::from(hit));
                    assert_eq!(ink.contains(x, y), source[i] != 0);
                    let band = (y + 7 - offset) / 8;
                    let marked = ink.bands[band * ink.rows.cols + k] >> position & 1;
                    let on = (0..h).any(|v| (v + 7 - offset) / 8 == band && source[v * w + x] != 0);
                    assert_eq!(marked, u64::from(on));
                }
            }
        }
    }

    fn scan_sample(page: &[u8], mask: &mut [u8]) -> Option<bool> {
        let mut tint = [0; 3];
        let result = flat_dialogue(page, STRIDE, CROP, WORD, 8, mask, &mut tint);
        if result == Some(true) {
            assert_eq!(tint, [255; 3]);
        }
        result
    }
    #[test]
    fn grey_counts_discard_tinted_or_transparent_rows() {
        for w in [24, 31, 32, 33, 57, 64, 129, 257] {
            let stride = w + 11;
            let word = Rect {
                x: 3,
                y: 2,
                w,
                h: 6,
            };
            let mut page = vec![0; 4 * stride * 9];
            let test = |page: &[u8]| paper_color(page, stride, word, 8);
            // Exactly 24 dark pixels are required up to 960 pixels of ink and paper.
            let ink = 24.max((6 * w).div_ceil(40));
            for y in word.rows() {
                for x in 0..w {
                    let j = 4 * (stride * y + 3 + x);
                    let shade = if (y - 2) * w + x < ink { 149 } else { 248 };
                    page[j..j + 4].copy_from_slice(&[shade, shade, shade, 255]);
                }
            }
            assert_eq!(test(&page), Some([248; 3]));
            let last = 4 * (stride * (2 + (ink - 1) / w) + 3 + (ink - 1) % w);
            page[last] = 150;
            assert_eq!(test(&page), None);
            page[last] = 149;
            for y in 3..8 {
                for x in 0..w {
                    let j = 4 * (stride * y + 3 + x);
                    if page[j] == 248 {
                        page[j + 1] = 250;
                        page[j + 2] = 247;
                    }
                }
            }
            assert_eq!(test(&page), Some([248, 250, 247]));
            let end = 4 * (stride * 7 + 2 + w);
            page[end + 3] = 254;
            assert_eq!(test(&page), None);
            page[end + 3] = 255;
            page[end] = 235;
            assert_eq!(test(&page), None);
        }
    }

    #[test]
    fn strided_crop_keeps_frame_and_supported_residual() {
        let mut page = vec![255; 4 * (STRIDE * 55 + 74)];
        let mut mask = vec![0x77; 74 * 56];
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
        // Both adjacent-channel comparisons and alpha count at the tail
        // of a strided, non-aligned word, even outside occupied cells.
        let last = 4 * (47 * STRIDE + 60);
        for channel in 0..3 {
            page[last + channel] = 247;
            assert_eq!(scan_sample(&page, &mut mask), Some(true));
            page[last + channel] = 246;
            assert_eq!(scan_sample(&page, &mut mask), Some(false));
            page[last + channel] = 255;
        }
        page[last + 3] = 254;
        assert_eq!(scan_sample(&page, &mut mask), Some(false));
        page[last + 3] = 255;
        for y in 0..56 {
            page[4 * (y * STRIDE + 16) + 1] = 0;
        }
        assert_eq!(scan_sample(&page, &mut mask), Some(false));
        assert_eq!(scan_sample(&page[4..], &mut mask), None);
    }
    #[test]
    fn white_word_matches_scalar_support_at_every_contrast_boundary() {
        let mut page = vec![255; 4 * (STRIDE * 55 + 74)];
        for left in [16, 32, 49] {
            for y in 18..34 {
                for x in left..left + 4 {
                    let i = 4 * (y * STRIDE + x);
                    page[i..i + 3].fill(18);
                }
            }
        }
        let one = vec![1; CROP.pixels().unwrap()];
        let other = vec![2; one.len()];
        let measure = |source: &[u8], owner: &[u8]| {
            let mut output = vec![0; owner.len()];
            let region = Region {
                bounds: CROP,
                data: owner,
            };
            let result =
                flat_mask(source, STRIDE, CROP, WORD, 8, &mut output, Some(region)).unwrap();
            assert!(matches!(result, Flat::Measured([255, 255, 255])));
            output
        };
        for shade in [0u8, 198, 199, 218, 219, 248, 249, 253, 254, 255] {
            let i = 4 * (19 * STRIDE + 34);
            page[i..i + 3].copy_from_slice(&[shade, shade.saturating_add(2), shade]);
            let result = measure(&page, &one);
            assert_eq!(result, measure(&page, &other));
            assert_eq!(result[19 * 74 + 34], u8::from(shade < 254));
        }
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
