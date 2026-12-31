//! Rasterization of the expression and texture supports. The expression
//! contract isolates one label per cell. Texture keeps all adjacent ink.
use crate::{Rect, font_ink::MAX_CROP};

struct Crop {
    bounds: Rect,
    label: i32,
}

fn inventory(n: usize, width: usize, records: &[u32], limit: usize) -> Option<Vec<Crop>> {
    let (entries, extra) = records.as_chunks::<5>();
    if width == 0
        || n == 0
        || n > MAX_CROP
        || !n.is_multiple_of(width)
        || !extra.is_empty()
        || entries.is_empty()
        || entries.len() > limit
    {
        return None;
    }
    entries
        .iter()
        .map(|&[x, y, w, h, label]| {
            let bounds = Rect {
                x: x as usize,
                y: y as usize,
                w: w as usize,
                h: h as usize,
            };
            if label == 0 || label > i32::MAX as u32 || !bounds.inside(width, n / width) {
                return None;
            }
            Some(Crop {
                bounds,
                label: label as i32,
            })
        })
        .collect()
}

// Both recipes visit adjacent source rows. Cache their horizontal
// projections in two slots, indexed by row parity. Downscales can skip
// arbitrary rows, while an upscale often reuses both at the next output.
fn adjacent<T>(
    slots: &mut [(i32, T); 2],
    y: i32,
    mut project: impl FnMut(i32, &mut T),
) -> (&T, &T) {
    let [a, b] = slots;
    let (first, second) = if y & 1 == 0 { (a, b) } else { (b, a) };
    if first.0 != y {
        project(y, &mut first.1);
        first.0 = y;
    }
    if second.0 != y + 1 {
        project(y + 1, &mut second.1);
        second.0 = y + 1;
    }
    (&first.1, &second.1)
}

#[derive(Clone, Copy, Default)]
struct Point {
    i: usize,
    next: usize,
    fraction: f64,
}

fn point(v: usize, source: usize, target: usize) -> Point {
    let u =
        (((v as f64 + 0.5) * source as f64) / target as f64 - 0.5).clamp(0., (source - 1) as f64);
    let i = u as usize;
    Point {
        i,
        next: (i + 1).min(source - 1),
        fraction: u - i as f64,
    }
}

pub(crate) fn isolated_label<T: Copy + Eq>(
    r: Rect,
    label: T,
    src: &[T],
    stride: usize,
    out: &mut [f32],
) {
    let scale = 48. / r.w.max(r.h) as f64;
    let size = |length: usize| ((length as f64 * scale).round_ties_even() as usize).max(1);
    let (w, h) = (size(r.w), size(r.h));
    let mut xs = [Point::default(); 48];
    for (x, position) in xs[..w].iter_mut().enumerate() {
        *position = point(x, r.w, w);
    }
    let mut rows = [(i32::MAX, [0.; 48]); 2];
    let begin = (64 - h) / 2 * 64 + (64 - w) / 2;
    for y in 0..h {
        let v = point(y, r.h, h);
        let (top, bottom) = adjacent(&mut rows, v.i as i32, |line, samples| {
            let start = (r.y + (line as usize).min(r.h - 1)) * stride + r.x;
            let row = &src[start..start + r.w];
            for (sample, u) in samples.iter_mut().zip(&xs[..w]) {
                let a = f64::from(row[u.i] == label);
                let b = f64::from(row[u.next] == label);
                *sample = a * (1. - u.fraction) + b * u.fraction;
            }
        });
        let start = begin + 64 * y;
        for (x, value) in out[start..start + w].iter_mut().enumerate() {
            *value = (top[x] * (1. - v.fraction) + bottom[x] * v.fraction) as f32;
        }
    }
}

/// Component records are [left, top, width, height, label] in selection
/// order. The host owns the eligibility policy and the trained artifact.
pub fn expression_cells(labels: &[i32], width: usize, records: &[u32], out: &mut [f32]) -> bool {
    let Some(crops) = inventory(labels.len(), width, records, 16) else {
        return false;
    };
    if out.len() != crops.len() * 64 * 64 {
        return false;
    }
    out.fill(0.);
    for (crop, plane) in crops.iter().zip(out.as_chunks_mut::<4096>().0) {
        isolated_label(crop.bounds, crop.label, labels, width, plane);
    }
    true
}

