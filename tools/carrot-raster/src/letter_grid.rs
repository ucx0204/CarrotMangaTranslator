//! Coverage tests operate on a padded, coarse grid. Each cell has two
//! independent flags, for requested and generated ink. Four-neighbor voids
//! and disconnected strokes must not connect diagonally.
use crate::{
    Component, Neighbors,
    components::{Run, plane, scan},
    rgba::{Image, Pixel},
    stroke::ink_pixels,
};
const TEMPLATE: u8 = 1;
const OUTPUT: u8 = 2;

pub(crate) fn interiors(
    work: &mut [u8],
    w: usize,
    min: usize,
    mut visit: impl FnMut(Component, &[Run]),
) -> Option<()> {
    let h = work.len().checked_div(w)?;
    scan(work, w, Neighbors::Four, min, |part, runs| {
        if part.interior(w, h) {
            visit(part, runs);
        }
        Some(())
    })
}

pub(crate) fn supported(cells: &[u8], cols: usize, i: usize, other: u8) -> bool {
    // All callers pass an interior cell. The padding supplies its neighbors.
    [i - cols, i, i + cols]
        .iter()
        .any(|&p| (cells[p - 1] | cells[p] | cells[p + 1]) & other != 0)
}
fn request(p: &Pixel, chroma: bool) -> bool {
    let [r, g, b, _] = *p;
    if chroma {
        r.max(255 - g).max(b) >= 64
    } else {
        255 - r.min(g).min(b) >= 64
    }
}

struct Survey<'a> {
    cols: usize,
    step: usize,
    cells: Vec<u8>,
    guide: Image<'a>,
    layer: &'a [Pixel],
    chroma: bool,
}

impl<'a> Survey<'a> {
    fn new(width: usize, guide: &'a [u8], layer: &'a [u8], chroma: bool) -> Option<Self> {
        if guide.len() != layer.len() {
            return None;
        }
        let guide = Image::new(width, guide)?;
        let layer = layer.as_chunks::<4>().0;
        let step = ((width.min(guide.height) as f64 / 64.).round() as usize).max(4);
        let cols = 2 + width.div_ceil(step);
        let rows = 2 + guide.height.div_ceil(step);
        let mut cells = plane(cols * rows)?;
        let blocks = guide
            .pixels
            .chunks_exact(width)
            .zip(layer.chunks_exact(width));
        for (y, (template, output)) in blocks.enumerate() {
            let first = (y / step + 1) * cols + 1;
            for (col, (a, b)) in template.chunks(step).zip(output.chunks(step)).enumerate() {
                let bits = &mut cells[first + col];
                if *bits & TEMPLATE == 0 && a.iter().any(|p| request(p, chroma)) {
                    *bits |= TEMPLATE;
                }
                if *bits & OUTPUT == 0 && b.iter().any(|p| p[3] >= 128) {
                    *bits |= OUTPUT;
                }
            }
        }
        Some(Self {
            cols,
            step,
            cells,
            guide,
            layer,
            chroma,
        })
    }

    fn openings(&self, bit: u8) -> Option<(usize, usize)> {
        let mut empty: Vec<_> = self.cells.iter().map(|&v| u8::from(v & bit == 0)).collect();
        let (mut total, mut large) = (0, 0);
        interiors(&mut empty, self.cols, 6, |part, _| {
            total += 1;
            large += usize::from(part.area >= 24);
        })?;
        Some((total, large))
    }
    fn detached(&self, bit: u8, minimum: f64) -> Option<bool> {
        let other = if bit == OUTPUT { TEMPLATE } else { OUTPUT };
        let mut work: Vec<_> = self.cells.iter().map(|&v| v & bit).collect();
        let mut found = false;
        interiors(&mut work, self.cols, minimum.ceil() as usize, |_, runs| {
            found |= !ink_pixels(runs).any(|i| supported(&self.cells, self.cols, i, other));
        })?;
        Some(found)
    }
    fn unsupported(&self, bit: u8) -> Option<(usize, usize)> {
        let mut work = plane(self.cells.len())?;
        let (mut area, mut largest) = (0, 0);
        for (i, &v) in self.cells.iter().enumerate() {
            if v & TEMPLATE != 0 {
                area += 1;
            }
            if v & bit == 0 {
                continue;
            }
            let other = if v & TEMPLATE == 0 { TEMPLATE } else { OUTPUT };
            work[i] = u8::from(!supported(&self.cells, self.cols, i, other));
        }
        interiors(&mut work, self.cols, 6, |part, _| {
            largest = largest.max(part.area);
        })?;
        Some((area, largest))
    }
    fn fraction(&self, bit: u8) -> Option<f64> {
        let (_, largest) = self.unsupported(bit)?;
        if largest == 0 {
            return Some(0.);
        }
        let area = self.cells.iter().filter(|&&v| v & bit != 0).count();
        Some(largest as f64 / area as f64)
    }
    fn sound(&self) -> Option<bool> {
        let missing = self.fraction(TEMPLATE)?;
        let added = self.fraction(OUTPUT)?;
        let largest = missing.max(added);
        Some(largest >= 0.06 || (largest >= 0.025 && missing.min(added) >= 0.0075))
    }
    fn stray_ink(&self) -> Option<bool> {
        let (area, largest) = self.unsupported(TEMPLATE | OUTPUT)?;
        if largest < 6 {
            return Some(false);
        }
        Some(
            largest as f64 >= area as f64 * 0.025
                || self.detached(TEMPLATE, 6.)?
                || self.detached(OUTPUT, 6.)?,
        )
    }

