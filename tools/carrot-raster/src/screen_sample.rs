//! Halftone lettering. Measure the periodic detail inside a printed
//! silhouette and check that it belongs to ink rather than panel paper.
use crate::{
    Component, Rect,
    components::{Run, plane},
    rgba::{Image, Pair, Pixel},
    sound_separation::neutral_prefix,
    stroke::enclosed,
};

fn detail<const C: usize>(pixels: &[Pixel], i: usize, w: usize) -> (f64, f64) {
    let sum = [i - 2, i + 2, i - w * 2, i + w * 2]
        .into_iter()
        .map(|p| u16::from(pixels[p][C]))
        .sum::<u16>();
    let mean = f64::from(sum) * 0.25;
    (mean, f64::from(pixels[i][C]) - mean)
}

/// Screen contrast in quarter levels. Both diagonal projections use
/// the same four neighbours. Bound each scanline once and keep the
/// reductions integral until the evidence thresholds are applied.
pub(crate) fn detail_row<const C: usize>(
    img: Image<'_>,
    start: usize,
    len: usize,
    r: usize,
) -> impl Iterator<Item = (u8, i16, i16)> + '_ {
    let row = |offset: usize| &img.pixels[offset..offset + len];
    let above = row(start - r * img.width);
    let below = row(start + r * img.width);
    let left = row(start - r);
    let right = row(start + r);
    row(start).iter().enumerate().map(move |(j, pixel)| {
        let sum = i16::from(above[j][C])
            + i16::from(below[j][C])
            + i16::from(left[j][C])
            + i16::from(right[j][C]);
        (pixel[C], 4 * i16::from(pixel[C]) - sum, sum)
    })
}

pub fn narrow_mask(w: usize, src: &[u8], out: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if image.pixels.len() != out.len() {
        return None;
    }
    let valid = neutral_prefix(image);
    for (p, v) in image.pixels[..valid].iter().zip(out.iter_mut()) {
        *v = if p[0] < 132 { 255 } else { 0 };
    }
    Some(usize::from(valid == out.len()))
}

struct Silhouette {
    active: Vec<u8>,
    rect: Rect,
}

impl Silhouette {
    fn new(img: Image<'_>, words: &[u32], indices: &[u32]) -> Option<Self> {
        let rect = Rect::read(words)?;
        if !rect.inside(img.width, img.height)
            || indices.len() > rect.pixels()?
            || indices.is_empty()
        {
            return None;
        }
        let w = rect.w + 2;
        let mut data = plane((rect.h + 2) * w)?;
        for &i in indices {
            let x = (i as usize % img.width).checked_sub(rect.x)?;
            let y = (i as usize / img.width).checked_sub(rect.y)?;
            if x >= rect.w || y >= rect.h {
                return None;
            }
            data[(y + 1) * w + x + 1] = 255;
        }
        Some(Self { active: data, rect })
    }

    // Most candidate regions have no appreciable screen. Only fill the
    // enclosed counters after the total detail and all five bands pass.
    fn interior_strength(&self, img: Image) -> Option<f64> {
        let r = self.rect;
        let stride = r.w + 2;
        let active = enclosed(&self.active, stride)?;
        let mut strength = 0u64;
        for y in 4..r.h - 4 {
            let start = (r.y + y) * img.width + r.x + 4;
            let row = &active[(y + 1) * stride + 5..];
            for ((_, delta, _), &marked) in detail_row::<0>(img, start, r.w - 8, 2).zip(row) {
                if marked != 0 {
                    strength += u64::from(delta.unsigned_abs());
                }
            }
        }
        Some(strength as f64 * 0.25)
    }
}

/// Project texture along both diagonals, and measure a five-band tone
/// gradient. The scratch is discarded when evidence of a screen is weak.
pub fn sample(
    w: usize,
    src: &[u8],
    words: &[u32],
    indices: &[u32],
    a: &mut [f64],
    b: &mut [f64],
    levels: &mut [f64],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let h = image.height;
    if levels.len() != 6 || a.len() != w + h || b.len() != a.len() {
        return None;
    }
    let mask = Silhouette::new(image, words, indices)?;
    response(image, mask.rect, a, b, levels, || {
        mask.interior_strength(image)
    })
}

/// Candidate components already carry row spans. Reject low-frequency
/// washes before projecting either axis or allocating the silhouette.
pub(crate) fn sample_runs(
    image: Image<'_>,
    part: Component,
    runs: &[Run],
    a: &mut [f64],
    b: &mut [f64],
    levels: &mut [f64],
) -> Option<usize> {
    let rect = part.rect();
    if !part.interior(image.width, image.height) {
        return None;
    }
    if rect.w <= 8 || rect.h <= 8 {
        return Some(0);
    }
    let mut strength = 0u64;
    for y in rect.y + 4..rect.y + rect.h - 4 {
        let start = y * image.width + rect.x + 4;
        strength += detail_row::<0>(image, start, rect.w - 8, 2)
            .map(|(_, delta, _)| u64::from(delta.unsigned_abs()))
            .sum::<u64>();
    }
    if strength < 80 * rect.pixels()? as u64 {
        return Some(0);
    }
    response(image, rect, a, b, levels, || {
        let frame = part.padded(image.width, image.height, 1);
        let active = frame.raster(runs, image.width)?;
        Silhouette { active, rect }.interior_strength(image)
    })
}

