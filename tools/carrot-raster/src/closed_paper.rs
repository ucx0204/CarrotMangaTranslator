//! Restore enclosed speech paper with clipped glyphs and small readings.
//! A large paper component is examined inside its own frame. Holes that
//! survive erosion must account for almost all of the selected dark ink.
use crate::{
    Neighbors, Rect,
    components::{Component, Run, plane, scan},
    masks::{DistanceWindow, boundary_distances, distances},
    pattern::weighted_luma,
    rgba::{Channels, Image, Pixel, Rgb},
    stroke::{enclosed, ink_pixels},
};
use std::cmp::Reverse;
struct Source<'a> {
    image: Image<'a>,
    selected: &'a [u8],
    distance: DistanceWindow,
    punctuation: bool,
    minimum: usize,
}

struct Stroke {
    part: Component,
    runs: Vec<Run>,
    owned: f64,
    near: f64,
    far: f64,
}
impl Stroke {
    fn small(&self, w: usize, h: usize, n: usize) -> bool {
        self.part.width() <= w && self.part.height() <= h && self.part.area <= n
    }
    fn paint(&self, ink: &mut [u8]) {
        for run in &self.runs {
            ink[run.range()].fill(1);
        }
    }
    fn near_ink(&self, near: &[f32], max: f64) -> bool {
        ink_pixels(&self.runs).all(|i| f64::from(near[i]) <= max)
    }
    fn beside(&self, confirmed: &[Rect], ink: &[u8], w: usize) -> bool {
        let r = self.part.rect();
        // Twice the centre displacement stays integral even for odd widths.
        if !confirmed.iter().any(|a| {
            (2 * r.x + r.w).abs_diff(2 * a.x + a.w) <= 5
                && r.y.abs_diff(a.y + a.h).min((r.y + r.h).abs_diff(a.y)) <= 3
        }) {
            return false;
        }
        let range = r.x.saturating_sub(16)..r.x.saturating_sub(3);
        r.rows()
            .any(|y| ink[y * w + range.start..y * w + range.end].contains(&1))
    }
}

