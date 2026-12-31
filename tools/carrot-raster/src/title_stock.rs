//! Isolate a reviewed display title on its original, strided BGRA crop.
//! Keep the ink, halo and nearby illustration distinct until the final cut.
//! Component passes work on spans so even hollow letters need no per-letter image.
pub mod palette;
mod split;
pub use split::split;

use crate::{
    Component, Neighbors,
    brush_layers::{paint, points},
    components::{Run, plane, scan},
    masks::distances,
    pattern::Frame,
    rgba::{Rgb, spread},
};

/// Three levels of detail are used below. The channel order pools a gradient
/// across many shades, while the 512-bin palette only groups nearby samples.
pub fn display(
    width: usize,
    pixels: &[u8],
    stride: &[u32],
    low: &mut [u8],
    high: &mut [u8],
    order: &mut [u8],
    histogram: &mut [u32],
) -> Option<usize> {
    let &[step] = stride else { return None };
    let n = low.len();
    if n > 4_000_000 || high.len() != n || order.len() != n || histogram.len() != 9 {
        return None;
    }
    let frame = Frame::view(pixels, step as usize, width, n)?;
    let (mut saturated, mut white) = (0, 0);
    let mut bins = [0u32; 9];
    for (i, &[b, g, r, a]) in frame.lines().flatten().enumerate() {
        if a != 255 {
            return Some(0);
        }
        let hi = b.max(g).max(r);
        let lo = b.min(g).min(r);
        let chroma = hi - lo;
        let key = if chroma < 40 {
            0
        } else {
            let top = if b == hi {
                0
            } else if g == hi {
                1
            } else {
                2
            };
            let base = if r == lo {
                2
            } else if g == lo {
                1
            } else {
                0
            };
            3 * top + base
        };
        order[i] = key;
        high[i] = hi;
        low[i] = lo;
        bins[key as usize] += 1;
        saturated += usize::from(chroma > 60);
        white += usize::from(lo > 222);
    }
    if (saturated as f64) < 0.11 * n as f64 {
        return Some(0);
    }
    histogram.copy_from_slice(&bins);
    Some(white + 1)
}

struct Layer<'a> {
    frame: Frame<'a>,
    low: &'a [u8],
    high: &'a [u8],
}
#[derive(Default, Clone, Copy)]
struct Band {
    count: usize,
    hits: usize,
}
impl Band {
    fn record(&mut self, hit: bool) {
        self.count += 1;
        self.hits += usize::from(hit);
    }
    fn share(self) -> f64 {
        if self.count < 80 {
            0.
        } else {
            self.hits as f64 / self.count as f64
        }
    }
}

fn brightest(color: Rgb) -> usize {
    let [a, b, c] = color;
    if a >= b.max(c) {
        0
    } else if b >= c {
        1
    } else {
        2
    }
}

fn spans(parts: &[Component], width: usize, minimum: f64) -> bool {
    let left = parts.iter().map(|c| c.left).min().unwrap_or(0);
    let right = parts.iter().map(|c| c.right).max().unwrap_or(0);
    (right - left) as f64 >= minimum * width as f64
}

