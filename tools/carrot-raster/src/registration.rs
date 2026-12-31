//! Registration for generated typesetting crops. Fit only on preserved
//! background. The host retains the final acceptance and permission policy.
//! Coordinates and error sums are doubles even though the images are f32.
use crate::{Rect, windows::Interpolation};
pub(crate) mod report;

#[derive(Clone, Copy, Default, PartialEq)]
struct Offset {
    dx: f64,
    dy: f64,
}

#[derive(Clone, Copy)]
struct Transform {
    shift: Offset,
    scale: f64,
}

const IDENTITY: Transform = Transform {
    shift: Offset { dx: 0., dy: 0. },
    scale: 1.,
};

struct Sample {
    x: f64,
    y: f64,
    value: f64,
    weight: f64,
}

#[derive(Clone, Copy)]
struct Size {
    w: usize,
    h: usize,
}

impl Size {
    fn read(n: usize, width: usize, rect: Rect) -> Option<Self> {
        if n == 0 || n > 4_000_000 || width < 5 || !n.is_multiple_of(width) {
            return None;
        }
        let h = n / width;
        if h < 5 || !rect.inside(width, h) {
            return None;
        }
        Some(Self { w: width, h })
    }

    fn map(self, x: f64, y: f64, t: Transform) -> (f64, f64) {
        let cx = (self.w - 1) as f64 / 2.;
        let cy = (self.h - 1) as f64 / 2.;
        (
            (x - cx) * t.scale + cx + t.shift.dx,
            (y - cy) * t.scale + cy + t.shift.dy,
        )
    }

    fn covers(self, t: Transform, r: Rect) -> bool {
        let (x0, y0) = self.map(r.x as f64, r.y as f64, t);
        let (x1, y1) = self.map((r.x + r.w - 1) as f64, (r.y + r.h - 1) as f64, t);
        x0 >= 0. && y0 >= 0. && x1 < self.w as f64 && y1 < self.h as f64
    }

    fn lattice(self) -> (usize, usize, usize) {
        let step = 24.max(((self.w * self.h) as f64 / 256.).sqrt().ceil() as usize);
        (
            step,
            (self.w - 1).div_ceil(step) + 1,
            (self.h - 1).div_ceil(step) + 1,
        )
    }
}

struct Gray {
    data: Vec<f32>,
    size: Size,
}

