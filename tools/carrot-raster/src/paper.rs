//! Fit a smooth BGR field from unprinted rows or columns on both sides
//! of dialogue. Acceptance uses only pixels inside the proposed word.
use crate::pattern::rows;
use std::ops::Range;

type Color = [u8; 3];

#[derive(Clone, Copy)]
struct Axis {
    lines: usize,
    length: usize,
    lo: usize,
    hi: usize,
    along: usize,
    across: usize,
    byte_step: usize,
    line_step: usize,
}

struct Bank {
    row: usize,
    left: Color,
    right: Color,
}

struct Surface {
    axis: Axis,
    known: Vec<Bank>,
}

impl Axis {
    fn new(width: usize, height: usize, pitch: usize, word: [usize; 4], vertical: bool) -> Self {
        let [x, y, w, h] = word;
        if vertical {
            Self {
                lines: width,
                length: height,
                lo: y,
                hi: y + h,
                along: width,
                across: 1,
                byte_step: pitch,
                line_step: 4,
            }
        } else {
            Self {
                lines: height,
                length: width,
                lo: x,
                hi: x + w,
                along: 1,
                across: width,
                byte_step: 4,
                line_step: pitch,
            }
        }
    }

    fn sample(
        &self,
        page: &[u8],
        start: usize,
        span: Range<usize>,
        scratch: &mut Vec<u8>,
    ) -> Option<Color> {
        let pixel = |i| start + i * self.byte_step;
        let first = &page[pixel(span.start)..][..3];
        let mut equal = 0;
        let mut gray = true;
        let mut noisy = 0;
        let limit = 0.21 * span.len() as f64;
        scratch.clear();
        for i in span.clone() {
            let sample = &page[pixel(i)..][..4];
            if sample[3] != 255 {
                return None;
            }
            let difference = residual(first, sample);
            equal += usize::from(difference == 0);
            noisy += usize::from(difference > 7);
            gray &= sample[0] == sample[1] && sample[0] == sample[2];
            scratch.push(sample[0]);
        }
        // A strict majority fixes the upper median of all three channels.
        // In flat balloons this also completes the noise test in one pass.
        if equal > span.len() / 2 {
            return ((noisy as f64) <= limit).then(|| [first[0], first[1], first[2]]);
        }
        let mut median = [*scratch.select_nth_unstable(span.len() / 2).1; 3];
        if !gray {
            for (c, value) in median.iter_mut().enumerate().skip(1) {
                scratch.clear();
                scratch.extend(span.clone().map(|i| page[pixel(i) + c]));
                *value = *scratch.select_nth_unstable(span.len() / 2).1;
            }
        }
        let mut noisy = 0;
        for i in span {
            let at = pixel(i);
            if (0..3).any(|c| median[c].abs_diff(page[at + c]) > 7) {
                noisy += 1;
                if noisy as f64 > limit {
                    return None;
                }
            }
        }
        Some(median)
    }

    fn measure(self, page: &[u8]) -> Option<Option<Surface>> {
        if self.lo < 8 || self.length - self.hi < 8 {
            return Some(None);
        }
        let mut scratch = Vec::new();
        scratch
            .try_reserve_exact(self.lo.max(self.length - self.hi))
            .ok()?;
        let mut known = Vec::new();
        known.try_reserve_exact(self.lines).ok()?;
        let required = self.lines as f64 * 0.65;
        for row in 0..self.lines {
            if ((self.lines - row + known.len()) as f64) < required {
                return Some(None);
            }
            let start = row * self.line_step;
            let Some(left) = self.sample(page, start, 0..self.lo - 3, &mut scratch) else {
                continue;
            };
            let Some(right) = self.sample(page, start, self.hi + 3..self.length, &mut scratch)
            else {
                continue;
            };
            if (0..3).all(|c| left[c].abs_diff(right[c]) <= 36) {
                known.push(Bank { row, left, right });
            }
        }
        Some((known.len() as f64 >= required).then_some(Surface { axis: self, known }))
    }
}

