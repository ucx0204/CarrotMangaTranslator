//! Printed tone. Keep f64 operations in the host order and round exactly
//! twice through the two Float32 planes. A horizontal pass never replaces
//! the unfiltered top and bottom edges in the final output.
use crate::{
    components::MAX_PIXELS,
    pattern::{rows, weighted_luma},
};

pub fn tone(width: usize, page: &[u8], layout: &[u32], out: &mut [f32]) -> Option<usize> {
    let &[stride] = layout else {
        return None;
    };
    let (_, pitch) = rows(page, stride as usize, width, out.len())?;
    for (line, dst) in page.chunks(pitch).zip(out.chunks_exact_mut(width)) {
        let (pixels, _) = line[..4 * width].as_chunks::<4>();
        for (p, value) in pixels.iter().zip(dst) {
            *value = f32::from(weighted_luma(p)) / 256.;
        }
    }
    Some(out.len())
}

// The glow kernel covers whole print windows. Separate the inner rows from
// the unfiltered rim so both passes run over contiguous taps. Retain the
// Float32 rounding between passes and f64 evaluation inside each tap.
#[inline]
fn glow_tap([a, b, c, d, e]: [f32; 5]) -> f32 {
    let [a, b, c, d, e] = [a, b, c, d, e].map(f64::from);
    ((a + 3. * b + 4. * c + 3. * d + e) / 12.) as f32
}
fn glow_rows(w: usize, src: &[f32], out: &mut [f32]) {
    if src.len() <= 4 * w {
        out.copy_from_slice(src);
        return;
    }
    let end = src.len() - 2 * w;
    out[..2 * w].copy_from_slice(&src[..2 * w]);
    out[end..].copy_from_slice(&src[end..]);
    let mut ring = vec![0.; 5 * w];
    for (y, row) in src.chunks_exact(w).enumerate() {
        let j = y % 5 * w;
        let dst = &mut ring[j..j + w];
        if w <= 4 {
            dst.copy_from_slice(row);
        } else {
            dst[..2].copy_from_slice(&row[..2]);
            dst[w - 2..].copy_from_slice(&row[w - 2..]);
            for (pixel, &v) in dst[2..w - 2].iter_mut().zip(row.array_windows::<5>()) {
                *pixel = glow_tap(v);
            }
        }
        if y < 4 {
            continue;
        }
        let rows = [4, 3, 2, 1, 0].map(|back| {
            let start = (y - back) % 5 * w;
            &ring[start..start + w]
        });
        let [a, b, c, d, e] = rows;
        let output = &mut out[(y - 2) * w..(y - 1) * w];
        for x in 0..w {
            output[x] = glow_tap([a[x], b[x], c[x], d[x], e[x]]);
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Kernel {
    Glow,
    Pen { weights: [f64; 3], mass: f64 },
}
impl Kernel {
    pub(crate) fn decode(config: &[f64]) -> Option<Self> {
        match *config {
            [0.] => Some(Self::Glow),
            [a, b, c] if a <= 1. && a >= b && b >= c && c >= 0. => Some(Self::Pen {
                weights: [a, b, c],
                mass: 1. + 2. * (a + b + c),
            }),
            _ => None,
        }
    }

    #[inline]
    fn value(self, row: &[f32], i: usize, d: usize) -> f32 {
        let v = |j: usize| f64::from(row[j]);
        let result = match self {
            Self::Glow => {
                (v(i - 2 * d) + 3. * v(i - d) + 4. * v(i) + 3. * v(i + d) + v(i + 2 * d)) / 12.
            }
            Self::Pen { weights, mass } => {
                let mut sum = v(i);
                for (j, weight) in weights.into_iter().enumerate() {
                    let delta = (j + 1) * d;
                    sum += weight * (v(i - delta) + v(i + delta));
                }
                sum / mass
            }
        };
        result as f32
    }

    pub(crate) fn apply(self, w: usize, src: &[f32], out: &mut [f32]) -> Option<()> {
        let r = match self {
            Self::Glow => 2,
            Self::Pen { .. } => 3,
        };
        if w == 0
            || src.is_empty()
            || src.len() > MAX_PIXELS
            || src.len() != out.len()
            || !src.len().is_multiple_of(w)
        {
            return None;
        }
        if matches!(self, Self::Glow) {
            glow_rows(w, src, out);
            return Some(());
        }
        let h = src.len() / w;
        out.copy_from_slice(src);
        if h <= 2 * r {
            return Some(());
        }
        // Only the rows contributing to the next vertical convolution are
        // live. Mirror the small ring so a vertical window never wraps.
        let rows = 2 * r + 1;
        let mut cache = vec![0.; 2 * rows * w];
        for (y, row) in src.chunks_exact(w).enumerate() {
            let index = (y % rows) * w;
            let dst = &mut cache[index..index + w];
            dst.copy_from_slice(row);
            for (x, pixel) in dst.iter_mut().enumerate().take(w.saturating_sub(r)).skip(r) {
                *pixel = self.value(row, x, 1);
            }
            cache.copy_within(index..index + w, index + rows * w);
            if y >= 2 * r {
                let start = (y - r) * w;
                let source = ((y + 1) % rows + r) * w;
                for (x, pixel) in out[start..start + w].iter_mut().enumerate() {
                    *pixel = self.value(&cache, source + x, w);
                }
            }
        }
        Some(())
    }
}

pub fn smooth(width: usize, src: &[f32], weights: &[f64], out: &mut [f32]) -> Option<usize> {
    Kernel::decode(weights)?.apply(width, src, out)?;
    Some(out.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rolling_storage_preserves_the_unfiltered_edges() {
        for w in 1..=23 {
            for h in [2, 5, 7, 14, 25] {
                let src: Vec<_> = (0..w * h)
                    .map(|i| ((i * 17 + 5) % 256) as f32 / 3.)
                    .collect();
                for k in [Kernel::Glow, Kernel::decode(&[0.5, 0.2, 0.1]).unwrap()] {
                    let r = if matches!(k, Kernel::Glow) { 2 } else { 3 };
                    let mut result = vec![0.; src.len()];
                    k.apply(w, &src, &mut result).unwrap();
                    let mut mid = src.clone();
                    let mut expected = src.clone();
                    for (i, v) in mid.iter_mut().enumerate() {
                        if i % w >= r && i % w + r < w {
                            *v = k.value(&src, i, 1);
                        }
                    }
                    for (i, v) in expected.iter_mut().enumerate() {
                        if i / w >= r && i / w + r < h {
                            *v = k.value(&mid, i, w);
                        }
                    }
                    assert_eq!(result, expected);
                }
            }
        }
    }
}