impl Gray {
    fn smooth(src: &[f32], size: Size) -> Self {
        let Size { w, h } = size;
        let mut data = src.to_vec();
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let p = y * w + x;
                let mut value = 0.;
                for (i, weight) in [(p - w, 1.), (p, 2.), (p + w, 1.)] {
                    value += f64::from(src[i - 1]) * weight;
                    value += f64::from(src[i]) * 2. * weight;
                    value += f64::from(src[i + 1]) * weight;
                }
                data[p] = (value / 16.) as f32;
            }
        }
        Self { data, size }
    }

    #[inline]
    fn sample(&self, x: f64, y: f64) -> f64 {
        let Size { w, h } = self.size;
        if x < 0. || y < 0. || x > (w - 1) as f64 || y > (h - 1) as f64 {
            return 0.5;
        }
        // Coordinates are already nonnegative and below four million.
        // Truncation equals floor here, including the outermost centre.
        let left = x as u32;
        let top = y as u32;
        let fx = x - f64::from(left);
        let fy = y - f64::from(top);
        let first = top as usize * w + left as usize;
        if fx == 0. && fy == 0. {
            return f64::from(self.data[first]);
        }
        let dx = usize::from(left as usize + 1 < w);
        let dy = if top as usize + 1 < h { w } else { 0 };
        let row =
            |i: usize| f64::from(self.data[i]) * (1. - fx) + f64::from(self.data[i + dx]) * fx;
        row(first) * (1. - fy) + row(first + dy) * fy
    }

    fn point(&self, x: usize, y: usize) -> Sample {
        let w = self.size.w;
        let i = y * w + x;
        let at = |p: usize| f64::from(self.data[p]);
        let gradient = (at(i + 1) - at(i - 1)).abs() + (at(i + w) - at(i - w)).abs();
        Sample {
            x: x as f64,
            y: y as f64,
            value: at(i),
            weight: 1. + 6. * gradient.min(1.),
        }
    }

    fn context(&self, erase: Rect, permission: Option<&[u8]>) -> Vec<Sample> {
        let Size { w, h } = self.size;
        let step = ((w * h) as f64 / 6000.).sqrt().ceil() as usize;
        let mut result = Vec::with_capacity(w.div_ceil(step) * h.div_ceil(step));
        for y in (2..h - 2).step_by(step) {
            for x in (2..w - 2).step_by(step) {
                let blocked = match permission {
                    Some(allowed) => {
                        let left = x.saturating_sub(4);
                        let right = (x + 5).min(w);
                        (y.saturating_sub(4)..(y + 5).min(h)).any(|v| {
                            allowed[v * w + left..v * w + right]
                                .iter()
                                .any(|&bit| bit != 0)
                        })
                    }
                    None => {
                        x + 4 >= erase.x
                            && x < erase.x + erase.w + 4
                            && y + 4 >= erase.y
                            && y < erase.y + erase.h + 4
                    }
                };
                if !blocked {
                    result.push(self.point(x, y));
                }
            }
        }
        result
    }

    fn search(&self, points: &[Sample], erase: Rect) -> Transform {
        let weight = points.iter().map(|p| p.weight).sum::<f64>();
        if weight == 0. {
            return IDENTITY;
        }
        let score = |t: Transform, limit: f64| {
            let mut error = 0.;
            for (i, p) in points.iter().enumerate() {
                let (x, y) = self.size.map(p.x, p.y, t);
                error += p.weight * (self.sample(x, y) - p.value).abs();
                if i & 31 == 31 && error / weight >= limit {
                    return limit;
                }
            }
            error / weight
        };
        let mut best = IDENTITY;
        let mut error = score(best, f64::INFINITY);
        for (step, radius) in [(2., 5), (0.5, 3), (0.125, 3)] {
            if error == 0. {
                break;
            }
            let origin = best;
            for scale in -2..=2 {
                for y in -radius..=radius {
                    for x in -radius..=radius {
                        let t = Transform {
                            shift: Offset {
                                dx: origin.shift.dx + f64::from(x) * step,
                                dy: origin.shift.dy + f64::from(y) * step,
                            },
                            scale: origin.scale + f64::from(scale) * step * 0.01,
                        };
                        if !self.size.covers(t, erase) {
                            continue;
                        }
                        let next = score(t, error);
                        if next < error {
                            best = t;
                            error = next;
                        }
                    }
                }
            }
        }
        best
    }

    fn seam_context(&self, permission: &[u8], cx: usize, cy: usize) -> Vec<Sample> {
        let Size { w, h } = self.size;
        let mut samples = Vec::new();
        let mut masked = false;
        for y in (2.max(cy.saturating_sub(16))..=(cy + 16).min(h - 3)).step_by(2) {
            for x in (2.max(cx.saturating_sub(16))..=(cx + 16).min(w - 3)).step_by(2) {
                let i = y * w + x;
                if permission[i] != 0 {
                    masked = true;
                    continue;
                }
                if permission[i - 1] | permission[i + 1] | permission[i - w] | permission[i + w]
                    != 0
                {
                    continue;
                }
                samples.push(self.point(x, y));
            }
        }
        if !masked || samples.len() < 48 {
            samples.clear();
        }
        samples
    }

    fn seam(&self, mut samples: Vec<Sample>, transform: Transform) -> Option<Offset> {
        let min = samples
            .iter()
            .map(|s| s.value)
            .fold(f64::INFINITY, f64::min);
        let max = samples
            .iter()
            .map(|s| s.value)
            .fold(f64::NEG_INFINITY, f64::max);
        if samples.is_empty() || max - min < 0.25 {
            return None;
        }
        let mut weights = 0.;
        for p in &mut samples {
            (p.x, p.y) = self.size.map(p.x, p.y, transform);
            weights += p.weight;
        }
        let score = |d: Offset, limit: f64| {
            let penalty = 0.0004 * (d.dx * d.dx + d.dy * d.dy);
            if penalty >= limit {
                return limit;
            }
            let mut total = 0.;
            for (i, p) in samples.iter().enumerate() {
                total += p.weight * (self.sample(p.x + d.dx, p.y + d.dy) - p.value).abs();
                // All remaining errors are nonnegative. Preserve the
                // normalization and tie order used by the complete search.
                if i & 15 == 15 && total / weights + penalty >= limit {
                    return limit;
                }
            }
            total / weights + penalty
        };
        let zero = Offset::default();
        let before = score(zero, f64::INFINITY);
        if before < 0.005 {
            return Some(zero);
        }
        let mut best = zero;
        let mut error = before;
        for (step, radius) in [(1., 6), (0.25, 3)] {
            let origin = best;
            for y in -radius..=radius {
                for x in -radius..=radius {
                    let d = Offset {
                        dx: origin.dx + f64::from(x) * step,
                        dy: origin.dy + f64::from(y) * step,
                    };
                    if d.dx * d.dx + d.dy * d.dy > 36. {
                        continue;
                    }
                    let e = score(d, error);
                    if e < error {
                        best = d;
                        error = e;
                    }
                }
            }
        }
        if error < before * 0.8 && before - error > 0.003 {
            Some(best)
        } else if before < 0.015 {
            Some(zero)
        } else {
            None
        }
    }
}