struct Field<'a> {
    rect: Rect,
    src: &'a Source<'a>,
    data: Vec<u8>,
}
impl Field<'_> {
    fn index(&self, i: usize) -> usize {
        self.rect.index(i, self.src.image.width)
    }
    // No test uses a distance greater than 10.3 pixels. A point beyond
    // the padded mask window is farther from every possible seed.
    fn distance(&self, i: usize) -> f32 {
        let x = self.rect.x + i % self.rect.w;
        let y = self.rect.y + i / self.rect.w;
        let field = &self.src.distance;
        if field.bounds.contains(x, y, 0) {
            field.row(y, x, 1)[0]
        } else {
            f32::INFINITY
        }
    }
    fn color(&self, area: usize, d: &mut [f32]) -> Option<Rgb> {
        if !boundary_distances(&self.data, self.rect.w, d) {
            return None;
        }
        let mut colors = Channels::default();
        let mut n = 0;
        for (i, &depth) in d.iter().enumerate() {
            if depth < 4.5 {
                continue;
            }
            colors.add(&self.src.image.pixels[self.index(i)]);
            n += 1;
        }
        if n < 160 || (n as f64) < 0.24 * area as f64 {
            return None;
        }
        let low = colors.order((0.05 * n as f64) as usize);
        let high = colors.order((0.95 * n as f64) as usize);
        if (0..3).any(|c| low[c] < 249 || high[c] - low[c] > 4) {
            return None;
        }
        Some(colors.order(n / 2))
    }
    fn selected(&self, mask: &[u8]) -> usize {
        let mut total = 0;
        for (y, row) in self.rect.rows().zip(mask.chunks_exact(self.rect.w)) {
            let range = self.src.image.full().row(y, self.rect);
            let selected = &self.src.selected[range];
            total += row
                .iter()
                .zip(selected)
                .map(|(&a, &b)| usize::from(a & b))
                .sum::<usize>();
        }
        total
    }
    fn stroke(&self, part: Component, runs: &[Run]) -> Stroke {
        let (mut core, mut owned, mut near, mut far) = (0, 0, 0, 0f64);
        for i in ink_pixels(runs) {
            let p = self.index(i);
            let d = f64::from(self.distance(i));
            far = far.max(d);
            if weighted_luma(&self.src.image.pixels[p]) >> 8 < 210 {
                core += 1;
                owned += i32::from(self.src.selected[p]);
                near += i32::from(d <= 3.3);
            }
        }
        let n = f64::from(core.max(1));
        Stroke {
            part,
            runs: runs.to_vec(),
            owned: f64::from(owned) / n,
            near: f64::from(near) / n,
            far,
        }
    }
    fn classify(&self, strokes: &[Stroke], ink: &mut [u8]) -> Option<bool> {
        if self.src.punctuation {
            for s in strokes {
                if s.owned == 0. {
                    continue;
                }
                if s.far > 3.6 || s.near < 0.97 {
                    return Some(false);
                }
                s.paint(ink);
            }
            return Some(true);
        }
        let mut letters = 0;
        let mut small = Vec::new();
        let mut pending = Vec::new();
        let rect = self.rect;
        for s in strokes {
            let p = s.part;
            if p.width() as f64 > (0.3 * rect.w as f64).max(42.)
                || p.height() as f64 > (0.3 * rect.h as f64).max(42.)
            {
                continue;
            }
            if s.owned < 0.2 || s.near < 0.91 {
                if s.small(10, 12, 48) {
                    pending.push(s)
                }
                continue;
            }
            s.paint(ink);
            if s.small(10, 12, 48) {
                small.push(p.rect())
            }
            letters += usize::from(p.width() >= 5 && p.height() >= 6 && p.area >= 18);
        }
        if letters < 2 {
            return Some(false);
        }
        let near = distances(ink, rect.w)?;
        // The two passes share distances to the original confirmed strokes.
        // Later marks may use a first-pass neighbour but cannot chain indefinitely.
        for s in &pending {
            if s.owned > 0. && s.far <= 5.3 && s.near_ink(&near, 11.) {
                s.paint(ink);
                small.push(s.part.rect());
            }
        }
        for s in pending {
            if !s.small(8, 9, 36) || s.far > 10.3 {
                continue;
            }
            let close =
                s.near_ink(&near, 9.9) && ink_pixels(&s.runs).any(|i| self.distance(i) <= 3.5);
            if close || s.beside(&small, ink, rect.w) {
                s.paint(ink)
            }
        }
        Some(true)
    }

    fn restore(&self, area: usize, out: &mut [Pixel]) -> Option<usize> {
        let w = self.rect.w;
        let mut interior = enclosed(&self.data, w)?;
        let mut depth = vec![0.; interior.len()];
        if !boundary_distances(&interior, w, &mut depth) {
            return None;
        }
        for (bit, &d) in interior.iter_mut().zip(&depth) {
            *bit = u8::from(d > 1.5);
        }
        let count = self.selected(&interior);
        if count < self.src.minimum {
            return Some(0);
        }
        let Some(color) = self.color(area, &mut depth) else {
            return Some(0);
        };
        drop(depth);
        let mut holes = plane(interior.len())?;
        for ((v, &inside), &paper) in holes.iter_mut().zip(&interior).zip(&self.data) {
            *v = inside & (1 - paper);
        }
        let mut strokes = Vec::new();
        scan(&mut holes, w, Neighbors::Eight, 1, |part, runs| {
            // Bound list growth on a pathologically fragmented image.
            if strokes.len() >= 32768 {
                return None;
            }
            strokes.push(self.stroke(part, runs));
            Some(())
        })?;
        strokes.sort_by_key(|s| Reverse(s.part.area));
        let mut ink = plane(interior.len())?;
        if !self.classify(&strokes, &mut ink)? {
            return Some(0);
        }
        let matched = self.selected(&ink);
        if (matched as f64) < 0.97 * count as f64 {
            return Some(0);
        }
        let to_ink = distances(&ink, w)?;
        for ((v, &paper), &letter) in holes.iter_mut().zip(&self.data).zip(&ink) {
            *v = u8::from(paper == 0 && letter == 0);
        }
        let to_other = distances(&holes, w)?;
        for (i, &bit) in interior.iter().enumerate() {
            if bit != 0 && f64::from(to_ink[i]) <= 4.2 && to_ink[i] < to_other[i] {
                let p = self.index(i);
                if self.src.image.pixels[p][3] == 255 {
                    out[p][..3].copy_from_slice(&color);
                }
            }
        }
        Some(matched)
    }
}

