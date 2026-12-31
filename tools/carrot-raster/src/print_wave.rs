//! Measure diagonal print frequencies and isolate the foreground lettering.
//! Keep the oscillator coefficients and final phase conversion in the host:
//! the same screen is used for both the source and the model-generated layer.
use crate::{
    letter_grid::interiors,
    rgba::{Image, Pair},
    sound_contour::depth,
    stroke::enclosed,
};

fn projections(first: &[f64], second: &[f64], rotation: &[f64; 2]) -> [f64; 4] {
    let [a, b] = *rotation;
    let (mut c, mut s) = (1., 0.);
    let mut sum = [0.; 4];
    for (&v, &w) in first.iter().zip(second) {
        sum[0] += v * c;
        sum[1] += v * s;
        sum[2] += w * c;
        sum[3] += w * s;
        (c, s) = (c * a - s * b, s * a + c * b);
    }
    sum
}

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
    for (pair, r) in out.as_chunks_mut::<4>().0.iter_mut().zip(list) {
        *pair = projections(a, b, r);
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
        let mut removed = 0;
        for (i, (p, bit)) in self.art.pixels.iter().zip(mask.iter_mut()).enumerate() {
            if Pair::chroma(p) > 40 {
                return false;
            }
            *bit = u8::from(p[1] < 132);
            if self.erased(i) {
                removed += 1;
            }
        }
        f64::from(removed) >= n as f64 * 0.048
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
    // A visited background pixel is 1 in the stroke-width input, but a
    // closed white counter must be solid in the distance and pitch input.
    let solid = enclosed(shell, w)?;
    for ((pixel, line), inside) in bits.iter_mut().zip(shell).zip(solid) {
        *pixel = (*line).max(1);
        *line = if inside != 0 { 255 } else { 0 };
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
    let (mut total, mut inner, mut count, mut dark, mut changed) = (0., 0., 0., 0., 0.);
    let green = |i: usize| f64::from(pair.art.pixels[i][1]);
    for y in y0.max(r)..y1.min(h - r) {
        for x in x0.max(r)..x1.min(w - r) {
            let i = y * w + x;
            let shade = green(i);
            let detail =
                shade - 0.25 * (green(i - r) + green(i + r) + green(i - w * r) + green(i + w * r));
            total += detail.abs();
            if shell[i] == 0 {
                continue;
            }
            count += 1.;
            inner += detail.abs();
            a[x + y] += detail;
            b[x + h - y] += detail;
            if shade < 120. {
                dark += 1.;
                if pair.erased(i) {
                    changed += 1.;
                }
            }
        }
    }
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
