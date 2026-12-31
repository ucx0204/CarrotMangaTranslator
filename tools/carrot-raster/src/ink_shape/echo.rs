//! Infer the repeated pen from erased strokes. Preserve the order of
//! sampled points, including islands cut off at the crop boundary. The
//! host applies the text-dependent weights and tangent conversion.
use crate::{
    components::plane,
    counter_walk::framed,
    letter_art::marks::nearest,
    letter_grid::interiors,
    rgba::{Image, Pair},
    sound_field::echo_pen,
    sound_points::trim_range,
    sound_separation::near_gray,
    stroke::ink_pixels,
};

pub mod tracks;

const LIMIT: usize = 4_000_000;

#[derive(Default)]
struct Counts {
    ink: u32,
    retained: u32,
    rim: u32,
    colour: u32,
}

impl Counts {
    fn read(pair: &Pair, mask: &mut [u8], white: &mut [u8]) -> Self {
        let mut c = Self::default();
        for block in pair.art.pixels.chunks(1024) {
            if !near_gray(block) {
                c.colour += block.iter().filter(|p| Pair::chroma(p) > 48).count() as u32;
            }
        }
        for (((p, q), m), paper) in pair.art.pixels.iter().zip(pair.paper).zip(mask).zip(white) {
            let v = p[1];
            let dark = v < 145;
            let removed = dark && q[1].saturating_sub(v) > 48;
            *m = u8::from(removed) * 255;
            *paper = u8::from(!dark);
            c.ink += u32::from(removed);
            c.retained += u32::from(dark && !removed);
            c.rim += u32::from(v > 216 && v.saturating_sub(q[1]) > 52);
        }
        c
    }

    fn eligible(&self, size: usize) -> bool {
        self.ink >= 42
            && f64::from(self.ink) <= size as f64 * 0.42
            && f64::from(self.colour) <= size as f64 * 0.018
    }

    fn outlined(&self, src: Image, mask: &[u8], work: &mut [u8]) -> Option<bool> {
        let w = src.width;
        let n = mask.len() as f64;
        let minimum = 5.max((n * 0.0005).ceil() as usize);
        let (mut total, mut complex) = (0, 0);
        interiors(work, w, minimum, |part, runs| {
            let size = part.area as f64;
            if size > n * 0.14 {
                return;
            }
            let (mut contacts, mut edges, mut pale) = (0, 0, 0);
            for i in ink_pixels(runs) {
                pale += u32::from(src.pixels[i][1] > 210);
                for k in [i - 1, i + 1, i - w, i + w] {
                    edges += u32::from(src.pixels[k][1] < 145);
                    contacts += u32::from(mask[k] != 0);
                }
            }
            if f64::from(contacts) < f64::from(edges) * 0.3 || f64::from(pale) < size * 0.49 {
                return;
            }
            let (x, y) = (part.width(), part.height());
            if size / ((x * y) as f64) < 0.52 || (x.min(y) as f64) < 0.39 * x.max(y) as f64 {
                complex += 1;
            }
            total += part.area;
        })?;
        Some(complex >= 2 && total as f64 > f64::from(self.ink) * 0.38)
    }

    fn sample(&self, w: usize, mask: &[u8], work: &mut [u8], out: &mut [u32]) -> Option<usize> {
        let threshold = 4.max((f64::from(self.ink) * 0.005).ceil() as usize);
        let step = (f64::from(self.ink) / 8100.).sqrt().ceil() as usize;
        let mut sampled = Vec::with_capacity(8100.min(self.ink as usize));
        let mut parts = Vec::new();
        framed(w, mask, work, |indices| {
            if indices.len() < threshold {
                return Some(());
            }
            let first = sampled.len();
            let mut left = w;
            for &at in indices {
                let x = at as usize % (w + 2) - 1;
                let y = at as usize / (w + 2) - 1;
                left = left.min(x);
                if x.is_multiple_of(step) && y.is_multiple_of(step) {
                    if sampled.len() == out.len() {
                        return None;
                    }
                    sampled.push((y * w + x) as u32);
                }
            }
            parts.push((left, first..sampled.len()));
            Some(())
        })?;
        // sort_by_key is stable. Equally leftmost components must retain
        // the scan order, as the slope voter samples every kth point.
        parts.sort_by_key(|(left, _)| *left);
        let mut cursor = 0;
        for (_, span) in parts {
            let end = cursor + span.len();
            out[cursor..end].copy_from_slice(&sampled[span]);
            cursor = end;
        }
        Some(cursor)
    }
}

// For doubled contours the opposite edge cancels a normal estimate.
// Follow short supporting rays in 25 directions. Each direction shares
// its integer offsets and the votes for all possible hit counts.
fn slope(w: usize, mask: &[u8], points: &[u32], vertical: bool) -> f64 {
    let h = mask.len() / w;
    let radius = ((w.min(h) as f64 * 0.1).round() as usize).clamp(6, 21);
    let mut votes = [0.; 22];
    for (hits, vote) in votes.iter_mut().enumerate().take(radius + 1) {
        let v = hits as f64 / radius as f64;
        *vote = v * v * v * v * v;
    }
    let mut offsets = [[0isize; 2]; 21];
    let (mut best, mut angle, mut total) = (0., 0., 0.);
    for i in -12..=12 {
        for (j, offset) in offsets[..radius].iter_mut().enumerate() {
            let along = j as isize + 1;
            let shift = nearest((along * i) as f64 * 0.05);
            *offset = if vertical {
                [shift, along]
            } else {
                [along, shift]
            };
        }
        let mut score = 0.;
        for &at in points.iter().step_by(points.len().div_ceil(1600)) {
            let x = at as usize % w;
            let y = at as usize / w;
            let mut hits = 0;
            for &[dx, dy] in &offsets[..radius] {
                let u = x.wrapping_add_signed(dx);
                let v = y.wrapping_add_signed(dy);
                if u >= w || v >= h {
                    break;
                }
                hits += usize::from(mask[v * w + u] != 0);
            }
            score += votes[hits];
        }
        if score > best {
            best = score;
            angle = i as f64 * 0.05;
        }
        total += score;
    }
    if best > (total * 0.06).max(18.) {
        angle
    } else {
        1.
    }
}

