//! Per-letter descriptors from the editorial palette. OpenCV supplies its
//! exact Otsu mask and padded L2 distance map. No approximation of either
//! the scan kernel or the sampled distribution is required.
use super::linear;

const MAX_SIDE: usize = 256;
const BORDER: usize = 2;

// The worker sums contiguous float64 images in eight lanes with pairwise
// subdivision above 128 elements. Preserve even the last bit before the
// sequence-level median. Tiles are bounded to one reduction buffer.
fn sum(pixels: &[u8], term: &impl Fn(u8) -> f64) -> f64 {
    if pixels.len() > 128 {
        let (left, right) = pixels.split_at((pixels.len() / 2) & !7);
        return sum(left, term) + sum(right, term);
    }
    let (chunks, tail) = pixels.as_chunks::<8>();
    let mut lanes = [0.; 8];
    for chunk in chunks {
        for (value, &p) in lanes.iter_mut().zip(chunk) {
            *value += term(p);
        }
    }
    let [a, b, c, d, e, f, g, h] = lanes;
    let total = ((a + b) + (c + d)) + ((e + f) + (g + h));
    tail.iter().fold(total, |v, &p| v + term(p))
}

fn moments(tile: &[u8]) -> (f64, f64) {
    let n = tile.len() as f64;
    let scale = |v| f64::from(v) / 255.;
    let mean = sum(tile, &scale) / n;
    let variance = sum(tile, &|v| {
        let d = scale(v) - mean;
        d * d
    }) / n;
    (mean, variance.sqrt())
}

fn lengths(values: &[u32], em: usize, output: &mut [f64]) {
    let limit = values.len();
    let cutoff = (0..limit)
        .find(|&n| n as f64 / em as f64 >= 0.45)
        .unwrap_or(limit);
    let short = &values[..cutoff];
    let count = short.iter().sum::<u32>() as usize;
    if count == 0 {
        output.fill(0.);
        return;
    }
    let resolve = |mut rank: usize| {
        for (i, &v) in short.iter().enumerate() {
            if rank < v as usize {
                return i as f64 / em as f64;
            }
            rank -= v as usize;
        }
        0.
    };
    for (value, q) in output.iter_mut().zip([0.2, 0.5, 0.8]) {
        *value = linear(count, q, resolve);
    }
}

fn radii(dist: &[f32], width: usize, em: usize, out: &mut [f64]) -> Option<()> {
    let stride = width + 2 * BORDER;
    let height = dist.len() / stride - 2 * BORDER;
    let mut samples = Vec::new();
    let mut ones = 0;
    for y in BORDER..height + BORDER {
        let line = y * stride;
        for i in line + BORDER..line + BORDER + width {
            let v = dist[i];
            if v <= 0. {
                continue;
            }
            let maximum = [i - stride, i, i + stride].into_iter().fold(0f32, |m, j| {
                m.max(dist[j - 1]).max(dist[j]).max(dist[j + 1])
            });
            if v >= maximum - 0.001 {
                samples.push(2. * v / em as f32);
                ones += usize::from(v == 1.);
            }
        }
    }
    if samples.is_empty() {
        return None;
    }
    samples.sort_unstable_by(f32::total_cmp);
    for (dst, q) in out.iter_mut().zip([0.1, 0.35, 0.6, 0.85, 0.95]) {
        *dst = linear(samples.len(), q, |i| samples[i]);
    }
    out[5] = ones as f64 / samples.len() as f64;
    Some(())
}

// A pixel survives elliptical erosion iff each row of the kernel fits
// into that row's ink run about x. Reuse the symmetric horizontal reach
// map for all three radii instead of allocating three eroded bitmaps.
fn erosion(width: usize, reach: &[u16], radius: usize) -> usize {
    let height = reach.len() / width;
    if 2 * radius >= width.min(height) {
        return 0;
    }
    let rr = (radius * radius) as f64;
    let scale = 1.0 / rr;
    let spans: Vec<_> = (1..=radius)
        .map(|dy| {
            let dx = (radius as f64 * ((rr - (dy * dy) as f64) * scale).sqrt()).round_ties_even();
            (dy * width, dx as u16)
        })
        .collect();
    let mut total = 0;
    for y in radius..height - radius {
        for i in y * width + radius..(y + 1) * width - radius {
            if reach[i] > radius as u16
                && spans
                    .iter()
                    .all(|&(offset, dx)| reach[i - offset] > dx && reach[i + offset] > dx)
            {
                total += 1;
            }
        }
    }
    total
}

/// Return 20 features, or zero for an empty letter. Padding belongs to
/// the distance image only. Larger prints keep the portable path.
pub fn strokes(
    width: usize,
    tile: &[u8],
    mask: &[u8],
    dist: &[f32],
    out: &mut [f64],
) -> Option<usize> {
    let height = crate::ocr::shape(tile.len(), width)?;
    if width.max(height) > MAX_SIDE
        || tile.len() > 8192
        || mask.len() != tile.len()
        || out.len() != 20
        || dist.len() != (width + 2 * BORDER) * (height + 2 * BORDER)
        || !dist.iter().all(|v| v.is_finite() && *v >= 0.)
    {
        return None;
    }
    let em = width.max(height);
    let mut reach = vec![0u16; mask.len()];
    let mut across = [0u32; MAX_SIDE + 1];
    let mut along = [0u32; MAX_SIDE + 1];
    let mut column = [0usize; MAX_SIDE];
    let (mut x0, mut y0, mut x1, mut y1) = (width, height, 0, 0);
    let mut count = 0;
    for (y, (row, dst)) in mask
        .chunks_exact(width)
        .zip(reach.chunks_exact_mut(width))
        .enumerate()
    {
        let mut start = 0;
        for (x, &v) in row.iter().enumerate() {
            if v != 0 {
                count += 1;
                x0 = x0.min(x);
                x1 = x1.max(x + 1);
                y0 = y0.min(y);
                y1 = y + 1;
                column[x] += 1;
            } else {
                if column[x] != 0 {
                    along[column[x]] += 1;
                    column[x] = 0;
                }
                if x > start {
                    run(&mut dst[start..x], &mut across);
                }
                start = x + 1;
            }
        }
        if width > start {
            run(&mut dst[start..], &mut across);
        }
    }
    if count < 4 {
        return Some(0);
    }
    for &n in &column[..width] {
        if n > 0 {
            along[n] += 1;
        }
    }
    let (mean, std) = moments(tile);
    out[..5].copy_from_slice(&[
        mean,
        std,
        width.min(height) as f64 / em as f64,
        (x1 - x0) as f64 / width as f64,
        (y1 - y0) as f64 / height as f64,
    ]);
    radii(dist, width, em, &mut out[5..11])?;
    lengths(&across[..=width], em, &mut out[11..14]);
    lengths(&along[..=height], em, &mut out[14..17]);
    let mut previous = (0, 0);
    for (v, fraction) in out[17..].iter_mut().zip([0.035, 0.065, 0.11]) {
        let radius = ((em as f64 * fraction).round_ties_even() as usize).max(1);
        if radius != previous.0 {
            previous = (radius, erosion(width, &reach, radius));
        }
        *v = previous.1 as f64 / count as f64;
    }
    Some(20)
}

fn run(segment: &mut [u16], hist: &mut [u32]) {
    let n = segment.len();
    hist[n] += 1;
    for (x, r) in segment.iter_mut().enumerate() {
        *r = (x + 1).min(n - x) as u16;
    }
}
