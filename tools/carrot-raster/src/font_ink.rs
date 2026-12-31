//! Polarity-neutral measurements for font matching. This grayscale
//! classifier is separate from the colour mask used by the model itself.
use crate::components::{Component, Neighbors, plane, scan};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Grayscale {
    OpenCv,
    Pil,
}

impl Grayscale {
    pub(crate) fn convert(self, p: &[u8; 3]) -> u8 {
        let [r, g, b] = p.map(u32::from);
        match self {
            Self::OpenCv => ((r * 9_798 + g * 19_235 + b * 3_735 + 16_384) >> 15) as u8,
            Self::Pil => ((r * 19_595 + g * 38_470 + b * 7_471 + 32_768) >> 16) as u8,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Polarity {
    pub threshold: u8,
    pub dark: bool,
}

pub(crate) const MAX_CROP: usize = 4 * 1024 * 1024;

pub(crate) fn crop_shape(bytes: usize, width: usize) -> Option<usize> {
    let n = bytes / 3;
    if width == 0 || !bytes.is_multiple_of(3) || n == 0 || n > MAX_CROP || !n.is_multiple_of(width)
    {
        return None;
    }
    Some(n / width)
}

// Scalar OpenCV Otsu. The epsilon gate and the order of mean updates
// influence the result for nearly uniform crops.
fn threshold(hist: &[u32; 256], n: usize) -> u8 {
    let scale = 1. / n as f64;
    let mut global = 0.;
    for (i, &count) in hist.iter().enumerate() {
        global += i as f64 * f64::from(count);
    }
    global *= scale;
    let mut weight = 0.;
    let mut mean = 0.;
    let mut maximum = 0.;
    let mut selected = 0;
    let eps = f64::from(f32::EPSILON);
    for (i, &count) in hist.iter().enumerate() {
        let probability = f64::from(count) * scale;
        mean *= weight;
        weight += probability;
        let second = 1. - weight;
        if weight.min(second) < eps || weight.max(second) > 1. - eps {
            continue;
        }
        mean = (mean + i as f64 * probability) / weight;
        let other = (global - weight * mean) / second;
        let difference = mean - other;
        let variance = weight * second * difference * difference;
        if variance > maximum {
            maximum = variance;
            selected = i as u8;
        }
    }
    selected
}

fn grayscale_mask(rgb: &[u8], mode: Grayscale, gray: &mut [u8], mask: &mut [u8]) -> Polarity {
    let mut hist = [0; 256];
    for (p, dst) in rgb.as_chunks::<3>().0.iter().zip(gray.iter_mut()) {
        *dst = mode.convert(p);
        hist[*dst as usize] += 1;
    }
    let threshold = threshold(&hist, gray.len());
    let count = hist[..=threshold as usize].iter().sum::<u32>() as usize;
    let dark = count <= gray.len() - count;
    for (&value, bit) in gray.iter().zip(mask) {
        *bit = u8::from((value <= threshold) == dark);
    }
    Polarity { threshold, dark }
}

fn label(
    rgb: &[u8],
    width: usize,
    mode: Grayscale,
    gray: &mut [u8],
    labels: &mut [i32],
    mut visit: impl FnMut(Component) -> Option<()>,
) -> Option<Polarity> {
    let height = crop_shape(rgb.len(), width)?;
    if gray.len() != height * width || labels.len() != gray.len() {
        return None;
    }
    let mut mask = plane(gray.len())?;
    let polarity = grayscale_mask(rgb, mode, gray, &mut mask);
    let mut index = 0;
    labels.fill(0);
    scan(&mut mask, width, Neighbors::Eight, 3, |c, runs| {
        index += 1;
        for run in runs {
            labels[run.range()].fill(index);
        }
        visit(c)
    })?;
    Some(polarity)
}

/// The output table starts with threshold and polarity, followed by
/// [area, x1, y1, x2, y2] for each one-based label. A component smaller
/// than three pixels consumes no identifier.
pub fn font_ink_components(
    rgb: &[u8],
    width: usize,
    mode: Grayscale,
    gray: &mut [u8],
    labels: &mut [i32],
    words: &mut [u32],
) -> Option<usize> {
    if words.len() < 2 {
        return None;
    }
    let mut count = 0;
    let state = label(rgb, width, mode, gray, labels, |part| {
        let start = 2 + count * 5;
        let dst = words.get_mut(start..start + 5)?;
        dst.copy_from_slice(&[
            part.area as u32,
            part.left as u32,
            part.top as u32,
            part.right as u32,
            part.bottom as u32,
        ]);
        count += 1;
        Some(())
    })?;
    words[0] = u32::from(state.threshold);
    words[1] = u32::from(state.dark);
    Some(count)
}

const DIAGONAL: f32 = 1.4;
const KNIGHT: f32 = 2.1969;
const FORWARD: [(isize, isize, f32); 8] = [
    (-1, -2, KNIGHT),
    (1, -2, KNIGHT),
    (-2, -1, KNIGHT),
    (-1, -1, DIAGONAL),
    (0, -1, 1.),
    (1, -1, DIAGONAL),
    (2, -1, KNIGHT),
    (-1, 0, 1.),
];

fn relax(values: &mut [f32], width: usize, index: usize, step: isize) {
    let mut best = values[index];
    if best == 0. {
        return;
    }
    let x = index % width;
    let y = index / width;
    for (dx, dy, weight) in FORWARD {
        let Some(col) = x.checked_add_signed(dx * step) else {
            continue;
        };
        let Some(row) = y.checked_add_signed(dy * step) else {
            continue;
        };
        if col < width && row < values.len() / width {
            best = best.min(values[row * width + col] + weight);
        }
    }
    values[index] = best;
}

// The inner part of each row has all eight predecessors. Group equal
// weights before the addition. min(a+w,b+w) is monotonic for these
// finite nonnegative f32 distances and preserves every rounding step.
#[inline]
fn relax_inner(values: &mut [f32], width: usize, index: usize, back: bool) {
    let best = values[index];
    if best <= 1. {
        return;
    }
    let (next, row, far) = if back {
        (index + 1, index + width, index + 2 * width)
    } else {
        (index - 1, index - width, index - 2 * width)
    };
    use crate::masks::nearer;
    let axis = nearer(values[next], values[row]);
    if axis == 0. {
        values[index] = 1.;
        return;
    }
    let diagonal = nearer(values[row - 1], values[row + 1]);
    let knight = nearer(
        nearer(values[row - 2], values[row + 2]),
        nearer(values[far - 1], values[far + 1]),
    );
    values[index] = nearer(
        nearer(best, diagonal + DIAGONAL),
        nearer(axis + 1., knight + KNIGHT),
    );
}

fn sweep(values: &mut [f32], width: usize, back: bool) {
    let height = values.len() / width;
    let step = if back { -1 } else { 1 };
    for line in 0..height {
        let row = if back { height - 1 - line } else { line };
        let start = row * width;
        let index = |col| {
            if back {
                start + width - 1 - col
            } else {
                start + col
            }
        };
        if line < 2 || width <= 4 {
            for x in 0..width {
                relax(values, width, index(x), step)
            }
        } else {
            for x in 0..2 {
                relax(values, width, index(x), step)
            }
            for x in 2..width - 2 {
                relax_inner(values, width, index(x), back)
            }
            for x in width - 2..width {
                relax(values, width, index(x), step)
            }
        }
    }
}

// OpenCV DIST_L2 mask size 5 uses the knight offsets as well as the
// cardinal and diagonal neighbors. A three-by-three transform changes
// the observed weight of rounded strokes.
fn stroke_distances(labels: &[i32], width: usize) -> Vec<f32> {
    let mut values: Vec<_> = labels
        .iter()
        .map(|&v| if v == 0 { 0. } else { f32::MAX })
        .collect();
    sweep(&mut values, width, false);
    sweep(&mut values, width, true);
    values
}

pub(crate) fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 0.;
    }
    let middle = values.len() / 2;
    let odd = values.len() % 2 == 1;
    let (lower, pivot, _) = values.select_nth_unstable_by(middle, f64::total_cmp);
    if odd {
        return *pivot;
    }
    let before = lower.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    (before + *pivot) / 2.
}

fn mean(sum: f64, n: usize) -> f64 {
    if n == 0 { 0. } else { sum / n as f64 }
}

/// Exact scalar measurements in the order specified by
/// font-matching-glyph-morphology-v1. No trained features or model output
/// participate in the audit.
pub fn font_morphology(rgb: &[u8], width: usize) -> Option<[f64; 9]> {
    let height = crop_shape(rgb.len(), width)?;
    let mut gray = plane(width * height)?;
    let mut labels = vec![0; gray.len()];
    let mut parts = Vec::new();
    let state = label(rgb, width, Grayscale::OpenCv, &mut gray, &mut labels, |c| {
        if parts.len() >= 65536 {
            return None;
        }
        parts.push(c);
        Some(())
    })?;
    let distances = stroke_distances(&labels, width);
    let mut sums = vec![0.; parts.len()];
    let (mut distance, mut count, mut light, mut paper) = (0., 0, 0., 0.);
    for (i, &id) in labels.iter().enumerate() {
        if id == 0 {
            paper += f64::from(gray[i]);
        } else {
            let d = f64::from(distances[i]);
            distance += d;
            count += 1;
            light += f64::from(gray[i]);
            sums[id as usize - 1] += d;
        }
    }
    let mut fills = Vec::with_capacity(parts.len());
    for (sum, c) in sums.iter_mut().zip(&parts) {
        *sum /= c.area as f64;
        fills.push(c.area as f64 / (c.width() * c.height()) as f64);
    }
    Some([
        f64::from(state.threshold),
        f64::from(u8::from(state.dark)),
        count as f64,
        parts.len() as f64,
        mean(distance, count),
        median(&mut sums),
        median(&mut fills),
        mean(light, count),
        mean(paper, gray.len() - count),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn polarity_and_labels_skip_two_pixel_dust() {
        let mut rgb = [246; 144];
        for i in [0usize, 1, 4, 13, 22, 29, 30, 32, 33, 40] {
            rgb[3 * i..3 * i + 3].fill(18);
        }
        let mut gray = [0; 48];
        let mut labels = [0; 48];
        let mut words = [0; 12];
        assert_eq!(
            font_ink_components(
                &rgb,
                8,
                Grayscale::OpenCv,
                &mut gray,
                &mut labels,
                &mut words
            ),
            Some(2)
        );
        assert_eq!(&words[..2], &[18, 1]);
        assert_eq!(labels[0], 0);
        assert_eq!(labels[4], 1);
        assert_eq!(labels[13], 1);
        assert_eq!(labels[33], 2);
        assert_eq!(font_morphology(&rgb, 8).unwrap()[2], 8.);
        assert!(
            font_ink_components(
                &rgb,
                8,
                Grayscale::Pil,
                &mut gray,
                &mut labels,
                &mut words[..3]
            )
            .is_none()
        );
    }

    #[test]
    fn white_text_near_an_edge_and_empty_planes() {
        let mut rgb = [0; 108];
        for y in 1..5 {
            for x in 0..3 {
                rgb[(6 * y + x) * 3..][..3].fill(255);
            }
        }
        let m = font_morphology(&rgb, 6).unwrap();
        assert_eq!(&m[..4], &[0., 0., 12., 1.]);
        assert_eq!(m[6], 1.);
        assert_eq!(&m[7..], &[255., 0.]);
        assert_eq!(
            font_morphology(&[255; 12], 2).unwrap()[2..],
            [0., 0., 0., 0., 0., 0., 255.]
        );
        assert!(font_morphology(&rgb, 0).is_none());
        assert!(font_morphology(&rgb[1..], 6).is_none());
        assert_eq!(median(&mut [4., 7., 3., 1.]), 3.5);
    }

    #[test]
    fn inner_and_border_distances_match_the_scalar_walk() {
        for w in 1..27 {
            for height in [1, 2, 3, 7, 27, 65] {
                for period in [0, 5, 47, 179] {
                    let labels: Vec<_> = (0..w * height)
                        .map(|i| i32::from(period == 0 || (i * 211 + i / 9 + 9) % period != 0))
                        .collect();
                    let mut expected: Vec<_> = labels
                        .iter()
                        .map(|&n| if n == 0 { 0. } else { f32::MAX })
                        .collect();
                    for i in 0..expected.len() {
                        relax(&mut expected, w, i, 1)
                    }
                    for i in (0..expected.len()).rev() {
                        relax(&mut expected, w, i, -1)
                    }
                    assert_eq!(stroke_distances(&labels, w), expected);
                }
            }
        }
    }

    #[test]
    fn chamfer_uses_knight_steps_at_single_precision() {
        let mut labels = [1; 25];
        labels[0] = 0;
        let d = stroke_distances(&labels, 5);
        assert_eq!(d[7], KNIGHT);
        assert_eq!(d[6], DIAGONAL);
        assert_eq!(d[10], 2.);
        labels.reverse();
        let mut reverse = stroke_distances(&labels, 5);
        reverse.reverse();
        assert_eq!(d, reverse);
    }
}
