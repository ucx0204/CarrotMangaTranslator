//! Separate the selected typeset strokes from drawing ink before
//! generating the alpha field for the final full-resolution overlay.
use crate::{
    Neighbors,
    components::{plane, scan},
    masks::{distances, mask_distances},
    pattern::{Frame, weighted_luma},
    stroke::ink_pixels,
};

struct Ink {
    letters: Vec<u8>,
    drawing: Vec<u8>,
    spans: Vec<usize>,
}
impl Ink {
    fn separate(width: usize, mask: &[u8], ink: &mut [u8]) -> Option<Option<Self>> {
        let n = mask.len();
        let mut letters = plane(n)?;
        let mut drawing = plane(n)?;
        let mut spans = Vec::new();
        let (mut total, mut printed, mut has_pen) = (0, 0, false);
        scan(ink, width, Neighbors::Eight, 2, |part, runs| {
            let owned = ink_pixels(runs).filter(|&i| mask[i] != 0).count();
            total += owned;
            if owned as f64 >= 0.8 * part.area as f64
                && part.area >= 3
                && part.interior(width, n / width)
            {
                printed += owned;
                spans.push(part.width().max(part.height()));
                for run in runs {
                    letters[run.range()].fill(1);
                }
            } else if (owned as f64) < 0.28 * part.area as f64 && part.area >= 20 {
                has_pen = true;
                for run in runs {
                    drawing[run.range()].fill(1);
                }
            }
            Some(())
        })?;
        if spans.len() < 6 || (printed as f64) < 0.84 * total as f64 || !has_pen {
            return Some(None);
        }
        Some(Some(Self {
            letters,
            drawing,
            spans,
        }))
    }

    fn radius(&mut self) -> f64 {
        let middle = self.spans.len() / 2;
        let size = *self.spans.select_nth_unstable(middle).1;
        (0.82 * size as f64).clamp(8., 24.)
    }
}

fn keyline(gray: &[u8], letters: &[f32], drawing: &[f32]) -> bool {
    let (mut near, mut near_white, mut far, mut far_white) = (0, 0, 0, 0);
    for i in 0..gray.len() {
        if drawing[i] <= 1. {
            continue;
        }
        let white = usize::from(gray[i] > 242);
        if (1.5..2.5).contains(&letters[i]) {
            near += 1;
            near_white += white;
        } else if (6.5..9.5).contains(&letters[i]) {
            far += 1;
            far_white += white;
        }
    }
    if near < 32 || far < 32 {
        return false;
    }
    let pale = near_white as f64 / near as f64;
    pale >= 0.78 && pale - far_white as f64 / far as f64 > 0.1
}

pub fn weights(width: usize, source: &[u8], mask: &[u8], out: &mut [f32]) -> Option<usize> {
    let view = Frame::view(source, width, width, mask.len())?;
    if mask.len() != out.len() || out.len() > 8 << 20 {
        return None;
    }
    let mut gray = plane(mask.len())?;
    let mut ink = plane(mask.len())?;
    for (i, p) in view.lines().flatten().enumerate() {
        // The Uint8 input plane truncates the weighted gray level.
        gray[i] = (weighted_luma(p) / 256) as u8;
        ink[i] = u8::from(gray[i] < 117);
    }
    let Some(mut layers) = Ink::separate(width, mask, &mut ink)? else {
        return Some(0);
    };
    drop(ink);
    let radius = layers.radius();
    mask_distances(&layers.letters, width, out).then_some(())?;
    let pen = distances(&layers.drawing, width)?;
    if !keyline(&gray, out, &pen) {
        return Some(0);
    }
    for (d, p) in out.iter_mut().zip(pen) {
        let (text, art) = (f64::from(*d), f64::from(p));
        let near = ((radius - text) / 3.).clamp(0., 1.);
        let keep = if text > art + 4. {
            ((art - 3.5) / 4.).clamp(0., 1.)
        } else {
            1.
        };
        *d = (near * keep) as f32;
    }
    Some(1)
}

fn mix(original: &mut [u8; 4], generated: &[u8; 4], weight: f32, edge: bool) {
    if weight == 0. {
        return;
    }
    let f = f64::from(weight);
    if edge && f < 0.25 {
        let delta = (0..3)
            .map(|k| original[k].abs_diff(generated[k]))
            .max()
            .unwrap_or(0);
        if f * f64::from(delta) <= 3. {
            return;
        }
    }
    for c in 0..3 {
        let v = f64::from(original[c]);
        original[c] = (v + f * (f64::from(generated[c]) - v)).round() as u8;
    }
}

fn valid(width: usize, generated: &[u8], out: &[u8], n: usize) -> bool {
    width != 0
        && n != 0
        && n <= 64 << 20
        && n.is_multiple_of(width)
        && generated.len() == 4 * n
        && out.len() == generated.len()
}
pub fn apply(width: usize, generated: &[u8], alpha: &[f32], out: &mut [u8]) -> Option<usize> {
    if !valid(width, generated, out, alpha.len()) || alpha.iter().any(|a| !(0.0..=1.).contains(a)) {
        return None;
    }
    let dst = out.as_chunks_mut::<4>().0;
    let src = generated.as_chunks::<4>().0;
    for ((pixel, p), &a) in dst.iter_mut().zip(src).zip(alpha) {
        mix(pixel, p, a, false);
    }
    Some(1)
}
pub fn feather(
    width: usize,
    generated: &[u8],
    mask: &[u8],
    alpha: &mut [f32],
    out: &mut [u8],
) -> Option<usize> {
    if !valid(width, generated, out, mask.len()) || !mask_distances(mask, width, alpha) {
        return None;
    }
    let dst = out.as_chunks_mut::<4>().0;
    let src = generated.as_chunks::<4>().0;
    for i in 0..dst.len() {
        alpha[i] = ((6. - alpha[i]) / 2.).clamp(0., 1.);
        mix(&mut dst[i], &src[i], alpha[i], mask[i] == 0);
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_alpha_and_rejects_invalid_weight_before_blending() {
        let src = [255; 8];
        let mut out = [0; 8];
        assert_eq!(apply(2, &src, &[1., f32::NAN], &mut out), None);
        assert_eq!(out, [0; 8]);
        assert_eq!(apply(2, &src, &[0.5, 1.], &mut out), Some(1));
        assert_eq!(out, [128, 128, 128, 0, 255, 255, 255, 0]);
    }
}
