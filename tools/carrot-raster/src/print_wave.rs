//! Measure diagonal print frequencies and isolate the foreground lettering.
//! Keep the oscillator coefficients and final phase conversion in the host:
//! the same screen is used for both the source and the model-generated layer.
use crate::{
    letter_grid::interiors,
    rgba::{Image, Pair},
    screen_sample::detail_row,
    sound_contour::{
        depth,
        rows::{binary_spans, pairing::Contour},
    },
    sound_separation::neutral_prefix,
};

pub fn harmonics(
    w: usize,
    a: &[f64],
    b: &[f64],
    rotations: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let (list, tail) = rotations.as_chunks::<2>();
    if w == 0
        || w > 131070
        || a.len() != w
        || b.len() != w
        || list.is_empty()
        || list.len() > 512
        || !tail.is_empty()
        || out.len() != 4 * list.len()
    {
        return None;
    }
    // Run independent frequencies together so each input pair is loaded
    // once per batch. Each oscillator and sum remains in sample order.
    const BATCH: usize = 4;
    for (dest, angles) in out
        .as_chunks_mut::<4>()
        .0
        .chunks_mut(BATCH)
        .zip(list.chunks(BATCH))
    {
        let [mut u, mut v] = [[0.; BATCH]; 2];
        for (i, &[x, y]) in angles.iter().enumerate() {
            u[i] = x;
            v[i] = y;
        }
        let (mut c, mut s) = ([1.; BATCH], [0.; BATCH]);
        let [mut a0, mut a1, mut b0, mut b1] = [[0.; BATCH]; 4];
        for (&first, &second) in a.iter().zip(b) {
            for i in 0..BATCH {
                let (cos, sin) = (c[i], s[i]);
                a0[i] += first * cos;
                a1[i] += first * sin;
                b0[i] += second * cos;
                b1[i] += second * sin;
                c[i] = cos * u[i] - sin * v[i];
                s[i] = sin * u[i] + cos * v[i];
            }
        }
        for (i, row) in dest.iter_mut().enumerate() {
            *row = [a0[i], a1[i], b0[i], b1[i]];
        }
    }
    Some(1)
}

pub fn generated(w: usize, guide: &[u8], raw: &[u8]) -> Option<usize> {
    let image = Image::new(w, raw)?;
    let hint = Image::new(w, guide)?;
    if image.height != hint.height || w < 2 {
        return None;
    }
    let n = image.pixels.len() as f64;
    let mut chroma = 0;
    for p in image.pixels {
        if Pair::chroma(p) > 60 {
            chroma += 1;
            if f64::from(chroma) > n * 0.002 {
                return Some(0);
            }
        }
    }
    let mask: Vec<_> = hint.pixels.iter().map(|p| 255 - p[1]).collect();
    let distance = depth(&mask, w, true)?;
    let min = (w.min(image.height) as f64 * 0.015).max(3.) * 12.;
    let (mut area, mut bright, mut dark, mut variation) = (0., 0., 0., 0.);
    for (i, &d) in distance.iter().enumerate() {
        if f64::from(d) < min {
            continue;
        }
        let v = image.pixels[i][1];
        let adjacent = if i % w == w - 1 { i - 1 } else { i + 1 };
        area += 1.;
        bright += f64::from(v > 190);
        dark += f64::from(v < 125);
        variation += f64::from(v.abs_diff(image.pixels[adjacent][1]));
    }
    Some(usize::from(
        area >= n * 0.02 && bright >= area * 0.4 && dark >= area * 0.035 && variation >= area * 20.,
    ))
}

impl Pair<'_> {
    fn outline(&self, mask: &mut [u8]) -> bool {
        let n = mask.len();
        let valid = neutral_prefix(self.art);
        let mut removed = 0;
        for ((p, paper), bit) in self.art.pixels[..valid].iter().zip(self.paper).zip(mask) {
            *bit = u8::from(p[1] < 132);
            removed += u32::from((p[1] < 120) & (paper[1].saturating_sub(p[1]) > 45));
        }
        valid == n && f64::from(removed) >= n as f64 * 0.048
    }
}

fn within(value: usize, limit: usize) -> bool {
    let q = value as f64;
    q >= limit as f64 * 0.08 && q <= limit as f64 * 0.93
}