fn palette_index(p: &[u8; 4]) -> usize {
    usize::from(p[0] >> 5) * 64 + usize::from(p[1] >> 5) * 8 + usize::from(p[2] >> 5)
}
fn palette_tone(code: usize) -> Rgb {
    [code >> 6, (code >> 3) & 7, code & 7].map(|v| (v * 32 + 16) as u8)
}
impl Layer<'_> {
    fn face(&self, out: &mut [u8], expected: usize) -> bool {
        let mut bins = [0u32; 512];
        for (i, p) in self.frame.lines().flatten().enumerate() {
            if self.high[i].saturating_sub(self.low[i]) >= 92 {
                let code = palette_index(p);
                bins[code] += 1;
            }
        }
        let mut tones = [[0; 3]; 2];
        let mut count = 0;
        for (code, &n) in bins.iter().enumerate() {
            if f64::from(n) < 0.08 * out.len() as f64 {
                continue;
            }
            if count == expected {
                return false;
            }
            tones[count] = palette_tone(code);
            count += 1;
        }
        if count != expected {
            return false;
        }
        if expected == 2 {
            let [a, b] = tones;
            if brightest(a) != brightest(b) || a.iter().zip(b).all(|(&x, y)| x.abs_diff(y) < 64) {
                return false;
            }
        }
        for (i, p) in self.frame.lines().flatten().enumerate() {
            out[i] = u8::from(
                self.high[i].saturating_sub(self.low[i]) >= 72
                    && tones[..count].iter().any(|&color| spread(p, color) < 48),
            );
        }
        true
    }
    // A dark border of a luminous letter may be part of the drawing.
    // Preserve the whole component when it exits the row as a narrow line.
    fn clipped_letter(&self, c: Component, d: &[f32]) -> bool {
        let Frame { w, h, .. } = self.frame;
        if h < 3 || c.height() > 2 || c.width() < 5 || c.width() as f64 > 0.08 * w as f64 {
            return false;
        }
        let (edge, inside) = if c.top == 0 {
            (0, 2 * w)
        } else if c.bottom == h {
            ((h - 1) * w, (h - 3) * w)
        } else {
            return false;
        };
        let pale = (c.left..c.right)
            .filter(|&x| self.low[inside + x] >= 215 && d[edge + x] >= 8.)
            .count();
        pale as f64 >= 0.8 * c.width() as f64
    }
    fn protected_lines(&self, d: &[f32], radius: f32) -> Option<Vec<f32>> {
        let Frame { w, h, .. } = self.frame;
        let mut ink = plane(d.len())?;
        let mut keep = plane(d.len())?;
        for (i, v) in ink.iter_mut().enumerate() {
            *v = u8::from(d[i] > 3. && self.low[i] < 184 && self.high[i] < 224);
            keep[i] = 1 - *v;
        }
        let depth = distances(&keep, w)?;
        keep.fill(0);
        scan(&mut ink, w, Neighbors::Eight, 8, |c, runs| {
            let (mut border, mut dark, mut thick) = (0, 0, false);
            for i in points(runs) {
                let x = i % w;
                border +=
                    usize::from(x == 0 || x == w - 1 || i < w || i >= (h - 1) * w || d[i] > radius);
                dark += usize::from(self.high[i] < 110);
                thick |= depth[i] > 14.;
            }
            let line = c.area >= 12 && border >= 3 && dark >= 6 && !thick;
            if line || (border >= 4 && dark >= 2 && self.clipped_letter(c, d)) {
                paint(&mut keep, runs);
            }
            Some(())
        })?;
        distances(&keep, w)
    }
    fn glowing(&self, selected: &[u8], out: &mut [u8], face: &mut [u8]) -> Option<bool> {
        let Frame { w, h, .. } = self.frame;
        if face.len() < 60_000 || !self.face(face, 2) {
            return Some(false);
        }
        let (mut total, mut detected, mut both) = (0, 0, 0);
        for (&ink, &on) in face.iter().zip(selected) {
            total += usize::from(ink != 0);
            detected += usize::from(on != 0);
            both += usize::from(ink != 0 && on != 0);
        }
        if (total as f64) < 0.26 * face.len() as f64
            || total as f64 > 0.62 * face.len() as f64
            || (both as f64) < 0.4 * total as f64
            || (both as f64) < 0.7 * detected as f64
        {
            return Some(false);
        }
        let mut parts = Vec::new();
        out.copy_from_slice(face);
        scan(
            out,
            w,
            Neighbors::Eight,
            (0.02 * face.len() as f64).ceil() as usize,
            |c, _| {
                parts.push(c);
                Some(())
            },
        )?;
        if parts.len() < 2 || !spans(&parts, w, 0.76) {
            return Some(false);
        }
        let d = distances(face, w)?;
        let (mut rim, mut field) = (Band::default(), Band::default());
        for (&v, &low) in d.iter().zip(self.low) {
            if (2.0..5.0).contains(&v) {
                rim.record(low > 210)
            }
            if (18.0..24.0).contains(&v) {
                field.record(low > 210)
            }
        }
        if rim.share() < 0.78 || field.share() > rim.share() - 0.28 {
            return Some(false);
        }
        let radius = (0.1 * h as f64).round().clamp(12., 32.) as f32;
        let keep = self.protected_lines(&d, radius)?;
        for (i, v) in out.iter_mut().enumerate() {
            *v = u8::from(d[i] <= 3. || (d[i] <= radius && keep[i] > 2.));
        }
        Some(true)
    }

    fn panel(&self, face: &[u8], scratch: &mut [u8]) -> Option<Component> {
        let Frame { w, h, .. } = self.frame;
        let mut parts = Vec::new();
        scratch.copy_from_slice(face);
        scan(
            scratch,
            w,
            Neighbors::Eight,
            (0.001 * face.len() as f64).ceil() as usize,
            |c, _| {
                parts.push(c);
                Some(())
            },
        )?;
        let largest = parts.iter().map(|c| c.area).max()?;
        // Prefer the first seed in scan order if two areas tie.
        let plate = parts.iter().copied().find(|p| p.area == largest)?;
        let pw = plate.width() as f64;
        if (plate.area as f64) < 0.08 * face.len() as f64
            || pw < 0.23 * w as f64
            || pw > 0.75 * w as f64
            || (plate.height() as f64) < 0.54 * h as f64
            || (plate.area as f64) < 0.27 * pw * plate.height() as f64
            || plate.left.min(w - plate.right) as f64 > 0.12 * w as f64
        {
            return None;
        }
        let nested = parts
            .iter()
            .filter(|c| {
                c.left >= plate.left
                    && c.right <= plate.right
                    && c.top >= plate.top
                    && c.bottom <= plate.bottom
            })
            .take(4)
            .count();
        (nested == 4).then_some(plate)
    }

    fn highlights(&self, plate: Component, scratch: &mut [u8]) -> Option<(Vec<f32>, Vec<f32>)> {
        let Frame { w, h, .. } = self.frame;
        let mut bright = plane(scratch.len())?;
        let mut other = plane(scratch.len())?;
        for (v, &low) in bright.iter_mut().zip(self.low) {
            *v = u8::from(low > 145);
        }
        let (mut strokes, mut area) = (0, 0);
        scratch.fill(0);
        scan(&mut bright, w, Neighbors::Eight, 12, |c, runs| {
            let beside = if plate.left > w - plate.right {
                c.right <= plate.left + 8
            } else {
                c.left + 8 >= plate.right
            };
            if beside && c.interior(w, h) && c.width().min(c.height()) >= 5 {
                strokes += 1;
                area += c.area;
                paint(scratch, runs);
            } else {
                paint(&mut other, runs)
            }
            Some(())
        })?;
        if strokes < 3 || (area as f64) < 0.025 * scratch.len() as f64 {
            return None;
        }
        // A neighbour's backing can reach the crop by a single partial row.
        for i in [0, (h - 1) * w] {
            let edge = &self.low[i..i + w];
            if edge.iter().filter(|&&v| v >= 96).count() as f64 >= 0.4 * w as f64 {
                for (j, &level) in edge.iter().enumerate() {
                    other[i + j] |= u8::from(level >= 96);
                }
            }
        }
        let glow = distances(scratch, w)?;
        let mut cast = Band::default();
        for (i, d) in glow.iter().enumerate() {
            if (3.0..8.0).contains(d) {
                cast.record(self.high[i] < 210 && self.high[i].saturating_sub(self.low[i]) > 52);
            }
        }
        if cast.share() < 0.27 {
            return None;
        }
        Some((glow, distances(&other, w)?))
    }
    fn dark(&self, out: &mut [u8]) -> Option<bool> {
        let Frame { w, h, .. } = self.frame;
        if (self.high.iter().filter(|&&v| v < 86).count() as f64) < 0.28 * out.len() as f64 {
            return Some(false);
        }
        let mut face = plane(out.len())?;
        if !self.face(&mut face, 1) {
            return Some(false);
        }
        let Some(plate) = self.panel(&face, out) else {
            return Some(false);
        };
        let Some((glow, other)) = self.highlights(plate, out) else {
            return Some(false);
        };
        if !paint_panel(plate, w, &face, out) {
            return Some(false);
        }
        let panel = distances(out, w)?;
        let radius = (h as f64 / 7.).round().clamp(10., 32.);
        for (i, v) in face.iter_mut().enumerate() {
            *v = u8::from(
                f64::from(glow[i]) < radius
                    && self.high[i].saturating_sub(self.low[i]) > 55
                    && self.high[i] > 82,
            );
        }
        let mut halo = distances(&face, w)?;
        let join = (0.38 * radius).round() as f32;
        // Keep the same f32 store as the portable distance planes. Reuse the
        // halo for the shoulder and the face mask for the closing pass.
        for (i, v) in halo.iter_mut().enumerate() {
            *v = (f64::from(panel[i]) - 3.)
                .min(f64::from(glow[i]) - radius)
                .min(f64::from(*v) - 0.45 * radius) as f32;
            face[i] = u8::from(*v > join);
        }
        let edge = distances(&face, w)?;
        let far = 2. * radius as f32;
        for (i, v) in out.iter_mut().enumerate() {
            *v = u8::from(if other[i] == 0. {
                false
            } else if *v != 0 {
                true
            } else if other[i] <= 1. {
                false
            } else if panel[i] <= 3. {
                i >= plate.top * w || (i + w >= plate.top * w && other[i] > far)
            } else {
                other[i] > 7. && (halo[i] <= 0. || (edge[i] > join && glow[i] <= far))
            });
        }
        Some(true)
    }

    fn ink_channel(&self, c: Component, runs: &[Run]) -> Option<usize> {
        let mut totals = [0u32; 3];
        let mut count = 0;
        for i in points(runs) {
            if self.high[i] >= 210 || self.high[i].saturating_sub(self.low[i]) <= 18 {
                continue;
            }
            for (sum, &p) in totals.iter_mut().zip(self.frame.at(i)) {
                *sum += u32::from(p);
            }
            count += 1;
        }
        if count * 2 < c.area {
            return None;
        }
        let high = *totals.iter().max()?;
        let low = *totals.iter().min()?;
        if f64::from(high - low) < 0.1 * 255. * count as f64 {
            return None;
        }
        totals.iter().position(|&v| v == high)
    }
    fn keyline(&self, out: &mut [u8]) -> Option<bool> {
        let Frame { w, h, .. } = self.frame;
        let mut mask = plane(out.len())?;
        for (v, &level) in mask.iter_mut().zip(self.low) {
            *v = u8::from(level < 205);
        }
        let mut parts = Vec::new();
        let mut channel = None;
        let mut consistent = true;
        out.fill(0);
        scan(
            &mut mask,
            w,
            Neighbors::Eight,
            (0.002 * out.len() as f64).ceil() as usize,
            |c, runs| {
                if !consistent || c.margin(w, h) < 2 {
                    return Some(());
                }
                if let Some(tone) = self.ink_channel(c, runs) {
                    consistent = *channel.get_or_insert(tone) == tone && parts.len() < 24;
                    parts.push(c);
                    paint(out, runs);
                }
                Some(())
            },
        )?;
        if !consistent || parts.len() < 4 {
            return Some(false);
        }
        let area = parts.iter().map(|c| c.area).sum::<usize>() as f64;
        if area < 0.1 * out.len() as f64 || area > 0.42 * out.len() as f64 {
            return Some(false);
        }
        let anchors = parts
            .iter()
            .copied()
            .filter(|c| {
                c.height() as f64 >= 0.33 * h as f64
                    && c.width() as f64 >= 0.06 * w as f64
                    && (c.area as f64) < 0.8 * c.width() as f64 * c.height() as f64
            })
            .collect::<Vec<_>>();
        if anchors.len() < 3 || !spans(&anchors, w, 0.78) {
            return Some(false);
        }
        for c in &parts {
            let aligned = anchors.iter().any(|a| {
                let shared = c.right.min(a.right).saturating_sub(c.left.max(a.left));
                let gap = c.top.max(a.top).saturating_sub(c.bottom.min(a.bottom));
                shared as f64 >= 0.33 * c.width().min(a.width()) as f64
                    && gap as f64 <= 0.14 * h as f64
            });
            if !aligned {
                return Some(false);
            }
        }
        let d = distances(out, w)?;
        let Some(r) = keyline_radius(&d, self.low) else {
            return Some(false);
        };
        for (i, v) in out.iter_mut().enumerate() {
            *v = u8::from(
                f64::from(d[i]) < 1.6
                    || (d[i] <= r
                        && self.low[i] > 116
                        && self.high[i].saturating_sub(self.low[i]) <= 96),
            );
        }
        Some(true)
    }
}