/// First six output values are dx, dy, scale, seam spacing, columns, rows.
/// Zero spacing means a global fit only. Otherwise each seam occupies two
/// doubles with a NaN pair for an unavailable local measurement.
pub fn fit_registration(
    source: &[f32],
    generated: &[f32],
    width: usize,
    erase: Rect,
    permission: Option<&[u8]>,
    out: &mut [f64],
) -> bool {
    let Some(size) = Size::read(source.len(), width, erase) else {
        return false;
    };
    if generated.len() != source.len()
        || permission.is_some_and(|s| s.len() != source.len())
        || source.iter().chain(generated).any(|p| !p.is_finite())
    {
        return false;
    }
    fit_finite(source, generated, size, erase, permission, out)
}

// The byte-based report already validated the shapes and computed finite
// luminance planes. Only the standalone floating-point API needs a scan.
fn fit_finite(
    source: &[f32],
    generated: &[f32],
    size: Size,
    erase: Rect,
    permission: Option<&[u8]>,
    out: &mut [f64],
) -> bool {
    let (spacing, columns, rows) = size.lattice();
    if out.len() < 6 || (permission.is_some() && out.len() != 6 + 2 * columns * rows) {
        return false;
    }
    let image = Gray::smooth(source, size);
    let candidate = Gray::smooth(generated, size);
    let transform = candidate.search(&image.context(erase, permission), erase);
    out[..6].copy_from_slice(&[
        transform.shift.dx,
        transform.shift.dy,
        transform.scale,
        0.,
        0.,
        0.,
    ]);
    if let Some(allowed) = permission {
        let mut moved = false;
        for row in 0..rows {
            for col in 0..columns {
                let index = 6 + 2 * (row * columns + col);
                let points = image.seam_context(allowed, col * spacing, row * spacing);
                match candidate.seam(points, transform) {
                    None => out[index..index + 2].fill(f64::NAN),
                    Some(d) => {
                        moved |= d != Offset::default();
                        out[index] = d.dx;
                        out[index + 1] = d.dy;
                    }
                }
            }
        }
        if moved {
            out[3..6].copy_from_slice(&[spacing as f64, columns as f64, rows as f64]);
        }
    }
    true
}