fn response(
    image: Image<'_>,
    rect: Rect,
    a: &mut [f64],
    b: &mut [f64],
    levels: &mut [f64],
    interior: impl FnOnce() -> Option<f64>,
) -> Option<usize> {
    let (w, h) = (image.width, image.height);
    if rect.w <= 8 || rect.h <= 8 {
        return Some(0);
    }
    a.fill(0.0);
    b.fill(0.0);
    let mut shades = [0usize; 5];
    let mut counts = [0usize; 5];
    let mut sum = 0u64;
    for y in rect.y + 4..rect.y + rect.h - 4 {
        let band = 5 * (y - rect.y) / rect.h;
        let x = rect.x + 4;
        let row = detail_row::<0>(image, y * w + x, rect.w - 8, 2);
        let mut shade = 0usize;
        let mut count = 0usize;
        for (((value, delta, mean), up), down) in row.zip(&mut a[x + y..]).zip(&mut b[x + h - y..])
        {
            let d = f64::from(delta) * 0.25;
            *up += d;
            *down += d;
            sum += u64::from(delta.unsigned_abs());
            let sample = delta.unsigned_abs() > 32 * 4 || mean < 140 * 4;
            shade += usize::from(value) * usize::from(sample);
            count += usize::from(sample);
        }
        shades[band] += shade;
        counts[band] += count;
    }
    let total = sum as f64 * 0.25;
    if total < 20. * rect.pixels()? as f64 || counts.contains(&0) || interior()? < total * 0.56 {
        return Some(0);
    }
    for j in 0..5 {
        levels[j] = shades[j] as f64 / counts[j] as f64;
    }
    levels[5] = total;
    Some(1)
}

/// The minimum-area rotated box only needs the two outermost
/// points per row. Preserve the supplied angle order for equal areas.
pub fn angle(w: usize, words: &[u32], indices: &[u32], rotations: &[f64]) -> Option<usize> {
    let frame = Rect::read(words)?;
    let (axes, tail) = rotations.as_chunks::<2>();
    if w > 65535
        || !frame.inside(w, 65535)
        || axes.len() != 33
        || !tail.is_empty()
        || indices.is_empty()
        || indices.len() > frame.pixels()?
        || rotations.iter().any(|v| !v.is_finite() || v.abs() > 1.)
    {
        return None;
    }
    let mut rows = vec![(w, 0); frame.h];
    for &index in indices {
        let i = index as usize;
        let (x, y) = (i % w, i / w);
        let row = rows.get_mut(y.checked_sub(frame.y)?)?;
        row.0 = row.0.min(x);
        row.1 = row.1.max(x);
    }
    let mut smallest = f64::INFINITY;
    let mut best = 0;
    for (j, &[c, s]) in axes.iter().enumerate() {
        let (mut x, mut y, mut r, mut b) = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for (dy, &(lo, hi)) in rows.iter().enumerate() {
            if lo > hi {
                continue;
            }
            let py = (frame.y + dy) as f64;
            for px in [lo as f64, hi as f64] {
                let u = px * c + py * s;
                let v = py * c - px * s;
                x = x.min(u);
                r = r.max(u);
                y = y.min(v);
                b = b.max(v);
            }
        }
        let area = (r - x + 1.) * (b - y + 1.);
        if area < smallest {
            smallest = area;
            best = j;
        }
    }
    Some(best)
}

pub fn paper(w: usize, src: &[u8], clean: &[u8], boxes: &[u32]) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let (cells, tail) = boxes.as_chunks::<4>();
    if !tail.is_empty() || cells.is_empty() {
        return None;
    }
    let mut budget = pair.art.pixels.len() * 8;
    for words in cells {
        let b = Rect::read(words)?;
        if !b.inside(w, pair.art.height) {
            return None;
        }
        budget = budget.checked_sub(b.pixels()?)?;
        if b.w <= 8 || b.h <= 8 {
            return Some(0);
        }
        let (mut before, mut after, mut shared, mut removed) = (0., 0., 0., 0usize);
        for y in b.y + 4..b.y + b.h - 4 {
            for x in b.x + 4..b.x + b.w - 4 {
                let i = y * w + x;
                let a = detail::<1>(pair.art.pixels, i, w).1.abs();
                let c = detail::<1>(pair.paper, i, w).1.abs();
                before += a;
                after += c;
                shared += a.min(c);
                if pair.paper[i][1].saturating_sub(pair.art.pixels[i][1]) > 48 {
                    removed += 1;
                }
            }
        }
        if after < before * 0.95
            || shared <= before * 0.57
            || removed as f64 <= b.pixels()? as f64 * 0.02
        {
            return Some(0);
        }
    }
    Some(1)
}

pub fn interior(
    w: usize,
    src: &[u8],
    indices: &[u32],
    a: &mut [f64],
    b: &mut [f64],
    power: &mut [f64],
) -> Option<usize> {
    let img = Image::new(w, src)?;
    let h = img.height;
    if a.len() != w + h
        || b.len() != a.len()
        || power.len() != 1
        || indices.len() > img.pixels.len()
        || indices.iter().any(|&idx| idx as usize >= img.pixels.len())
    {
        return None;
    }
    let mut strength = 0.;
    for &idx in indices {
        let i = idx as usize;
        let (x, y) = (i % w, i / w);
        if x < 2 || x + 2 >= w || y < 2 || y + 2 >= h {
            continue;
        }
        let d = detail::<0>(img.pixels, i, w).1;
        a[x + y] += d;
        b[x + h - y] += d;
        strength += d.abs();
    }
    power[0] = strength;
    Some(1)
}