struct Texture<'a> {
    gray: &'a [u8],
    w: usize,
    h: usize,
    lut: [f32; 256],
}

// For nonnegative channel values up to 255 the interval starting at
// 2^23 has f32 spacing 1. Addition rounds to the nearest integer, ties
// to even. This lets the entire row use the same arithmetic on CPUs
// without a packed round-to-nearest instruction.
fn quantize(value: f32) -> f32 {
    const UNIT: f32 = (1 << 23) as f32;
    ((value * 255. + UNIT) - UNIT) / 255.
}

#[derive(Clone, Copy)]
struct TextureRow {
    left: [f32; 96],
    right: [f32; 96],
}

impl TextureRow {
    const ZERO: Self = Self {
        left: [0.; 96],
        right: [0.; 96],
    };

    #[inline(always)]
    fn vertical(&self, other: &Self, dx: &[f32; 96], dy: f32, row: &mut [f32; 96]) {
        // Both fractions are multiples of 1/32. A pair of weights is
        // therefore an exact multiple of 1/1024 in f32. The source LUT
        // holds f32 too, so the previous f64 products used at most 34
        // significant bits. Round each term once and keep the add order.
        for (i, pixel) in row.iter_mut().enumerate() {
            let x = dx[i];
            let total = self.left[i] * ((1. - x) * (1. - dy))
                + self.right[i] * (x * (1. - dy))
                + other.left[i] * ((1. - x) * dy)
                + other.right[i] * (x * dy);
            *pixel = quantize(total);
        }
    }
}

impl Texture<'_> {
    fn project(&self, y: i32, xs: &[i32; 96], dst: &mut TextureRow) {
        if y as usize >= self.h {
            *dst = TextureRow::ZERO;
            return;
        }
        let start = y as usize * self.w;
        let line = &self.gray[start..start + self.w];
        let fetch = |x: i32| line.get(x as usize).map_or(0., |&v| self.lut[v as usize]);
        for (i, &fixed) in xs.iter().enumerate() {
            let x = fixed >> 5;
            dst.left[i] = fetch(x);
            dst.right[i] = fetch(x + 1);
        }
    }

    #[inline(always)]
    fn raster(&self, rect: Rect, ratio: f64, out: &mut [f32]) {
        // The original affine's translation is rounded to float32 before
        // inversion. The x axis rounds the two fixed-point parts separately.
        let scale = f64::from(ratio as f32);
        let offset =
            |a: usize, b: usize| f64::from((47.5 - ratio * ((a + b) as f64 / 2. - 0.5)) as f32);
        let tx = offset(rect.x, rect.x + rect.w);
        let ty = offset(rect.y, rect.y + rect.h);
        let fixed = |a: f64| (a * 1024.).round_ties_even() as i64;
        let x_shift = fixed(-tx / scale);
        let xs: [i32; 96] =
            std::array::from_fn(|x| ((fixed(x as f64 / scale) + x_shift + 16) as i32) >> 5);
        let dx = xs.map(|v| (v & 31) as f32 / 32.);
        let mut rows = [(i32::MAX, TextureRow::ZERO); 2];
        for (y, row) in out.as_chunks_mut::<96>().0.iter_mut().enumerate() {
            let fy = (fixed(y as f64 / scale - ty / scale) + 16) as i32 >> 5;
            let (top, bottom) = adjacent(&mut rows, fy >> 5, |line, samples| {
                self.project(line, &xs, samples);
            });
            top.vertical(bottom, &dx, (fy & 31) as f32 / 32., row);
        }
    }
}