struct Warp<'a> {
    global: Transform,
    size: Size,
    spacing: usize,
    columns: usize,
    rows: usize,
    offsets: &'a [[f64; 2]],
}

impl<'a> Warp<'a> {
    fn read(size: Size, plan: &'a [f64]) -> Option<Self> {
        let (&[dx, dy, scale, step, cols, lines], tail) = plan.split_at_checked(6)? else {
            return None;
        };
        let (offsets, extra) = tail.as_chunks::<2>();
        if !dx.is_finite()
            || !dy.is_finite()
            || !scale.is_finite()
            || scale <= 0.
            || !extra.is_empty()
        {
            return None;
        }
        let global = Transform {
            shift: Offset { dx, dy },
            scale,
        };
        let (spacing, columns, rows) = size.lattice();
        if step == 0. && cols == 0. && lines == 0. && offsets.is_empty() {
            return Some(Self {
                global,
                size,
                spacing: 0,
                columns: 0,
                rows: 0,
                offsets,
            });
        }
        if step != spacing as f64
            || cols != columns as f64
            || lines != rows as f64
            || offsets.len() != columns * rows
            || offsets
                .iter()
                .any(|&[x, y]| !(x.is_finite() && y.is_finite() || x.is_nan() && y.is_nan()))
        {
            return None;
        }
        Some(Self {
            global,
            size,
            spacing,
            columns,
            rows,
            offsets,
        })
    }

    // A local deformation is interpolated only from the four surrounding
    // knots. With an identity global transform and a flat cell the whole
    // original sample is an exact copy, including the alpha channel.
    fn moving_columns(&self, y: usize, erase: Rect) -> std::ops::Range<usize> {
        if self.spacing == 0 {
            return 0..0;
        }
        let row = (y / self.spacing).min(self.rows - 2);
        let mut start = erase.x + erase.w;
        let mut end = erase.x;
        for line in [row, row + 1] {
            let offset = line * self.columns;
            for (col, &[dx, dy]) in self.offsets[offset..offset + self.columns]
                .iter()
                .enumerate()
            {
                if dx.is_nan() || (dx == 0. && dy == 0.) {
                    continue;
                }
                start = start.min(col.saturating_sub(1) * self.spacing);
                end = end.max((col + 1) * self.spacing + 1);
            }
        }
        start.max(erase.x)..end.min(erase.x + erase.w)
    }

    fn position(&self, x: usize, y: usize) -> (f64, f64) {
        let (mut u, mut v) = self.size.map(x as f64, y as f64, self.global);
        if !self.offsets.is_empty() {
            let col = (x / self.spacing).min(self.columns - 2);
            let row = (y / self.spacing).min(self.rows - 2);
            let fx = (x as f64 / self.spacing as f64 - col as f64).clamp(0., 1.);
            let fy = (y as f64 / self.spacing as f64 - row as f64).clamp(0., 1.);
            let (mut dx, mut dy, mut total) = (0., 0., 0_f64);
            for i in 0..4 {
                let right = i % 2;
                let bottom = i / 2;
                let [a, b] = self.offsets[(row + bottom) * self.columns + col + right];
                if a.is_nan() {
                    continue;
                }
                let weight = (if right == 1 { fx } else { 1. - fx })
                    * (if bottom == 1 { fy } else { 1. - fy });
                dx += a * weight;
                dy += b * weight;
                total += weight;
            }
            u += dx / total.max(0.25);
            v += dy / total.max(0.25);
        }
        (
            u.clamp(0., (self.size.w - 1) as f64),
            v.clamp(0., (self.size.h - 1) as f64),
        )
    }
}

pub struct RegisteredPatch<'a> {
    pub source: &'a [u8],
    pub width: usize,
    pub erase: Rect,
    pub target: Rect,
    pub stride: usize,
    pub warp: &'a [f64],
    pub permission: Option<&'a [u8]>,
    pub opacity: Option<&'a [f64]>,
}