impl Surface {
    // Blend the nearest measured banks across missing rows. Compute each
    // channel in f64 until the final assignment to the eight-bit plane.
    fn render(&self, pixels: &mut [u8]) {
        // When every exposed bank has exactly the same neutral level,
        // interpolation (including a clamped end) cannot change a byte.
        // Fill the plane contiguously even for a vertical fit.
        let shade = self.known[0].left[0];
        if self
            .known
            .iter()
            .all(|bank| bank.left == [shade; 3] && bank.right == [shade; 3])
        {
            pixels.fill(shade);
            return;
        }
        let a = self.axis;
        let mut next = 0;
        let denominator = (a.length + a.hi - a.lo + 6) as f64;
        for row in 0..a.lines {
            while next + 1 < self.known.len() && self.known[next].row < row {
                next += 1;
            }
            let prev = &self.known[next.saturating_sub(1)];
            let following = &self.known[next];
            let blend = ((row as f64 - prev.row as f64) / (following.row - prev.row).max(1) as f64)
                .clamp(0., 1.);
            let mix = |l: u8, r: u8| f64::from(l) * (1. - blend) + f64::from(r) * blend;
            let mut left = [0.; 3];
            let mut slope = [0.; 3];
            for c in 0..3 {
                left[c] = mix(prev.left[c], following.left[c]);
                slope[c] = mix(prev.right[c], following.right[c]) - left[c];
            }
            let base = 3 * row * a.across;
            let gray = left == [left[0]; 3] && slope == [slope[0]; 3];
            if slope == [0.; 3] {
                let color = left.map(|value| value.round() as u8);
                if gray && a.along == 1 {
                    pixels[base..base + 3 * a.length].fill(color[0]);
                } else {
                    for x in 0..a.length {
                        let at = base + 3 * x * a.along;
                        pixels[at..at + 3].copy_from_slice(&color);
                    }
                }
                continue;
            }
            for x in 0..a.length {
                let at = base + 3 * x * a.along;
                let fraction = (((2 * x) as f64 - a.lo as f64 + 4.) / denominator).clamp(0., 1.);
                let sample = |c: usize| (left[c] + fraction * slope[c]).round() as u8;
                let color = if gray {
                    [sample(0); 3]
                } else {
                    [sample(0), sample(1), sample(2)]
                };
                pixels[at..at + 3].copy_from_slice(&color);
            }
        }
    }

    fn stability(&self) -> f64 {
        self.known.len() as f64 / self.axis.lines as f64
    }
}

#[derive(Default)]
struct Evidence {
    matched: usize,
    contrast: usize,
    coloured: usize,
    light: usize,
    dark_paper: usize,
    pale_ink: usize,
}

fn residual(pixel: &[u8], background: &[u8]) -> u8 {
    pixel[0]
        .abs_diff(background[0])
        .max(pixel[1].abs_diff(background[1]))
        .max(pixel[2].abs_diff(background[2]))
}

impl Evidence {
    fn collect(page: &[u8], pitch: usize, width: usize, word: [usize; 4], pixels: &[u8]) -> Self {
        let [x, y, w, h] = word;
        let mut stats = Self::default();
        for row in y..y + h {
            let start = row * pitch + 4 * x;
            let offset = 3 * (row * width + x);
            let source = page[start..start + 4 * w].as_chunks::<4>().0;
            let predicted = pixels[offset..offset + 3 * w].as_chunks::<3>().0;
            for (actual, bgr) in source.iter().zip(predicted) {
                let diff = residual(actual, bgr);
                let peak = bgr[0].max(bgr[1]).max(bgr[2]);
                let low = bgr[0].min(bgr[1]).min(bgr[2]);
                stats.matched += usize::from(diff <= 9);
                stats.contrast += usize::from(diff > 53);
                stats.coloured += usize::from(peak - low > 105);
                stats.light += usize::from(peak >= 190);
                stats.dark_paper += usize::from(peak < 108);
                stats.pale_ink += usize::from(actual[0].min(actual[1]).min(actual[2]) > 209);
            }
        }
        stats
    }

    fn score(&self, area: f64, stability: f64) -> Option<f64> {
        let saturated = self.coloured as f64 > 0.98 * area;
        let dark = self.dark_paper as f64 > 0.96 * area && self.pale_ink as f64 > 0.035 * area;
        if !(saturated || self.light as f64 >= 0.9 * area || dark)
            || (self.contrast as f64) < 0.014 * area
            || (self.matched as f64) < if saturated { 0.025 * area } else { 0.3 * area }
        {
            return None;
        }
        Some(self.matched as f64 / area + 0.1 * stability)
    }
}

