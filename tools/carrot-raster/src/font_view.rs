//! Colour foreground and SigLIP model views for the font selector.
//! Grayscale measurements intentionally live in a separate module.
use crate::{
    components::{Neighbors, plane, scan},
    font_ink::crop_shape,
};

const SIDE: usize = 224;
const PLANE: usize = SIDE * SIDE;

fn border_color(rgb: &[[u8; 3]], width: usize, height: usize) -> [i32; 3] {
    let mut channels = [[0usize; 256]; 3];
    let mut count = 0;
    let mut add = |i: usize| {
        for (channel, &v) in channels.iter_mut().zip(&rgb[i]) {
            channel[v as usize] += 1;
        }
        count += 1;
    };
    for x in 0..width {
        add(x);
        if height > 1 {
            add((height - 1) * width + x);
        }
    }
    for y in 1..height - 1 {
        add(y * width);
        if width > 1 {
            add(y * width + width - 1);
        }
    }
    // Twice the median preserves the half-integer background exactly.
    channels.map(|hist| {
        let level = |rank| {
            let mut n = 0;
            for (value, samples) in hist.iter().enumerate() {
                n += samples;
                if n > rank {
                    return value as i32;
                }
            }
            255
        };
        level((count - 1) / 2) + level(count / 2)
    })
}

fn color_distance(pixel: [u8; 3], background: [i32; 3]) -> Option<u8> {
    let [r, g, b] = std::array::from_fn(|i| (2 * i32::from(pixel[i]) - background[i]).abs());
    if r == g && g == b {
        // Math.hypot scales by the maximum argument first. The explicit
        // normalization matters at exactly half a gray level.
        if r % 2 == 0 {
            return Some((r / 2) as u8);
        }
        let len = 3f64.sqrt() * (r as f64 / 2.);
        return Some((len / (3f64 * 255. * 255.).sqrt() * 255.).round() as u8);
    }
    let d2 = r * r + g * g + b * b;
    // d^2 = d2/12. At an exact half-integer the host's compensated
    // three-channel hypot can round to either side. Defer the entire crop
    // in this rare case rather than shifting one pixel of the model input.
    if d2 % 12 == 3 {
        let z = (d2 / 3).isqrt();
        if 3 * z * z == d2 {
            return None;
        }
    }
    Some((f64::from(d2) / 12.).sqrt().round() as u8)
}

// The colour-distance threshold uses counts, unlike the grayscale OpenCV
// loop. Both the inclusive threshold and its floor are part of the recipe.
fn threshold(hist: &[u32; 256], n: usize) -> u8 {
    let total = hist
        .iter()
        .enumerate()
        .map(|(i, &v)| i * v as usize)
        .sum::<usize>();
    let mut weight = 0;
    let mut sum = 0;
    let mut best = -1.;
    let mut chosen = 0;
    for (i, &count) in hist[..255].iter().enumerate() {
        weight += count as usize;
        if weight == 0 {
            continue;
        }
        let rest = n - weight;
        if rest == 0 {
            break;
        }
        sum += i * count as usize;
        let diff = sum as f64 / weight as f64 - (total - sum) as f64 / rest as f64;
        let variance = weight as f64 * rest as f64 * (diff * diff);
        if variance > best {
            best = variance;
            chosen = i as u8;
        }
    }
    chosen.max(10)
}

