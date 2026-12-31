//! Exact photometry for rectangular views of a strided BGRA page.
//! The caller chooses the sampling step, thresholds and retry policy.

pub(crate) fn rows(
    input: &[u8],
    stride: usize,
    width: usize,
    pixels: usize,
) -> Option<(usize, usize)> {
    if width == 0 || stride < width || pixels == 0 || !pixels.is_multiple_of(width) {
        return None;
    }
    let height = pixels / width;
    let pitch = stride.checked_mul(4)?;
    let length = pitch.checked_mul(height - 1)?.checked_add(width * 4)?;
    (input.len() == length).then_some((height, pitch))
}

/// Dispatch once per crop. These loops contain no intrinsics: each version
/// runs the same arithmetic, with wider auto-vectorization on AVX2 CPUs.
#[inline]
pub(crate) fn raster_rows<T>(rows: impl FnOnce() -> T) -> T {
    #[cfg(target_arch = "x86_64")]
    if is_x86_feature_detected!("avx2") {
        #[target_feature(enable = "avx2")]
        fn wide<T>(rows: impl FnOnce() -> T) -> T {
            rows()
        }
        // SAFETY: the CPU feature was checked before entering this version.
        return unsafe { wide(rows) };
    }
    rows()
}

pub(crate) fn tone_rows<T>(
    page: &[u8],
    pitch: usize,
    width: usize,
    out: &mut [T],
    sample: impl Fn(&[u8; 4]) -> T,
) {
    #[inline(always)]
    fn fill<T>(
        page: &[u8],
        pitch: usize,
        width: usize,
        out: &mut [T],
        sample: impl Fn(&[u8; 4]) -> T,
    ) {
        for (row, tones) in page.chunks(pitch).zip(out.chunks_exact_mut(width)) {
            let (pixels, _) = row[..width * 4].as_chunks::<4>();
            for (p, tone) in pixels.iter().zip(tones) {
                *tone = sample(p);
            }
        }
    }
    raster_rows(|| fill(page, pitch, width, out, sample));
}

pub(crate) fn weighted_luma(p: &[u8; 4]) -> u16 {
    29 * u16::from(p[0]) + 150 * u16::from(p[1]) + 77 * u16::from(p[2])
}
pub(crate) fn rounded_luma(p: &[u8; 4]) -> u8 {
    ((weighted_luma(p) + 128) >> 8) as u8
}

/// Integer BGRA lightness used for printed lettering. The sum including
/// rounding fits in u16 (max 65_408). Alpha is intentionally not blended.
pub fn lettering_gray(input: &[u8], stride: usize, width: usize, output: &mut [u8]) -> bool {
    let Some((_, pitch)) = rows(input, stride, width, output.len()) else {
        return false;
    };
    tone_rows(input, pitch, width, output, rounded_luma);
    true
}

pub(crate) fn luminance(pixel: &[u8; 4]) -> f64 {
    f64::from(pixel[2]) * 0.299 + f64::from(pixel[1]) * 0.587 + f64::from(pixel[0]) * 0.114
}

/// Fill a row-major lightness grid and ordered samples. The grid is f32, but
/// rank thresholds use the original f64 values, before rounding for storage.
/// Histograms contain three consecutive banks for red, green and blue.
pub fn sample_pattern(
    input: &[u8],
    stride: usize,
    width: usize,
    step: usize,
    grid: &mut [f32],
    samples: &mut [f64],
    histogram: &mut [u32],
) -> bool {
    let Some((height, pitch)) = rows(input, stride, width, grid.len()) else {
        return false;
    };
    if step == 0
        || width.div_ceil(step) * height.div_ceil(step) != samples.len()
        || samples.len() > u32::MAX as usize
        || histogram.len() != 768
    {
        return false;
    }
    histogram.fill(0);
    let mut index = 0;
    let mut monochrome = true;
    for (y, (row, tones)) in input
        .chunks(pitch)
        .zip(grid.chunks_exact_mut(width))
        .enumerate()
    {
        let (pixels, _) = row[..width * 4].as_chunks::<4>();
        for (tone, p) in tones.iter_mut().zip(pixels) {
            *tone = luminance(p) as f32;
        }
        if !y.is_multiple_of(step) {
            continue;
        }
        for p in pixels.iter().step_by(step) {
            monochrome &= p[0] == p[1] && p[1] == p[2];
            samples[index] = luminance(p);
            index += 1;
            histogram[p[2] as usize] += 1;
            histogram[256 + p[1] as usize] += 1;
            histogram[512 + p[0] as usize] += 1;
        }
    }
    if monochrome && samples.len() >= 256 {
        // The 8-bit bank already contains the exact sorted multiplicities.
        // Re-evaluate luminance in f64 to retain the original threshold on
        // levels whose weighted sum lands a fraction below the integer.
        let mut at = 0;
        for (v, &freq) in histogram[..256].iter().enumerate() {
            if freq == 0 {
                continue;
            }
            let end = at + freq as usize;
            samples[at..end].fill(luminance(&[v as u8; 4]));
            at = end;
        }
    } else {
        samples.sort_unstable_by(f64::total_cmp);
    }
    true
}