/// Colour and residual planes have different lifetimes. Only the colour
/// plane is transferred to the page worker. The two scalar outputs retain
/// the winning score and saturation flag for the completed ink review.
pub fn fit_paper(
    page: &[u8],
    stride: usize,
    width: usize,
    word: [usize; 4],
    pixels: &mut [u8],
    errors: &mut [u8],
    summary: &mut [f64; 2],
) -> Option<bool> {
    let n = errors.len();
    if n.checked_mul(3)? != pixels.len() {
        return None;
    }
    let (height, pitch) = rows(page, stride, width, n)?;
    let [x, y, w, h] = word;
    if n > 260_000 || w == 0 || h == 0 || x.checked_add(w)? > width || y.checked_add(h)? > height {
        return None;
    }
    let mut best = None;
    let mut score = None;
    let mut redraw = false;
    for vertical in [false, true] {
        let axis = Axis::new(width, height, pitch, word, vertical);
        let Some(field) = axis.measure(page)? else {
            continue;
        };
        field.render(pixels);
        redraw = true;
        let evidence = Evidence::collect(page, pitch, width, word, pixels);
        let Some(result) = evidence.score((w * h) as f64, field.stability()) else {
            continue;
        };
        if score.is_none_or(|previous| result > previous) {
            best = Some(field);
            score = Some(result);
            *summary = [
                result,
                if evidence.coloured as f64 > 0.98 * (w * h) as f64 {
                    1.
                } else {
                    0.
                },
            ];
            redraw = false;
        }
    }
    let Some(winner) = best else {
        return Some(false);
    };
    // One shared plane instead of two colour images and two residuals.
    // Stable ties prefer the horizontal candidate, as in the portable sort.
    if redraw {
        winner.render(pixels);
    }
    for (row, err) in errors.chunks_exact_mut(width).enumerate() {
        let src = page[row * pitch..][..4 * width].as_chunks::<4>().0;
        let line = pixels[row * 3 * width..][..3 * width].as_chunks::<3>().0;
        for ((dst, actual), predicted) in err.iter_mut().zip(src).zip(line) {
            *dst = residual(actual, predicted);
        }
    }
    Some(true)
}

#[cfg(test)]
mod tests {
    use super::residual;

    fn fit_paper(
        page: &[u8],
        stride: usize,
        width: usize,
        word: [usize; 4],
        out: &mut [u8],
    ) -> Option<bool> {
        let (pixels, errors) = out.split_at_mut(out.len() / 4 * 3);
        let mut summary = [0.; 2];
        let result = super::fit_paper(page, stride, width, word, pixels, errors, &mut summary);
        if result == Some(true) {
            assert!(summary[0] > 0.);
        }
        result
    }

    #[test]
    fn solid_field_and_reversed_ink_keep_bgr_and_max_residual() {
        for (bg, ink) in [
            ([255, 254, 247], [10, 20, 30]),
            ([40, 50, 60], [225, 230, 244]),
            ([46, 13, 172], [201, 101, 0]),
        ] {
            let mut src = vec![255; 4 * (36 * 30 + 32)];
            for y in 0..31 {
                for x in 0..32 {
                    let p = 4 * (y * 36 + x);
                    let is_ink = (10..15).contains(&x) && (11..17).contains(&y);
                    src[p..p + 3].copy_from_slice(if is_ink { &ink } else { &bg });
                }
            }
            let mut out = [0; 4 * 32 * 31];
            assert_eq!(
                fit_paper(&src, 36, 32, [9, 9, 14, 12], &mut out),
                Some(true)
            );
            let (pixels, error) = out.split_at(3 * 32 * 31);
            assert!(pixels.as_chunks::<3>().0.iter().all(|v| v == &bg));
            assert_eq!(error[12 * 32 + 11], residual(&ink, &bg));
            assert_eq!(error[0], 0);
        }
    }

    #[test]
    fn transparent_rows_invalid_rectangles_and_absent_contrast() {
        let mut src = vec![255; 1600];
        let mut out = [0; 1600];
        assert_eq!(fit_paper(&src, 20, 20, [8, 8, 4, 4], &mut out), Some(false));
        for p in src.as_chunks_mut::<4>().0 {
            p[3] = 254;
        }
        assert_eq!(fit_paper(&src, 20, 20, [8, 8, 4, 4], &mut out), Some(false));
        assert_eq!(
            fit_paper(&src, 20, 20, [usize::MAX, 8, 4, 4], &mut out),
            None
        );
        assert_eq!(
            fit_paper(&src, 20, 20, [8, 8, 4, 4], &mut out[..1599]),
            None
        );
        assert_eq!(fit_paper(&src[1..], 20, 20, [8, 8, 4, 4], &mut out), None);
    }

    #[test]
    fn interpolation_replaces_rejected_lines_and_clamps_both_edges() {
        let mut src = vec![255; 4 * 36 * 32];
        for row in 0..32 {
            for x in 0..36 {
                let v = if (12..24).contains(&x) {
                    7
                } else {
                    202 + row as u8
                };
                let p = 4 * (row * 36 + x);
                src[p..p + 3].fill(v);
                if [0, 15, 16, 31].contains(&row) && x == 0 {
                    src[p + 3] = 0;
                }
            }
        }
        let mut out = vec![0; src.len()];
        assert_eq!(
            fit_paper(&src, 36, 36, [9, 0, 18, 32], &mut out),
            Some(true)
        );
        for row in 0..32 {
            assert_eq!(out[3 * (row * 36 + 17)], 202 + row.clamp(1, 30) as u8);
        }
    }
}