fn body(pair: &Pair<'_>, bits: &mut [u8], shell: &mut [u8]) -> Option<Option<[usize; 4]>> {
    let (w, h) = (pair.art.width, pair.art.height);
    let n = bits.len() as f64;
    if !pair.outline(bits) {
        return Some(None);
    }
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
    shell.fill(0);
    interiors(
        bits,
        w,
        100.max((n * 0.004).ceil() as usize),
        |part, runs| {
            if !within(part.width(), w) || !within(part.height(), h) {
                return;
            }
            x0 = x0.min(part.left);
            y0 = y0.min(part.top);
            x1 = x1.max(part.right);
            y1 = y1.max(part.bottom);
            for run in runs {
                shell[run.range()].fill(255);
            }
        },
    )?;
    if x1 <= x0 || (((x1 - x0) * (y1 - y0)) as f64) < n * 0.125 {
        return Some(None);
    }
    if let Some(shape) = Contour::read(shell, w, 1) {
        for (p, &v) in bits.iter_mut().zip(shell.iter()) {
            *p = v.max(1);
        }
        shape.fill_counters(shell, 255);
        return Some(Some([x0, y0, x1, y1]));
    }
    // The first component scan has consumed bits. Reuse both outputs as
    // scratch for the paper scan instead of allocating two more planes.
    for (pixel, line) in bits.iter_mut().zip(shell.iter_mut()) {
        *pixel = (*line).max(1);
        *line = u8::from(*line == 0);
    }
    interiors(shell, w, 1, |_, runs| {
        for run in runs {
            bits[run.range()].fill(2);
        }
    })?;
    // A white counter is background (1) in the stroke-width input but
    // solid (255) in the distance and pitch input.
    for (pixel, line) in bits.iter_mut().zip(shell) {
        *line = u8::from(*pixel != 1) * 255;
        *pixel = if *pixel == 255 { 255 } else { 1 };
    }
    Some(Some([x0, y0, x1, y1]))
}

pub fn project(
    w: usize,
    src: &[u8],
    clean: &[u8],
    mask: &mut [u8],
    shell: &mut [u8],
    out: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let h = pair.art.height;
    if mask.len() != w * h || shell.len() != w * h || out.len() != 5 + 2 * (w + h) {
        return None;
    }
    let Some([x0, y0, x1, y1]) = body(&pair, mask, shell)? else {
        return Some(0);
    };
    let r = 2.max(w.min(h) / 80);
    if r * 2 >= w || r * 2 >= h {
        return Some(0);
    }
    out.fill(0.);
    let (measure, axes) = out.split_at_mut(5);
    let (a, b) = axes.split_at_mut(w + h);
    let (mut total, mut inner) = (0u64, 0u64);
    let (mut count, mut dark, mut changed) = (0u32, 0u32, 0u32);
    let left = x0.max(r);
    let len = x1.min(w - r).saturating_sub(left);
    if len == 0 {
        return Some(0);
    }
    for y in y0.max(r)..y1.min(h - r) {
        let start = y * w + left;
        // Unprinted intervals contribute only to the total detail. Keep
        // the two diagonal additions in their original raster order.
        binary_spans(&shell[start..start + len], |lo, hi, inside| {
            let x = left + lo;
            let offset = start + lo;
            let row = detail_row::<1>(pair.art, offset, hi - lo, r);
            if !inside {
                total += row
                    .map(|(_, delta, _)| u64::from(delta.unsigned_abs()))
                    .sum::<u64>();
                return;
            }
            count += (hi - lo) as u32;
            let axes = a[x + y..].iter_mut().zip(&mut b[x + h - y..]);
            let mut strength = 0u64;
            for (((shade, quarter, _), clean), (up, down)) in
                row.zip(&pair.paper[offset..]).zip(axes)
            {
                strength += u64::from(quarter.unsigned_abs());
                let detail = f64::from(quarter) * 0.25;
                *up += detail;
                *down += detail;
                dark += u32::from(shade < 120);
                changed += u32::from((shade < 120) & (clean[1].saturating_sub(shade) > 45));
            }
            total += strength;
            inner += strength;
        });
    }
    let [total, inner] = [total, inner].map(|v| v as f64 * 0.25);
    let [count, dark, changed] = [count, dark, changed].map(f64::from);
    if count < (w * h) as f64 * 0.125
        || inner < total * 0.59
        || inner < count * 5.
        || changed < dark * 0.65
    {
        return Some(0);
    }
    measure.copy_from_slice(&[x0 as f64, y0 as f64, x1 as f64, y1 as f64, inner * 1.5]);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::harmonics;

    #[test]
    fn batched_harmonics_preserve_scalar_sample_order_and_short_tails() {
        let a = [0., -1., 4.25, 300., -190., 30., 0.0625, 1.];
        let b = [1., 8., -2.75, -3., 920., 0.5, -4., 8.];
        let rotations = (1..=7)
            .flat_map(|i| {
                let t = f64::from(i) * 0.30;
                [t.cos(), t.sin()]
            })
            .collect::<Vec<_>>();
        let mut expected = Vec::new();
        for &[u, v] in rotations.as_chunks::<2>().0 {
            let (mut c, mut s) = (1., 0.);
            let mut sums = [0.; 4];
            for (x, y) in a.into_iter().zip(b) {
                sums[0] += x * c;
                sums[1] += x * s;
                sums[2] += y * c;
                sums[3] += y * s;
                (c, s) = (c * u - s * v, s * u + c * v);
            }
            expected.extend(sums);
            let mut out = vec![f64::NAN; expected.len()];
            let angles = &rotations[..expected.len() / 2];
            assert_eq!(harmonics(a.len(), &a, &b, angles, &mut out), Some(1));
            assert_eq!(out, expected);
        }
    }
}