pub(crate) fn crosses_edge<T: Copy + Into<f64>>(
    grid: &[T],
    width: usize,
    height: usize,
    x: usize,
    y: usize,
    base: f64,
    threshold: f64,
) -> bool {
    if x > 0 && x + 1 < width && y > 0 && y + 1 < height {
        let start = (y - 1) * width + x - 1;
        let mut index = start;
        // Fixed-width rows let the optimizer remove the inner slice loop.
        for _ in 0..3 {
            let row = &grid[index..index + 3];
            if (base - row[0].into()).abs() >= threshold
                || (base - row[1].into()).abs() >= threshold
                || (base - row[2].into()).abs() >= threshold
            {
                return true;
            }
            index += width;
        }
        return false;
    }
    let left = x.saturating_sub(1);
    let right = (x + 2).min(width);
    let range = y.saturating_sub(1) * width..(y + 2).min(height) * width;
    for row in grid[range].chunks_exact(width) {
        for &other in &row[left..right] {
            if (base - other.into()).abs() >= threshold {
                return true;
            }
        }
    }
    false
}

/// Mark bright/dark edges and sufficiently contrasting dark pixels. The
/// supplied parameters are two luminance cutoffs, the 3x3 edge threshold,
/// three background RGB values and the minimum RGB distance.
pub fn classify_pattern(
    input: &[u8],
    stride: usize,
    width: usize,
    grid: &[f32],
    output: &mut [u8],
    limits: &[f64],
) -> Option<i32> {
    let (height, pitch) = rows(input, stride, width, grid.len())?;
    let &[dark, bright, threshold, red, green, blue, gap] = limits else {
        return None;
    };
    if grid.len() != output.len()
        || grid.len() > i32::MAX as usize
        || !limits.iter().all(|v| v.is_finite())
        || gap < 0.0
    {
        return None;
    }
    let mut count = 0;
    for (y, (row, mask)) in input
        .chunks(pitch)
        .zip(output.chunks_exact_mut(width))
        .enumerate()
    {
        let (pixels, _) = row.as_chunks::<4>();
        for (x, (p, bit)) in pixels.iter().zip(mask.iter_mut()).enumerate() {
            let lum = f64::from(grid[y * width + x]);
            if lum > dark && lum < bright {
                *bit = 0;
                continue;
            }
            let dr = f64::from(p[2]) - red;
            let dg = f64::from(p[1]) - green;
            let db = f64::from(p[0]) - blue;
            let contrast = lum <= dark && (dr * dr + dg * dg + db * db).sqrt() >= gap;
            let selected = contrast || crosses_edge(grid, width, height, x, y, lum, threshold);
            *bit = u8::from(selected);
            count += i32::from(selected);
        }
    }
    Some(count)
}