/// Check source and destination footprints before touching the base image.
/// The permission plane remains authoritative even at transformed edges.
pub fn composite_registered(base: &mut [u8], patch: RegisteredPatch<'_>) -> bool {
    let RegisteredPatch {
        source,
        width,
        erase,
        target,
        stride,
        warp,
        permission,
        opacity,
    } = patch;
    let n = source.len() / 4;
    let Some(size) = Size::read(n, width, erase) else {
        return false;
    };
    if !source.len().is_multiple_of(4)
        || !base.len().is_multiple_of(4)
        || stride == 0
        || !(base.len() / 4).is_multiple_of(stride)
        || !target.inside(stride, base.len() / 4 / stride)
        || target.w != erase.w
        || target.h != erase.h
        || permission.is_some_and(|m| m.len() != n)
        || opacity.is_some_and(|m| m.len() != n || m.iter().any(|v| !(0.0..=1.0).contains(v)))
    {
        return false;
    }
    let Some(warp) = Warp::read(size, warp) else {
        return false;
    };
    let copy = permission.is_none()
        && opacity.is_none()
        && warp.global.scale == 1.
        && warp.global.shift == Offset::default();
    for (row, y) in erase.rows().enumerate() {
        let start = (target.y + row) * stride + target.x;
        let range = if copy {
            let first = y * width + erase.x;
            base[start * 4..(start + erase.w) * 4]
                .copy_from_slice(&source[first * 4..(first + erase.w) * 4]);
            warp.moving_columns(y, erase)
        } else {
            erase.x..erase.x + erase.w
        };
        for x in range {
            let col = x - erase.x;
            let i = y * width + x;
            if permission.is_some_and(|m| m[i] == 0) {
                continue;
            }
            let alpha = opacity.map_or(1., |m| m[i]);
            let (u, v) = warp.position(x, y);
            let a = Interpolation::at(u, width);
            let b = Interpolation::at(v, size.h);
            let dst = (start + col) * 4;
            for (c, value) in base[dst..dst + 4].iter_mut().enumerate() {
                let channel = |y: usize| {
                    let at = |x: usize| f64::from(source[4 * (y * width + x) + c]);
                    at(a.before) * (1. - a.fraction) + at(a.after) * a.fraction
                };
                let sample = channel(b.before) * (1. - b.fraction) + channel(b.after) * b.fraction;
                *value = (sample * alpha + f64::from(*value) * (1. - alpha)).round() as u8;
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sample_preserves_bilinear_rounding_at_integer_and_fractional_borders() {
        let (w, h) = (31, 17);
        let data = (0..w * h)
            .map(|i| ((i * 2917) % 256) as f32 / 255.)
            .collect();
        let g = Gray {
            data,
            size: Size { w, h },
        };
        for i in 0..=(w - 1) * 5 {
            for j in 0..=(h - 1) * 7 {
                let x = i as f64 / 5.;
                let y = j as f64 / 7.;
                let u = Interpolation::at(x, w);
                let v = Interpolation::at(y, h);
                let expected = u.sample(&g.data[v.before * w..]) * (1. - v.fraction)
                    + u.sample(&g.data[v.after * w..]) * v.fraction;
                assert_eq!(g.sample(x, y), expected);
            }
        }
        for (x, y) in [(-0.1, 0.), (0., -0.1), (30.1, 16.), (30., 16.1)] {
            assert_eq!(g.sample(x, y), 0.5);
        }
    }

    #[test]
    fn invalid_input_is_never_treated_as_an_integer_pixel_match() {
        let mut candidate = [0f32; 25];
        let mut transform = [123.; 6];
        for bad in [f32::INFINITY, f32::NAN] {
            candidate[11] = bad;
            let erase = Rect {
                x: 1,
                y: 1,
                w: 2,
                h: 2,
            };
            assert!(!fit_registration(
                &[0.; 25],
                &candidate,
                5,
                erase,
                None,
                &mut transform
            ));
            assert_eq!(transform, [123.; 6]);
        }
    }

    #[test]
    fn identical_crops_remain_unshifted_with_or_without_a_permission_mask() {
        let raster: Vec<f32> = (0..80 * 63).map(|i| (i * 31 % 90) as f32 / 89.).collect();
        let erase = Rect {
            x: 8,
            y: 9,
            w: 44,
            h: 35,
        };
        let mut mask = vec![0; 80 * 63];
        for y in erase.rows() {
            mask[y * 80 + 8..y * 80 + 52].fill(1);
        }
        let mut out = vec![1.; 6 + 5 * 4 * 2];
        for permission in [None, Some(mask.as_slice())] {
            assert!(fit_registration(
                &raster, &raster, 80, erase, permission, &mut out
            ));
            assert_eq!(&out[..6], &[0., 0., 1., 0., 0., 0.]);
        }
        assert!(!fit_registration(
            &raster,
            &raster,
            80,
            erase,
            Some(&mask),
            &mut out[..6]
        ));
    }

    #[test]
    fn preserves_unpermitted_pixels_and_invalid_inputs() {
        let output = Rect {
            x: 6,
            y: 6,
            w: 10,
            h: 10,
        };
        let make = |opacity| RegisteredPatch {
            source: &[200; 1024],
            width: 16,
            erase: Rect {
                x: 2,
                y: 2,
                w: 10,
                h: 10,
            },
            target: output,
            stride: 24,
            warp: &[0., 0., 1., 0., 0., 0.],
            permission: None,
            opacity: Some(opacity),
        };
        let mut base = vec![47; 24 * 24 * 4];
        let mut weights = [0.5; 256];
        weights[32 + 2] = 0.;
        assert!(composite_registered(&mut base, make(&weights)));
        assert_eq!(base[4 * (6 * 24 + 6)], 47);
        assert_eq!(base[4 * (6 * 24 + 7)], 124);
        assert_eq!(base[4 * (16 * 24 + 6)], 47);
        let prior = base.clone();
        let mut invalid = make(&weights);
        invalid.permission = Some(&[1; 17]);
        assert!(!composite_registered(&mut base, invalid));
        assert_eq!(prior, base);
    }
    #[test]
    fn sparse_local_warp_keeps_untouched_cells_and_partial_rows_exact() {
        let size = Size { w: 97, h: 79 };
        let (step, cols, rows) = size.lattice();
        let source: Vec<_> = (0..size.w * size.h * 4)
            .map(|i| ((i * 13) ^ (i >> 5)) as u8)
            .collect();
        let mut plan = vec![0., 0., 1., step as f64, cols as f64, rows as f64];
        plan.resize(6 + 2 * cols * rows, f64::NAN);
        let all = vec![1; size.w * size.h];
        let mut baseline = vec![53; 125 * 98 * 4];
        let stride = 125;
        for &(x, y) in &[(0, 0), (1, 1), (cols - 1, rows - 1), (cols - 2, rows - 1)] {
            let index = 6 + 2 * (y * cols + x);
            plan[6..].fill(f64::NAN);
            plan[index] = 0.625;
            plan[index + 1] = -0.375;
            for erase in [
                Rect {
                    x: 0,
                    y: 0,
                    w: size.w,
                    h: size.h,
                },
                Rect {
                    x: 9,
                    y: 4,
                    w: 61,
                    h: 64,
                },
            ] {
                let target = Rect {
                    x: 11,
                    y: 14,
                    ..erase
                };
                let patch = |permission| RegisteredPatch {
                    width: size.w,
                    source: &source,
                    erase,
                    target,
                    stride,
                    warp: &plan,
                    permission,
                    opacity: None,
                };
                baseline.fill(53);
                let mut fast = baseline.clone();
                // A permission bitmap forces every pixel to go through
                // the full bilinear calculation, even at identity.
                assert!(composite_registered(&mut baseline, patch(Some(&all))));
                assert!(composite_registered(&mut fast, patch(None)));
                assert_eq!(baseline, fast);
            }
        }
    }
}