pub fn restore(
    width: usize,
    src: &[u8],
    mask: &[u8],
    params: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let image = Image::new(width, src)?;
    let &[mode @ 0..=1] = params else { return None };
    let n = mask.len();
    if image.pixels.len() != n || out.len() != src.len() || n > 4 << 20 {
        return None;
    }
    let punctuation = mode != 0;
    let minimum = if punctuation { 12 } else { 35 };
    let mut bright = plane(n)?;
    let mut selected = plane(n)?;
    let mut total = 0;
    for (i, p) in image.pixels.iter().enumerate() {
        // Uint8Array.from truncates this particular luminance instead of rounding.
        let g = (weighted_luma(p) >> 8) as u8;
        bright[i] = u8::from(g >= 228 && p[3] == 255);
        selected[i] = u8::from(g < 210 && mask[i] != 0);
        total += usize::from(selected[i]);
    }
    if total < minimum {
        return Some(0);
    }
    let mut fields = Vec::new();
    scan(&mut bright, width, Neighbors::Eight, 400, |p, runs| {
        if p.interior(width, image.height)
            && p.area as f64 >= 0.4 * p.width() as f64 * p.height() as f64
        {
            fields.push((p, runs.to_vec()));
        }
        Some(())
    })?;
    if fields.is_empty() {
        return Some(0);
    }
    drop(bright);
    fields.sort_by_key(|(p, _)| Reverse(p.area));
    let source = Source {
        image,
        selected: &selected,
        distance: DistanceWindow::around(mask, width, 11)?,
        punctuation,
        minimum,
    };
    let mut covered = 0;
    let (dest, _) = out.as_chunks_mut::<4>();
    dest.copy_from_slice(image.pixels);
    for (p, runs) in fields {
        let rect = p.rect();
        let field = Field {
            rect,
            data: rect.raster(&runs, width)?,
            src: &source,
        };
        covered += field.restore(p.area, dest)?;
    }
    Some(usize::from(covered as f64 >= 0.975 * total as f64))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn padded_mask_preserves_every_stroke_clearance_decision() {
        let page = vec![255; 79 * 57 * 4];
        let image = Image::new(79, &page).unwrap();
        let mut selected = vec![0; 79 * 57];
        for (x, y) in [(34, 26), (38, 21), (48, 33)] {
            selected[y * 79 + x] = 1;
        }
        let full = distances(&selected, 79).unwrap();
        let source = Source {
            image,
            selected: &selected,
            distance: DistanceWindow::around(&selected, 79, 11).unwrap(),
            punctuation: false,
            minimum: 35,
        };
        let rect = Rect {
            x: 2,
            y: 3,
            w: 72,
            h: 46,
        };
        let field = Field {
            rect,
            src: &source,
            data: Vec::new(),
        };
        for i in 0..rect.w * rect.h {
            let d = f64::from(field.distance(i));
            let whole = f64::from(full[field.index(i)]);
            for limit in [3.3, 3.5, 3.6, 5.3, 10.3] {
                assert_eq!(d <= limit, whole <= limit);
            }
        }
    }
}