    fn marks(&self) -> Option<bool> {
        if self.stray_ink()? {
            return Some(true);
        }
        let w = self.guide.width;
        let h = self.guide.height;
        let r = (self.step * 3).div_ceil(2);
        let dy = r * w;
        let ink = |i: usize| request(&self.guide.pixels[i], self.chroma);
        let (mut area, mut lost) = (0, 0);
        for y in r..h.saturating_sub(r) {
            for x in r..w.saturating_sub(r) {
                let i = y * w + x;
                if !ink(i) {
                    continue;
                }
                area += 1;
                if self.layer[i][3] < 128 && ink(i - r) && ink(i + r) && ink(i - dy) && ink(i + dy)
                {
                    lost += 1;
                }
            }
        }
        Some(lost as f64 > 16f64.max(area as f64 * 0.05))
    }

    fn mismatch(&self) -> Option<bool> {
        let (mut known, mut drawn, mut both) = (0, 0, 0);
        for &v in &self.cells {
            known += usize::from(v & TEMPLATE != 0);
            drawn += usize::from(v & OUTPUT != 0);
            both += usize::from(v == (TEMPLATE | OUTPUT));
        }
        let small = known.min(drawn);
        if small < 64 {
            return Some(false);
        }
        if 2 * both < small {
            let (expected, large) = self.openings(TEMPLATE)?;
            let (observed, generated) = self.openings(OUTPUT)?;
            return Some(generated >= expected + 2 || large >= observed + 2);
        }
        if (both as f64) < small as f64 * 0.95 {
            return Some(false);
        }
        let missing = self.detached(TEMPLATE, 4f64.max(known as f64 * 0.002))?;
        let added = self.detached(OUTPUT, 8f64.max(drawn as f64 * 0.01))?;
        Some(missing != added)
    }
}

pub fn compare(width: usize, guide: &[u8], layer: &[u8], config: &[u8]) -> Option<usize> {
    let &[chroma, mode] = config else {
        return None;
    };
    let survey = Survey::new(width, guide, layer, chroma != 0)?;
    let mismatch = match mode {
        0 => survey.mismatch()?,
        1 => survey.marks()?,
        2 => survey.sound()?,
        _ => return None,
    };
    Some(usize::from(mismatch))
}

/// Count printed counters large enough to affect the hollow-letter check.
pub fn counters(width: usize, src: &[u8], out: &mut [f64]) -> Option<usize> {
    let img = Image::new(width, src)?;
    if out.len() != 2 {
        return None;
    }
    let mut work = plane(img.pixels.len())?;
    let mut ink = 0;
    for (d, &[r, g, b, _]) in work.iter_mut().zip(img.pixels) {
        *d = u8::from(r.min(g).min(b) >= 127);
        ink += usize::from(*d == 0);
    }
    let min = 12f64.max(work.len() as f64 * 0.0001).ceil() as usize;
    let (mut count, mut area) = (0, 0);
    interiors(&mut work, width, min, |part, _| {
        count += 1;
        area += part.area;
    })?;
    out.copy_from_slice(&[count as f64, area as f64 / ink.max(1) as f64]);
    Some(1)
}

pub(crate) fn walk_marks(
    mask: &[u8],
    width: usize,
    inside: bool,
    min: usize,
    visit: impl FnMut(Component, &[Run]),
) -> Option<()> {
    let mut work = plane(mask.len())?;
    for (dst, &a) in work.iter_mut().zip(mask) {
        *dst = u8::from((a >= 128) == inside);
    }
    interiors(&mut work, width, min, visit)
}

pub fn labels(
    width: usize,
    mask: &[u8],
    options: &[u32],
    ids: &mut [u32],
    areas: &mut [u32],
) -> Option<usize> {
    let &[inside, min] = options else {
        return None;
    };
    if ids.len() != mask.len() || areas.is_empty() || inside > 1 {
        return None;
    }
    ids.fill(0);
    areas[0] = 0;
    let mut count = 0;
    walk_marks(mask, width, inside == 1, min as usize, |part, runs| {
        count += 1;
        let Some(record) = areas.get_mut(count) else {
            return;
        };
        *record = part.area as u32;
        for run in runs {
            ids[run.range()].fill(count as u32);
        }
    })?;
    (count < areas.len()).then_some(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excludes_edge_ink_and_keeps_diagonal_counters_distinct() {
        let mut mask = [0; 64];
        for i in [0, 18, 19, 28, 36] {
            mask[i] = 135;
        }
        let mut ids = [0; 64];
        let mut areas = [100; 3];
        assert_eq!(labels(8, &mask, &[1, 2], &mut ids, &mut areas), Some(2));
        assert_eq!(areas, [0, 2, 2]);
        assert_eq!(ids[0], 0);
        assert_eq!(ids[19], 1);
        assert_eq!(ids[28], 2);
        assert_eq!(labels(8, &mask, &[1, 2], &mut ids, &mut areas[..2]), None);
    }
}