/// A borrowed BGRA subwindow. Intervening rows keep the page pitch;
/// the final row may end at the right edge of the crop.
#[derive(Clone, Copy)]
pub(crate) struct Frame<'a> {
    pixels: &'a [[u8; 4]],
    stride: usize,
    pub w: usize,
    pub h: usize,
}
impl<'a> Frame<'a> {
    pub(crate) fn page(input: &'a [u8], width: usize) -> Option<Self> {
        let frame = Self::view(input, width, width, input.len() / 4)?;
        (width.max(frame.h) <= 65535).then_some(frame)
    }
    pub(crate) fn view(input: &'a [u8], stride: usize, width: usize, n: usize) -> Option<Self> {
        let (h, _) = rows(input, stride, width, n)?;
        Some(Self {
            pixels: input.as_chunks::<4>().0,
            stride,
            w: width,
            h,
        })
    }
    #[inline]
    pub(crate) fn pixel(self, x: usize, y: usize) -> &'a [u8; 4] {
        &self.pixels[y * self.stride + x]
    }
    #[inline]
    pub(crate) fn at(self, i: usize) -> &'a [u8; 4] {
        self.pixel(i % self.w, i / self.w)
    }
    pub(crate) fn lines(self) -> impl Iterator<Item = &'a [[u8; 4]]> {
        self.pixels
            .chunks(self.stride)
            .map(move |row| &row[..self.w])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integer_and_float_tones_ignore_row_gaps_and_alpha() {
        for w in [1, 7, 16, 31, 32, 39, 65, 138, 512] {
            let stride = w + 9;
            let mut image = vec![0u8; 4 * (stride * 11 + w)];
            let mut gray = vec![0; w * 12];
            let mut tone = vec![0.; w * 12];
            let mut seed = 711u32;
            for v in &mut image {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                *v = (seed >> 24) as u8;
            }
            assert!(lettering_gray(&image, stride, w, &mut gray));
            assert_eq!(
                crate::press::tone(w, &image, &[stride as u32], &mut tone),
                Some(w * 12)
            );
            for i in 0..w * 12 {
                let j = 4 * (i / w * stride + i % w);
                let sum = 29 * u32::from(image[j])
                    + 150 * u32::from(image[j + 1])
                    + 77 * u32::from(image[j + 2]);
                assert_eq!(gray[i], ((sum + 128) / 256) as u8);
                assert_eq!(tone[i], sum as f32 / 256.);
            }
        }
    }

    #[test]
    fn lettering_uses_integer_rounding_and_ignores_alpha_and_stride_padding() {
        let raw = [
            0, 0, 0, 255, 255, 255, 255, 0, 0, 255, 0, 64, 53, 11, 254, 26, 255, 0, 0, 7, 0, 0,
            255, 0, 128, 0, 0, 1,
        ];
        let mut gray = [205; 6];
        for (stride, width) in [(3, 3), (2, 3), (0, 0), (usize::MAX, 3)] {
            assert!(!lettering_gray(&raw, stride, width, &mut gray));
        }
        assert_eq!(gray, [205; 6]);
        assert!(lettering_gray(&raw, 4, 3, &mut gray));
        assert_eq!(gray, [0, 255, 149, 29, 77, 15]);
    }

    #[test]
    fn preserves_original_sample_precision_and_skips_inter_row_pixels() {
        // Each of the first two rows ends with one off-crop blue pixel.
        let mut input = [0u8; 44];
        for (i, p) in input.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            p.copy_from_slice(&[
                if i % 4 == 3 { 255 } else { 0 },
                i as u8,
                ((10 - i) * 2) as u8,
                if i % 2 == 0 { 0 } else { 255 },
            ]);
        }
        let mut grid = [0.; 9];
        let mut samples = [0.; 4];
        let mut histogram = [11; 768];
        assert!(sample_pattern(
            &input,
            4,
            3,
            2,
            &mut grid,
            &mut samples,
            &mut histogram
        ));
        let tone = |i: usize| (20 - 2 * i) as f64 * 0.299 + i as f64 * 0.587;
        assert_eq!(grid, [0, 1, 2, 4, 5, 6, 8, 9, 10].map(|i| tone(i) as f32));
        assert_eq!(samples, [10, 8, 2, 0].map(tone));
        assert_ne!(samples[0], f64::from(grid[8]));
        assert_eq!(histogram[512], 4);
        assert_eq!(histogram[767], 0);
        assert_eq!(histogram[16], 1);
        assert_eq!(histogram[256 + 8], 1);
        assert_eq!(histogram.iter().sum::<u32>(), 12);
    }

    #[test]
    fn classifies_inclusive_cutoffs_on_both_edges_of_a_single_row() {
        let mut image = [0; 24];
        image[2] = 34;
        let limits = [100., 150., 50., 0., 0., 0., 34.];
        let grid = [100., 100., 101., 149., 100., 150.];
        let mut bits = [88; 6];
        assert_eq!(
            classify_pattern(&image, 6, 6, &grid, &mut bits, &limits),
            Some(3)
        );
        assert_eq!(bits, [1, 0, 0, 0, 1, 1]);
        image[2] = 33;
        assert_eq!(
            classify_pattern(&image, 1, 1, &grid, &mut bits, &limits),
            Some(2)
        );
        assert_eq!(bits, [0, 0, 0, 0, 1, 1]);
    }

    #[test]
    fn malformed_geometry_and_thresholds_leave_outputs_untouched() {
        let input = [0; 24];
        let mut grid = [4.; 6];
        let mut hist = [23; 768];
        let mut samples = [1.; 6];
        for (stride, width, step) in [
            (3, 0, 1),
            (2, 3, 1),
            (4, 3, 1),
            (3, 3, 0),
            (3, 3, 2),
            (3, 4, 1),
            (usize::MAX, 3, 1),
        ] {
            assert!(!sample_pattern(
                &input,
                stride,
                width,
                step,
                &mut grid,
                &mut samples,
                &mut hist
            ));
        }
        assert!(!sample_pattern(
            &input,
            3,
            3,
            1,
            &mut grid,
            &mut samples,
            &mut hist[..767]
        ));
        assert_eq!(grid, [4.; 6]);
        assert_eq!(hist, [23; 768]);
        assert_eq!(samples, [1.; 6]);
        let mut output = [7; 6];
        for limits in [&[0.; 6][..], &[f64::NAN; 7][..], &[-1.; 7][..]] {
            assert_eq!(
                classify_pattern(&input, 3, 3, &grid, &mut output, limits),
                None
            );
        }
        assert_eq!(
            classify_pattern(&input, 3, 3, &grid, &mut output[..5], &[0.; 7]),
            None
        );
        assert_eq!(
            classify_pattern(&input[..22], 3, 3, &grid, &mut output, &[0.; 7]),
            None
        );
        assert_eq!(output, [7; 6]);
    }
}