/// Return false for a completed but empty or unreliable selection. None
/// requests the portable path, including numerical boundary cases.
pub fn font_foreground(rgb: &[u8], width: usize, output: &mut [u8]) -> Option<bool> {
    let height = crop_shape(rgb.len(), width)?;
    let pixels = width * height;
    if output.len() != pixels {
        return None;
    }
    let source = rgb.as_chunks::<3>().0;
    let background = border_color(source, width, height);
    let mut hist = [0; 256];
    let mut work = plane(pixels)?;
    for (&pixel, v) in source.iter().zip(work.iter_mut()) {
        *v = color_distance(pixel, background)?;
        hist[*v as usize] += 1;
    }
    let limit = threshold(&hist, pixels);
    let mut selected = 0;
    for v in &mut work {
        *v = u8::from(*v >= limit);
        selected += usize::from(*v);
    }
    if !(0.003..=0.78).contains(&(selected as f64 / pixels as f64)) {
        return Some(false);
    }
    output.fill(0);
    let mut kept = 0;
    scan(&mut work, width, Neighbors::Four, 1, |part, runs| {
        let edges = usize::from(part.left == 0)
            + usize::from(part.top == 0)
            + usize::from(part.right == width)
            + usize::from(part.bottom == height);
        if edges < 3 || part.area as f64 / pixels as f64 <= 0.08 {
            for r in runs {
                output[r.range()].fill(1);
            }
            kept += part.area;
        }
        Some(())
    })?;
    Some(kept as f64 / pixels as f64 >= 0.002)
}

#[derive(Clone, Copy)]
struct Kernel<'a> {
    first: usize,
    taps: &'a [f64],
}

fn integer(v: f64, limit: usize) -> Option<usize> {
    (v.is_finite() && v >= 0. && v <= limit as f64 && v.fract() == 0.).then_some(v as usize)
}

// The host supplies its exact Lanczos taps. The transcendental results
// can vary between JavaScript and the native math libraries on each OS.
// Reject non-monotone filters before using the rolling row cache.
fn kernels<'a>(packed: &mut &'a [f64], source: usize, target: usize) -> Option<Vec<Kernel<'a>>> {
    let mut result = Vec::with_capacity(target);
    let mut previous = 0;
    for _ in 0..target {
        let first = integer(*packed.first()?, source)?;
        let n = integer(*packed.get(1)?, source)?;
        if n == 0 || first + n > source || first < previous {
            return None;
        }
        let taps = packed.get(2..2 + n)?;
        if !taps.iter().all(|v| v.is_finite()) {
            return None;
        }
        result.push(Kernel { first, taps });
        previous = first;
        *packed = &packed[n + 2..];
    }
    Some(result)
}

