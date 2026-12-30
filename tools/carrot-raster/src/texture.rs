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

struct Point {
    i: usize,
    next: usize,
    fraction: f64,
}

fn resample_axis(source: usize, target: usize) -> Vec<Point> {
    (0..target)
        .map(|v| {
            let u = (((v as f64 + 0.5) * source as f64) / target as f64 - 0.5)
                .clamp(0., (source - 1) as f64);
            let i = u as usize;
            Point {
                i,
                next: (i + 1).min(source - 1),
                fraction: u - i as f64,
            }
        })
        .collect()
}

fn isolated_label(crop: &Crop, src: &[i32], stride: usize, out: &mut [f32]) {
    let r = crop.bounds;
    let scale = 48. / r.w.max(r.h) as f64;
    let size = |length: usize| ((length as f64 * scale).round_ties_even() as usize).max(1);
    let (w, h) = (size(r.w), size(r.h));
    let xs = resample_axis(r.w, w);
    let ys = resample_axis(r.h, h);
    let begin = (64 - h) / 2 * 64 + (64 - w) / 2;
    for (y, v) in ys.iter().enumerate() {
        let start = begin + 64 * y;
        for (x, u) in xs.iter().enumerate() {
            let sample = |j: usize| {
                let i = (r.y + j) * stride + r.x;
                let a = f64::from(src[i + u.i] == crop.label);
                let b = f64::from(src[i + u.next] == crop.label);
                a * (1. - u.fraction) + b * u.fraction
            };
            out[start + x] = (sample(v.i) * (1. - v.fraction) + sample(v.next) * v.fraction) as f32;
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
        isolated_label(crop, labels, width, plane);
    }
    true
}

struct Texture<'a> {
    gray: &'a [u8],
    w: usize,
    h: usize,
    lut: [f32; 256],
}

impl Texture<'_> {
    fn at(&self, x: i32, y: i32) -> f32 {
        let (x, y) = (x as usize, y as usize);
        if x >= self.w || y >= self.h {
            return 0.;
        }
        self.lut[self.gray[y * self.w + x] as usize]
    }

    fn sample(&self, fx: i32, fy: i32) -> f32 {
        let x = fx >> 5;
        let y = fy >> 5;
        let dx = f64::from(fx & 31) / 32.;
        let dy = f64::from(fy & 31) / 32.;
        let weight = |v: f32, u: f64, t: f64| (f64::from(v) * u * t) as f32;
        let total = weight(self.at(x, y), 1. - dx, 1. - dy)
            + weight(self.at(x + 1, y), dx, 1. - dy)
            + weight(self.at(x, y + 1), 1. - dx, dy)
            + weight(self.at(x + 1, y + 1), dx, dy);
        (total * 255.).round_ties_even() / 255.
    }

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
        for (y, row) in out.as_chunks_mut::<96>().0.iter_mut().enumerate() {
            let fy = (fixed(y as f64 / scale - ty / scale) + 16) as i32 >> 5;
            for (v, &fx) in row.iter_mut().zip(&xs) {
                *v = self.sample(fx, fy);
            }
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
        src.raster(c.bounds, ratio, plane);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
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
