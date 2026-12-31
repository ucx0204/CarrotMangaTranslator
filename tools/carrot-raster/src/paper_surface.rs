//! Local quadratic paper fit for a decoded Ideogram crop. The set of
//! admissible samples, their order and the holdout split are part of the
//! colour contract. In particular this is *not* the cubic pigment fit.
use crate::{
    dilate_disk,
    rgba::{Image, Pixel, Rgb, spread},
};
use std::collections::HashMap;

pub fn known(w: usize, src: &[u8], stencil: &[u8], out: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    let h = image.height;
    if stencil.len() != w * h || out.len() != w * h {
        return None;
    }
    let mut guard = vec![0; w * h];
    if !dilate_disk(stencil, w, 2, &mut guard) {
        return None;
    }
    let (mut count, mut good) = (0, 0);
    out.fill(0);
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            let [a, b, c, alpha] = image.pixels[i];
            if guard[i] != 0 || alpha != 255 {
                continue;
            }
            count += 1;
            if [i - 1, i + 1, i - w, i + w]
                .iter()
                .all(|&j| spread(&image.pixels[j], [a, b, c]) <= 3)
            {
                good += 1;
                out[i] = 1;
            }
        }
    }
    Some(usize::from(
        count >= 2000 && f64::from(good) >= 0.67 * f64::from(count),
    ))
}

type Sample = [f64; 9];
type System = [[f64; 9]; 6];

fn basis(x: f64, y: f64) -> Sample {
    [1., x, y, x * x, x * y, y * y, 0., 0., 0.]
}

fn solve(samples: &[Sample]) -> Option<System> {
    if samples.is_empty() {
        return None;
    }
    let mut m = [[0.; 9]; 6];
    for s in samples {
        for (row, &a) in m.iter_mut().zip(s) {
            for (cell, &b) in row.iter_mut().zip(s) {
                *cell += a * b;
            }
        }
    }
    for p in 0..6 {
        let pivot = m[p][p];
        if pivot < 0.0001 * samples.len() as f64 {
            return None;
        }
        for v in &mut m[p][p..] {
            *v /= pivot;
        }
        let basis = m[p];
        for (i, row) in m.iter_mut().enumerate() {
            if i == p {
                continue;
            }
            let factor = row[p];
            for (v, &b) in row[p..].iter_mut().zip(&basis[p..]) {
                *v -= b * factor;
            }
        }
    }
    Some(m)
}

fn predicted(m: &System, s: &Sample, k: usize) -> f64 {
    let c = k + 6;
    m[0][c] + s[1] * m[1][c] + s[2] * m[2][c] + s[3] * m[3][c] + s[4] * m[4][c] + s[5] * m[5][c]
}

fn error(m: &System, s: &Sample) -> f64 {
    (0..3)
        .map(|k| (predicted(m, s, k) - s[6 + k]).abs())
        .fold(0., f64::max)
}

fn fit(samples: &[Sample]) -> Option<System> {
    let mut m = solve(samples)?;
    let n = samples.len();
    let mut trimmed: Vec<_> = samples
        .iter()
        .copied()
        .filter(|s| error(&m, s) < 2.5)
        .collect();
    if (trimmed.len() as f64) < 0.86 * n as f64 {
        let mut scores = vec![0.; n];
        let mut sorted = vec![0.; n];
        for _ in 0..3 {
            for (score, s) in scores.iter_mut().zip(samples) {
                *score = error(&m, s);
            }
            sorted.copy_from_slice(&scores);
            let bound = (*sorted.select_nth_unstable_by(n * 3 / 4, f64::total_cmp).1).max(1.5);
            trimmed.clear();
            trimmed.extend(
                samples
                    .iter()
                    .zip(&scores)
                    .filter_map(|(&s, &e)| (e <= bound).then_some(s)),
            );
            m = solve(&trimmed)?;
        }
        trimmed.clear();
        trimmed.extend(samples.iter().copied().filter(|s| error(&m, s) < 1.8));
    }
    if (trimmed.len() as f64) < 0.72 * n as f64 {
        return None;
    }
    if trimmed.len() != n {
        m = solve(&trimmed)?;
    }
    let cost: f64 = trimmed.iter().map(|s| error(&m, s).powi(2)).sum();
    (cost <= 0.68 * trimmed.len() as f64).then_some(m)
}

struct Paper<'a> {
    image: Image<'a>,
    known: &'a [u8],
    owner: &'a [u8],
    mask: &'a [u8],
}

