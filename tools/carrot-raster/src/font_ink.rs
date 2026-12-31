//! Polarity-neutral measurements for font matching. This grayscale
//! classifier is separate from the colour mask used by the model itself.
use crate::components::{Component, Neighbors, Run, plane, scan};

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

pub(crate) fn classify(hist: &[u32; 256], n: usize) -> Polarity {
    let threshold = threshold(hist, n);
    let count = hist[..=threshold as usize].iter().sum::<u32>() as usize;
    Polarity {
        threshold,
        dark: count <= n - count,
    }
}

fn rgb_gray(rgb: &[u8], mode: Grayscale, gray: &mut [u8]) -> Polarity {
    let mut hist = [0; 256];
    for (p, dst) in rgb.as_chunks::<3>().0.iter().zip(gray.iter_mut()) {
        *dst = mode.convert(p);
        hist[*dst as usize] += 1;
    }
    classify(&hist, gray.len())
}

fn scan_ink(
    gray: &[u8],
    width: usize,
    ink: Polarity,
    visit: impl FnMut(Component, &[Run]) -> Option<()>,
) -> Option<()> {
    let mut mask = plane(gray.len())?;
    for (&value, bit) in gray.iter().zip(&mut mask) {
        *bit = u8::from((value <= ink.threshold) == ink.dark);
    }
    scan(&mut mask, width, Neighbors::Eight, 3, visit)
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
    let height = crop_shape(rgb.len(), width)?;
    if words.len() < 2 || gray.len() != height * width || labels.len() != gray.len() {
        return None;
    }
    let mut count = 0;
    let state = rgb_gray(rgb, mode, gray);
    labels.fill(0);
    scan_ink(gray, width, state, |part, runs| {
        for run in runs {
            labels[run.range()].fill((count + 1) as i32);
        }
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

// One bit per selected pixel, without row padding. Sentence crops can be
// very narrow and most of their cells are background. Independent scan
// runs can arrive out of order, so visit by pixel offset for both sweeps
// and for the exact f64 component reductions.
struct StrokePixels(Vec<u64>);

impl StrokePixels {
    fn new(len: usize) -> Self {
        Self(vec![0; len.div_ceil(64)])
    }

    fn include(&mut self, range: std::ops::Range<usize>) {
        let mut at = range.start;
        while at < range.end {
            let count = (64 - at % 64).min(range.end - at);
            self.0[at / 64] |= (u64::MAX >> (64 - count)) << (at % 64);
            at += count;
        }
    }

    fn visit(&self, back: bool, mut apply: impl FnMut(usize)) {
        for step in 0..self.0.len() {
            let block = if back { self.0.len() - 1 - step } else { step };
            let mut bits = self.0[block];
            while bits != 0 {
                let bit = if back {
                    63 - bits.leading_zeros()
                } else {
                    bits.trailing_zeros()
                };
                if back {
                    bits ^= 1 << bit;
                } else {
                    bits &= bits - 1;
                }
                apply(block * 64 + bit as usize);
            }
        }
    }

    // OpenCV DIST_L2 mask size 5 uses the knight offsets as well as
    // cardinal and diagonal neighbors. Omitted cells stay at distance 0.
    fn distances(&self, len: usize, width: usize) -> Vec<f32> {
        let mut values = vec![0.; len];
        for back in [false, true] {
            // Visits are monotone. Advance the row origin once per row,
            // even across empty rows, without dividing at every stroke.
            let mut top = if back { len - width } else { 0 };
            self.visit(back, |i| {
                // Forward neighbors precede i in raster order, so the
                // sentinel need only be written when a stroke is reached.
                if !back {
                    values[i] = f32::MAX;
                } else if values[i] <= 1. {
                    return;
                }
                if back {
                    while i < top {
                        top -= width;
                    }
                } else {
                    while i >= top + width {
                        top += width;
                    }
                }
                let x = i - top;
                let rows = if back {
                    i + 2 * width < len
                } else {
                    i >= 2 * width
                };
                if rows && x >= 2 && x + 2 < width {
                    relax_inner(&mut values, width, i, back);
                } else {
                    relax(&mut values, width, i, if back { -1 } else { 1 });
                }
            });
        }
        values
    }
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
    let state = rgb_gray(rgb, Grayscale::OpenCv, &mut gray);
    measure_gray(&gray, width, state)
}

pub(crate) fn measure_gray(gray: &[u8], width: usize, state: Polarity) -> Option<[f64; 9]> {
    let mut labels = plane(gray.len())?;
    let mut high = Vec::<u8>::new();
    let mut pixels = StrokePixels::new(gray.len());
    let mut parts = Vec::new();
    scan_ink(gray, width, state, |part, runs| {
        // The bit plane distinguishes background from component zero.
        // Reserve the second byte plane only from component 257 on.
        // All 65,536 previously accepted identifiers still fit.
        let id = u16::try_from(parts.len()).ok()?;
        let [lo, hi] = id.to_le_bytes();
        if hi != 0 && high.is_empty() {
            high = plane(gray.len())?;
        }
        for run in runs {
            labels[run.range()].fill(lo);
            if hi != 0 {
                high[run.range()].fill(hi);
            }
            pixels.include(run.range());
        }
        parts.push(part);
        Some(())
    })?;
    let distances = pixels.distances(gray.len(), width);
    let mut sums = vec![0.; parts.len()];
    let (mut distance, mut light) = (0., 0u64);
    pixels.visit(false, |i| {
        let d = f64::from(distances[i]);
        distance += d;
        light += u64::from(gray[i]);
        let id = u16::from_le_bytes([labels[i], high.get(i).copied().unwrap_or(0)]);
        sums[usize::from(id)] += d;
    });
    let count = parts.iter().map(|c| c.area).sum::<usize>();
    let paper = gray.iter().map(|&v| u64::from(v)).sum::<u64>() - light;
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
        mean(light as f64, count),
        mean(paper as f64, gray.len() - count),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke_distances(labels: &[i32], width: usize) -> Vec<f32> {
        let mut pixels = StrokePixels::new(labels.len());
        for (i, &id) in labels.iter().enumerate() {
            if id != 0 {
                pixels.include(i..i + 1);
            }
        }
        pixels.distances(labels.len(), width)
    }

    #[test]
    fn strokes_keep_raster_order_across_component_runs_and_word_boundaries() {
        let mut pixels = StrokePixels::new(300);
        let runs = [186..265, 61..79, 268..269, 0..29, 104..143];
        for run in &runs {
            pixels.include(run.clone());
        }
        let mut expected: Vec<_> = runs.into_iter().flatten().collect();
        expected.sort_unstable();
        for back in [false, true] {
            let mut got = Vec::new();
            pixels.visit(back, |i| got.push(i));
            assert_eq!(got, expected);
            expected.reverse();
        }
    }

    #[test]
    fn stroke_averages_keep_the_component_after_each_byte_boundary() {
        for count in [255, 256, 257, 511, 512, 513] {
            let w = 6 * count;
            let mut gray = vec![255; w * 5];
            for i in 0..count {
                for y in 1..4 {
                    let index = y * w + i * 6 + 1;
                    gray[index..index + 3].fill(0);
                }
            }
            let state = Polarity {
                threshold: 0,
                dark: true,
            };
            let metrics = measure_gray(&gray, w, state).unwrap();
            assert_eq!(metrics[3], count as f64);
            assert_eq!(metrics[4], 10. / 9.);
            assert_eq!(metrics[5], 10. / 9.);
        }
    }

    #[test]
    fn zero_based_labels_retain_the_last_valid_component() {
        let state = Polarity {
            threshold: 0,
            dark: true,
        };
        let gray = [0, 0, 0, 255].repeat(65537);
        let kept = &gray[..4 * 65536];
        let stats = measure_gray(kept, kept.len(), state).unwrap();
        assert_eq!(stats[2], (3 * 65536) as f64);
        assert_eq!(stats[3], 65536.);
        assert_eq!(&stats[7..], &[0., 255.]);
        assert_eq!(measure_gray(&gray, gray.len(), state), None);
    }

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