// A panel may be cut by reversed type. Bridge a notch only if the printed
// edge resumes on both sides. Combine the two extrema in linear time rather
// than rescanning every neighbouring column for each end of every stroke.
fn envelopes(columns: &[(usize, usize)], behind: usize, ahead: usize) -> Vec<(usize, usize)> {
    use std::collections::VecDeque;
    let mut top: VecDeque<usize> = VecDeque::new();
    let mut bottom: VecDeque<usize> = VecDeque::new();
    let mut next = 0;
    (0..columns.len())
        .map(|x| {
            while next < columns.len() && next <= x + ahead {
                while top.back().is_some_and(|&i| columns[i].0 >= columns[next].0) {
                    top.pop_back();
                }
                while bottom
                    .back()
                    .is_some_and(|&i| columns[i].1 <= columns[next].1)
                {
                    bottom.pop_back();
                }
                top.push_back(next);
                bottom.push_back(next);
                next += 1;
            }
            while top[0] + behind < x {
                top.pop_front();
            }
            while bottom[0] + behind < x {
                bottom.pop_front();
            }
            (columns[top[0]].0, columns[bottom[0]].1)
        })
        .collect()
}
fn paint_panel(plate: Component, w: usize, face: &[u8], out: &mut [u8]) -> bool {
    // Half-open spans let a column with no ink end at zero.
    let mut columns = vec![(plate.bottom, plate.top); plate.width()];
    for y in plate.top..plate.bottom {
        let start = y * w + plate.left;
        for (range, &ink) in columns.iter_mut().zip(&face[start..start + plate.width()]) {
            if ink != 0 {
                range.0 = range.0.min(y);
                range.1 = y + 1;
            }
        }
    }
    let h = plate.height() as f64;
    let reach = (0.18 * h).round().max(8.) as usize;
    let bleed = (0.028 * h).round().max(2.) as usize;
    let right = envelopes(&columns, 3, reach);
    let left = envelopes(&columns, reach, 3);
    let mut good = 0;
    let mut last = -1isize;
    out.fill(0);
    for (x, (a, b)) in (plate.left..plate.right).zip(left.into_iter().zip(right)) {
        let start = a.0.max(b.0);
        let end = a.1.min(b.1);
        if (end.saturating_sub(start + 1) as f64) < 0.3 * h {
            return false;
        }
        good += usize::from((start as isize).abs_diff(last) < 2);
        last = start as isize;
        for y in start..(end + bleed).min(out.len() / w) {
            out[y * w + x] = 1;
        }
    }
    good as f64 >= 0.82 * plate.width() as f64
}