impl Paper<'_> {
    fn gather(&self, x: usize, y: usize, r: usize) -> Option<System> {
        let mut train = Vec::new();
        let mut test = Vec::new();
        let mut sides = [0usize; 4];
        let step = 2.max(r / 14);
        for v in (0..=2 * r).step_by(step) {
            let q = (y + v).wrapping_sub(r);
            if q >= self.image.height {
                continue;
            }
            for u in (0..=2 * r).step_by(step) {
                let p = (x + u).wrapping_sub(r);
                if p >= self.image.width {
                    continue;
                }
                let i = q * self.image.width + p;
                if self.known[i] == 0 {
                    continue;
                }
                let mut values = basis(
                    (u as f64 - r as f64) / r as f64,
                    (v as f64 - r as f64) / r as f64,
                );
                let [a, b, c, _] = self.image.pixels[i];
                values[6..].copy_from_slice(&[a, b, c].map(f64::from));
                if (train.len() + test.len()).is_multiple_of(5) {
                    test.push(values)
                } else {
                    train.push(values)
                }
                sides[usize::from(u > r) + 2 * usize::from(v > r)] += 1;
            }
        }
        if train.len() + test.len() < 42 || sides.iter().filter(|&&k| k >= 4).count() < 3 {
            return None;
        }
        let m = fit(&train)?;
        let hit = test.iter().filter(|s| error(&m, s) < 1.65).count();
        (hit as f64 >= 0.78 * test.len() as f64).then_some(m)
    }

    fn palette(&self) -> Option<Vec<Rgb>> {
        // Preserve insertion order for ties between equidistant colours.
        let mut counts = HashMap::<Pixel, usize>::new();
        let mut order = Vec::new();
        let mut n = 0.;
        for (&p, &m) in self.image.pixels.iter().zip(self.known) {
            if m == 0 {
                continue;
            }
            n += 1.;
            let count = counts.entry(p).or_insert_with(|| {
                order.push(p);
                0
            });
            *count += 1;
            if order.len() > 2000 {
                return None;
            }
        }
        let mut accepted = Vec::new();
        let mut total = 0.;
        for p in order {
            let amount = counts[&p] as f64;
            if amount > n * 0.04 {
                total += amount;
                accepted.push([p[0], p[1], p[2]]);
            }
        }
        (accepted.len() <= 6 && total >= n * 0.94).then_some(accepted)
    }

    fn block(&self, x: usize, y: usize, palette: Option<&[Rgb]>, pixels: &mut [Pixel]) {
        let w = self.image.width;
        let rows = y - 6..self.image.height.min(y + 6);
        let cols = x - 6..w.min(x + 6);
        if !rows.clone().any(|q| {
            self.owner[q * w + cols.start..q * w + cols.end]
                .iter()
                .any(|&v| v != 0)
        }) {
            return;
        }
        let matrix;
        let source = if let Some(colors) = palette {
            Surface::Flat(colors)
        } else {
            let Some((r, m)) = [24, 40, 58, 78]
                .into_iter()
                .find_map(|r| self.gather(x, y, r).map(|m| (r, m)))
            else {
                return;
            };
            matrix = m;
            Surface::Fit(r, &matrix)
        };
        for q in rows {
            for p in cols.clone() {
                let i = q * w + p;
                if self.owner[i] == 0 {
                    continue;
                }
                let Some(tone) = source.read(&pixels[i], p as f64 - x as f64, q as f64 - y as f64)
                else {
                    continue;
                };
                let delta = spread(&pixels[i], tone);
                let stable = if self.mask[i] != 0 {
                    delta <= 23
                } else {
                    self.image.pixels[i][3] == 255 && (2..=38).contains(&delta)
                };
                if stable {
                    pixels[i][..3].copy_from_slice(&tone);
                }
            }
        }
    }
}

enum Surface<'a> {
    Flat(&'a [Rgb]),
    Fit(usize, &'a System),
}
impl Surface<'_> {
    fn read(&self, ink: &Pixel, x: f64, y: f64) -> Option<Rgb> {
        match self {
            Self::Flat(colors) => colors
                .iter()
                .min_by_key(|&&color| spread(ink, color))
                .copied()
                .filter(|&c| spread(ink, c) < 9),
            Self::Fit(radius, m) => {
                let r = *radius as f64;
                let terms = basis(x / r, y / r);
                let mut tone = [0; 3];
                for (k, c) in tone.iter_mut().enumerate() {
                    let value = predicted(m, &terms, k);
                    if !(-0.5..255.5).contains(&value) {
                        return None;
                    }
                    *c = value.round() as u8;
                }
                Some(tone)
            }
        }
    }
}

pub fn restore(
    w: usize,
    original: &[u8],
    mask: &[u8],
    known: &[u8],
    owner: &[u8],
    pixels: &mut [u8],
) -> Option<usize> {
    let image = Image::new(w, original)?;
    let n = image.pixels.len();
    if pixels.len() != original.len() || mask.len() != n || known.len() != n || owner.len() != n {
        return None;
    }
    let paper = Paper {
        image,
        known,
        owner,
        mask,
    };
    let colors = paper.palette();
    let out = pixels.as_chunks_mut::<4>().0;
    for y in (6..image.height + 6).step_by(12) {
        for x in (6..w + 6).step_by(12) {
            paper.block(x, y, colors.as_deref(), out);
        }
    }
    Some(1)
}