fn sample_across(line: &[[u8; 3]], columns: &[Kernel<'_>], channel: usize, out: &mut [f32]) {
    for (sample, kernel) in out.iter_mut().zip(columns) {
        let mut sum = 0f32;
        for (pixel, &tap) in line[kernel.first..].iter().zip(kernel.taps) {
            // The model input rounds to f32 after each multiply-add.
            sum = (f64::from(sum) + f64::from(pixel[channel]) * tap) as f32;
        }
        *sample = sum;
    }
}

struct RowCache {
    tags: Vec<usize>,
    samples: Vec<f32>,
}

impl RowCache {
    fn new(width: usize, rows: &[Kernel<'_>]) -> Option<Self> {
        let capacity = rows.iter().map(|row| row.taps.len()).max()?;
        let len = capacity.checked_mul(width)?;
        if len > 4 * 1024 * 1024 {
            return None;
        }
        Some(Self {
            tags: vec![usize::MAX; capacity],
            samples: vec![0.; len],
        })
    }
    fn row(
        &mut self,
        index: usize,
        line: &[[u8; 3]],
        columns: &[Kernel<'_>],
        channel: usize,
    ) -> &[f32] {
        let slot = index % self.tags.len();
        let at = slot * columns.len();
        let target = &mut self.samples[at..at + columns.len()];
        if self.tags[slot] != index {
            sample_across(line, columns, channel, target);
            self.tags[slot] = index;
        }
        target
    }
}

/// Write one centered, white-padded RGB view. Only the source rows needed
/// for one vertical footprint are cached. Identical RGB channels share a pass.
pub fn font_view(rgb: &[u8], width: usize, mut packed: &[f64], output: &mut [f32]) -> bool {
    let Some(height) = crop_shape(rgb.len(), width) else {
        return false;
    };
    if output.len() != 3 * PLANE || packed.len() < 3 {
        return false;
    }
    let (Some(w), Some(h)) = (integer(packed[0], SIDE), integer(packed[1], SIDE)) else {
        return false;
    };
    if w == 0 || h == 0 || !matches!(packed[2], 1. | 3.) {
        return false;
    }
    let count = packed[2] as usize;
    packed = &packed[3..];
    let Some(columns) = kernels(&mut packed, width, w) else {
        return false;
    };
    let Some(rows) = kernels(&mut packed, height, h) else {
        return false;
    };
    if !packed.is_empty() {
        return false;
    }
    let Some(mut cache) = RowCache::new(w, &rows) else {
        return false;
    };
    let source = rgb.as_chunks::<3>().0;
    let margin = ((SIDE - h) / 2) * SIDE + (SIDE - w) / 2;
    let mut sums = [0f32; SIDE];
    output[..count * PLANE].fill(1.);
    for channel in 0..count {
        cache.tags.fill(usize::MAX);
        for (y, filter) in rows.iter().enumerate() {
            sums[..w].fill(0.);
            for (offset, &weight) in filter.taps.iter().enumerate() {
                let index = filter.first + offset;
                let line = &source[index * width..][..width];
                let values = cache.row(index, line, &columns, channel);
                for (sum, &v) in sums.iter_mut().zip(values) {
                    *sum = (f64::from(*sum) + f64::from(v) * weight) as f32;
                }
            }
            let start = channel * PLANE + margin + y * SIDE;
            for (dst, &v) in output[start..start + w].iter_mut().zip(&sums) {
                *dst = (f64::from(v) / 127.5 - 1.).clamp(-1., 1.) as f32;
            }
        }
    }
    if count == 1 {
        output.copy_within(..PLANE, PLANE);
        output.copy_within(..PLANE, 2 * PLANE);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn colour_mask_excludes_a_border_but_retains_the_interior_mark() {
        let mut rgb = vec![255; 3 * 20 * 20];
        for y in 0..20 {
            for x in 0..20 {
                if (x < 2 || ((y == 0 || y == 19) && x <= 5)) || (x == 12 && (7..12).contains(&y)) {
                    rgb[3 * (y * 20 + x)..][..3].fill(2);
                }
            }
        }
        let mut out = vec![2; 400];
        assert_eq!(font_foreground(&rgb, 20, &mut out), Some(true));
        assert_eq!(out.iter().filter(|&&v| v == 1).count(), 5);
        assert_eq!(font_foreground(&[31; 12], 2, &mut [0; 4]), Some(false));
        assert_eq!(font_foreground(&rgb, 20, &mut out[..399]), None);
        assert_eq!(color_distance([2, 2, 2], [2, 2, 2]), Some(1));
    }

    #[test]
    fn keeps_half_integer_medians_and_unscaled_colour_values() {
        let colors = [[7, 19, 128], [8, 21, 129]];
        assert_eq!(border_color(&colors, 1, 2), [15, 40, 257]);
        assert_eq!(border_color(&colors, 2, 1), [15, 40, 257]);
        let mut out = vec![0.; PLANE * 3];
        let p = [1., 1., 3., 0., 2., 0.5, 0.5, 0., 1., 1.];
        assert!(font_view(&[0, 0, 0, 255, 200, 0], 2, &p, &mut out));
        let at = 111 * SIDE + 111;
        assert_eq!(out[at], 0.);
        assert_eq!(out[PLANE + at], (100. / 127.5 - 1.) as f32);
        assert_eq!(out[2 * PLANE + at], -1.);
        assert_eq!(out[at - 1], 1.);
        assert!(!font_view(&[0; 6], 2, &p[..9], &mut out));
        assert!(!font_view(&[0; 6], 2, &p, &mut out[1..]));
        let mut partial = p;
        partial[4] = f64::NAN;
        assert!(!font_view(&[0; 6], 2, &partial, &mut out));
        assert_eq!(out[at], 0.);
    }
}