fn keyline_radius(d: &[f32], low: &[u8]) -> Option<f32> {
    let mut inner = [Band::default(); 2];
    let mut rings = [Band::default(); 12];
    for (&v, &level) in d.iter().zip(low) {
        let v = f64::from(v);
        if v >= 12. {
            continue;
        }
        let white = level > 232;
        if (1.1..3.).contains(&v) {
            inner[0].record(white)
        }
        if (2.5..4.5).contains(&v) {
            inner[1].record(white)
        }
        rings[v as usize].record(white);
    }
    if inner[0].share().max(inner[1].share()) < 0.92 {
        return None;
    }
    for r in 3..=8 {
        if rings[r].share() > 0.67 {
            continue;
        }
        let mut outer = Band::default();
        for band in &rings[r + 1..r + 4] {
            outer.count += band.count;
            outer.hits += band.hits;
        }
        if outer.share() < 0.74 {
            return Some((2 * r + 1) as f32);
        }
    }
    None
}

/// Only illuminated titles need to return a second plane. The other modes
/// give the host one tightly packed mask without a redundant face allocation.
pub fn selected(
    width: usize,
    pixels: &[u8],
    words: &[u32],
    low: &[u8],
    high: &[u8],
    selected: &[u8],
    result: &mut [u8],
) -> Option<usize> {
    let &[stride, mode] = words else { return None };
    let n = low.len();
    if n > 420_000
        || high.len() != n
        || selected.len() != n
        || result.len() != n * if mode == 2 { 2 } else { 1 }
    {
        return None;
    }
    let frame = Frame::view(pixels, stride as usize, width, n)?;
    let layer = Layer { frame, low, high };
    let (out, face) = result.split_at_mut(n);
    match mode {
        0 => layer.dark(out),
        1 => layer.keyline(out),
        2 => layer.glowing(selected, out, face),
        _ => None,
    }
    .map(usize::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_sided_windows_include_both_endpoints_and_clip_to_stock() {
        for n in [1, 2, 12, 163, 499] {
            let columns = (0..n)
                .map(|x| ((37 * x) % 9, 12 + (x * 13) % 31))
                .collect::<Vec<_>>();
            for (a, b) in [(3, 8), (89, 3), (3, 611)] {
                for (x, span) in envelopes(&columns, a, b).into_iter().enumerate() {
                    let part = &columns[x.saturating_sub(a)..(x + b + 1).min(n)];
                    assert_eq!(
                        span,
                        (
                            part.iter().map(|c| c.0).min().unwrap(),
                            part.iter().map(|c| c.1).max().unwrap()
                        )
                    );
                }
            }
        }
    }
    #[test]
    fn rejects_mismatched_planes_before_writing() {
        let mut out = [6; 20];
        assert_eq!(
            selected(
                5,
                &[255; 80],
                &[5, 2],
                &[0; 20],
                &[0; 20],
                &[1; 20],
                &mut out
            ),
            None
        );
        assert_eq!(
            selected(
                5,
                &[255; 79],
                &[5, 0],
                &[0; 20],
                &[0; 20],
                &[1; 20],
                &mut out
            ),
            None
        );
        assert_eq!(out, [6; 20]);
    }
}