/// The 96x96 texture recipe uses PIL grayscale and the median extent of
/// the chosen components. A 256-entry table avoids a full float image.
pub fn texture_cells(
    gray: &[u8],
    width: usize,
    dark: bool,
    records: &[u32],
    out: &mut [f32],
) -> bool {
    let Some(crops) = inventory(gray.len(), width, records, 8) else {
        return false;
    };
    if out.len() != crops.len() * 96 * 96 {
        return false;
    }
    let mut extents: Vec<_> = crops
        .iter()
        .map(|c| c.bounds.w.max(c.bounds.h) as f64)
        .collect();
    let extent = crate::font_ink::median(&mut extents);
    let ratio = 96. / (extent * 2.).max(8.);
    let lut = std::array::from_fn(|c| {
        let ink = 1. - c as f32 / 255.;
        if dark { ink } else { 1. - ink }
    });
    let src = Texture {
        gray,
        w: width,
        h: gray.len() / width,
        lut,
    };
    for (c, plane) in crops.iter().zip(out.as_chunks_mut::<9216>().0) {
        crate::pattern::raster_rows(|| src.raster(c.bounds, ratio, plane));
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_affine_keeps_all_fraction_pairs_and_every_lut_value() {
        for dark in [false, true] {
            let tone = |v: usize| {
                let ink = 1. - (v % 256) as f32 / 255.;
                if dark { ink } else { 1. - ink }
            };
            for level in 0..256 {
                let dx = std::array::from_fn(|i| (i % 32) as f32 / 32.);
                let mut rows = [TextureRow::ZERO; 2];
                for (j, row) in rows.iter_mut().enumerate() {
                    for i in 0..96 {
                        row.left[i] = tone(level + 2 * j * 91 + i / 32);
                        row.right[i] = tone(level + (2 * j + 1) * 91 + i / 32);
                    }
                }
                let [top, bottom] = rows;
                for frac in 0..32 {
                    let dy = f64::from(frac) / 32.;
                    let mut out = [0.; 96];
                    top.vertical(&bottom, &dx, dy as f32, &mut out);
                    for (i, &pixel) in out.iter().enumerate() {
                        let x = f64::from(dx[i]);
                        let sum = (f64::from(top.left[i]) * (1. - x) * (1. - dy)) as f32
                            + (f64::from(top.right[i]) * x * (1. - dy)) as f32
                            + (f64::from(bottom.left[i]) * (1. - x) * dy) as f32
                            + (f64::from(bottom.right[i]) * x * dy) as f32;
                        assert_eq!(pixel.to_bits(), quantize(sum).to_bits());
                    }
                }
            }
        }
    }

    #[test]
    fn quantization_matches_round_even_on_both_sides_of_each_tie() {
        for level in 0..=255 {
            let center = (level as f32 + 0.5) / 255.;
            for value in [
                center.next_down(),
                center,
                center.next_up(),
                level as f32 / 255.,
            ] {
                assert_eq!(quantize(value), (value * 255.).round_ties_even() / 255.);
            }
        }
    }

    #[test]
    fn separates_labels_in_same_bounds() {
        let mut labels = vec![1; 64];
        labels[..32].fill(2);
        let mut out = vec![0.; 4096];
        assert!(expression_cells(&labels, 8, &[0, 0, 8, 8, 2], &mut out));
        assert_eq!(out[18 * 64 + 32], 1.);
        assert_eq!(out[45 * 64 + 32], 0.);
        assert!(!expression_cells(&labels, 8, &[0, 0, 8, 9, 1], &mut out));
        assert!(!expression_cells(
            &labels,
            8,
            &[0, 0, 8, 8, 1],
            &mut out[1..]
        ));
    }
    #[test]
    fn texture_keeps_neighbours_and_outside_is_zero() {
        let mut out = vec![0.; 9216];
        let gray = vec![255; 64];
        assert!(texture_cells(&gray, 8, true, &[2, 2, 4, 4, 3], &mut out));
        assert!(out.iter().all(|&v| v == 0.));
        assert!(texture_cells(&gray, 8, false, &[1, 1, 6, 6, 3], &mut out));
        assert_eq!(out[0], 0.);
        assert_eq!(out[48 * 96 + 48], 1.);
        assert!(!texture_cells(&gray, 8, false, &[], &mut out));
    }
}