fn side(w: usize, samples: &[u32]) -> f64 {
    let mut values = Vec::with_capacity(samples.len());
    let mut span = |horizontal: bool| {
        values.clear();
        values.extend(samples.iter().map(|&i| {
            (if horizontal {
                i as usize % w
            } else {
                i as usize / w
            }) as f64
        }));
        let (lo, hi) = trim_range(&mut values, 0.014);
        hi - lo
    };
    span(true).min(span(false))
}

/// A shared pen only needs the short side for the reference brush.
/// A local pen supplies packed indices for the actual track arrangement.
pub fn measure(
    w: usize,
    src: &[u8],
    clean: &[u8],
    mode: &[u8],
    mask: &mut [u8],
    points: &mut [u32],
    stats: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let n = pair.art.pixels.len();
    if !matches!(mode, [0] | [1]) || stats.len() != 8 || mask.len() != n || n > LIMIT {
        return None;
    }
    let mut work = plane((w + 2) * (pair.art.height + 2))?;
    let c = Counts::read(&pair, mask, &mut work[..n]);
    if !c.eligible(n) {
        return Some(0);
    }
    let hollow = c.outlined(pair.art, mask, &mut work[..n])?;
    let count = c.sample(w, mask, &mut work, points)?;
    drop(work);
    if count < 28 {
        return Some(0);
    }
    let dots = &points[..count];
    let [pen, uniformity] = if mode[0] == 1 {
        let Some(values) = echo_pen(&pair)? else {
            return Some(0);
        };
        values
    } else {
        [side(w, dots), 0.]
    };
    // A supported slope is in [-0.6, 0.6]. The sentinel leaves the
    // corresponding tangent from the ordinary nib reading in force.
    let trace = |vertical| {
        if mode[0] == 1 && hollow {
            slope(w, mask, dots, vertical)
        } else {
            1.
        }
    };
    stats.copy_from_slice(&[
        f64::from(c.ink),
        f64::from(c.rim),
        f64::from(c.retained),
        f64::from(hollow),
        pen,
        uniformity,
        trace(true),
        trace(false),
    ]);
    Some(count)
}

/// Nearest-centre sampling of the removed strokes into an opaque reference.
pub fn isolate(
    w: usize,
    src: &[u8],
    mask: &[u8],
    config: &[u32],
    layer: &mut [u8],
) -> Option<usize> {
    let img = Image::new(w, src)?;
    let &[width] = config else { return None };
    let width = width as usize;
    let height = Image::new(width, layer)?.height;
    if mask.len() != img.pixels.len() {
        return None;
    }
    let index = |i: usize, span: usize, length: usize| (2 * i + 1) * span / (2 * length);
    let columns: Vec<_> = (0..width).map(|x| index(x, w, width)).collect();
    for (y, row) in layer
        .as_chunks_mut::<4>()
        .0
        .chunks_exact_mut(width)
        .enumerate()
    {
        let offset = index(y, img.height, height) * w;
        for (&x, p) in columns.iter().zip(row) {
            let i = offset + x;
            let v = if mask[i] == 0 { 255 } else { img.pixels[i][1] };
            *p = [v, v, v, 255];
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_points_and_dimensions() {
        let mut rows = [0.; 20];
        for params in [[128., f64::NAN, 0.], [12.5, 0., 0.], [128., 0., 1.]] {
            assert!(tracks::fit(128, &[1; 30], &params, &mut rows).is_none());
        }
        assert!(tracks::fit(128, &[16384; 30], &[128., 0., 0.], &mut rows).is_none());
        assert_eq!(
            tracks::fit(128, &[192; 30], &[128., 0., 0.], &mut rows),
            Some(0)
        );
        assert!(isolate(32, &[0; 4096], &[1; 1000], &[20], &mut [0; 800]).is_none());
        assert_eq!(rows, [0.; 20]);
    }

    #[test]
    fn bounds_the_output_even_when_ink_touches_the_frame() {
        let mut src = [255; 4096];
        for row in src.as_chunks_mut::<128>().0 {
            row[..12].fill(0);
        }
        let mut mask = [0; 1024];
        let mut stats = [0.; 8];
        let mut read = |points: &mut [u32]| {
            measure(32, &src, &[255; 4096], &[0], &mut mask, points, &mut stats)
        };
        assert_eq!(read(&mut [0; 95]), None);
        let mut out = [0; 96];
        assert_eq!(read(&mut out), Some(96));
        assert_eq!(&out[..6], &[0, 1, 32, 2, 33, 64]);
    }
}
