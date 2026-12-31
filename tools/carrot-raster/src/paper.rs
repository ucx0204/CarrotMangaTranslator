//! Fit a smooth BGR field from unprinted rows or columns on both sides
//! of dialogue. Acceptance uses only pixels inside the proposed word.
use crate::{pattern::rows, rgba::gray_block};
use std::ops::Range;

type Color = [u8; 3];

// For nonnegative predictions adding 0.5 before truncation gives the
// nearest byte. The value just below 0.5 would round up to 1.0 during
// addition, so test that boundary before adding.
fn shade_byte(value: f64) -> u8 {
    if value < 0.5 { 0 } else { (value + 0.5) as u8 }
}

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

// One presence byte followed by the two BGR medians. The array position
// selects the row or column, including holes on unmeasurable banks.
type Bank = [u8; 7];

struct Surface<'a> {
    axis: Axis,
    banks: &'a [Bank],
    known: usize,
    white: usize,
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
        // A transparent sample disqualifies the bank, so include alpha in
        // this common fast path for margins without any visible ink.
        if span.clone().all(|i| page[pixel(i)..][..4] == [255; 4]) {
            return Some([255; 3]);
        }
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

    fn measure(self, page: &[u8], banks: &mut [Bank]) -> Option<bool> {
        banks.fill([0; 7]);
        if self.lo < 8 || self.length - self.hi < 8 {
            return Some(false);
        }
        let mut scratch = Vec::new();
        scratch
            .try_reserve_exact(self.lo.max(self.length - self.hi))
            .ok()?;
        let mut known = 0;
        let required = self.lines as f64 * 0.65;
        for (row, line) in banks.iter_mut().enumerate() {
            if ((self.lines - row + known) as f64) < required {
                return Some(false);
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
                line[0] = 1;
                line[1..4].copy_from_slice(&left);
                line[4..].copy_from_slice(&right);
                known += 1;
            }
        }
        Some(known as f64 >= required)
    }
}

impl<'a> Surface<'a> {
    fn read(axis: Axis, banks: &'a [Bank]) -> Option<Self> {
        let (mut known, mut white) = (0, 0);
        for line in banks {
            known += usize::from(line[0] == 1);
            white += usize::from(*line == [1, 255, 255, 255, 255, 255, 255]);
        }
        (axis.lo >= 8 && axis.length - axis.hi >= 8 && known as f64 >= axis.lines as f64 * 0.65)
            .then_some(Self {
                axis,
                banks,
                known,
                white,
            })
    }

    // Blend the nearest measured banks across missing rows. Compute each
    // channel in f64 until the final assignment to the eight-bit plane.
    fn render(&self, pixels: &mut [u8]) {
        // When every exposed bank has exactly the same neutral level,
        // interpolation (including a clamped end) cannot change a byte.
        // Fill the plane contiguously even for a vertical fit.
        let mut measured = self.banks.iter().enumerate().filter(|(_, b)| b[0] == 1);
        let Some(mut next) = measured.next() else {
            return;
        };
        let mut prev = next;
        let shade = next.1[1];
        if self.white == self.known
            || self
                .banks
                .iter()
                .all(|line| line[0] != 1 || line[1..] == [shade; 6])
        {
            pixels.fill(shade);
            return;
        }
        let a = self.axis;
        // White stock dominates most column fits. Fill those columns in
        // one contiguous write and scatter only the non-white predictions.
        let white_plane = a.along != 1 && self.white > self.known / 2;
        if white_plane {
            pixels.fill(255);
        }
        let denominator = (a.length + a.hi - a.lo + 6) as f64;
        // Reuse the same fractions for every bank. Limit the table to
        // 2 KiB on the stack and compute longer tails directly.
        const CACHED: usize = 256;
        let mut table = [0.; CACHED];
        let fractions = &mut table[..a.length.min(CACHED)];
        let fraction = |x: usize| (((2 * x) as f64 - a.lo as f64 + 4.) / denominator).clamp(0., 1.);
        for (x, v) in fractions.iter_mut().enumerate() {
            *v = fraction(x);
        }
        for row in 0..a.lines {
            if next.0 < row
                && let Some(bank) = measured.next()
            {
                prev = next;
                next = bank;
            }
            let blend =
                ((row as f64 - prev.0 as f64) / (next.0 - prev.0).max(1) as f64).clamp(0., 1.);
            let mix = |i: usize| f64::from(prev.1[i]) * (1. - blend) + f64::from(next.1[i]) * blend;
            let mut left = [0.; 3];
            let mut slope = [0.; 3];
            for c in 0..3 {
                left[c] = mix(1 + c);
                slope[c] = mix(4 + c) - left[c];
            }
            let base = 3 * row * a.across;
            let gray = left == [left[0]; 3] && slope == [slope[0]; 3];
            if slope == [0.; 3] {
                let color = left.map(shade_byte);
                if white_plane && color == [255; 3] {
                    continue;
                }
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
            let mut paint = |x: usize, fraction: f64| {
                let at = base + 3 * x * a.along;
                let sample = |c: usize| shade_byte(left[c] + fraction * slope[c]);
                let color = if gray {
                    [sample(0); 3]
                } else {
                    [sample(0), sample(1), sample(2)]
                };
                pixels[at..at + 3].copy_from_slice(&color);
            };
            for (x, &f) in fractions.iter().enumerate() {
                paint(x, f);
            }
            for x in fractions.len()..a.length {
                paint(x, fraction(x));
            }
        }
    }

    // Equal channels at all measured endpoints remain equal through
    // interpolation. The observed pixels must independently pass gray_block.
    fn neutral(&self) -> bool {
        self.banks
            .iter()
            .all(|b| b[0] == 0 || (b[1] == b[2] && b[2] == b[3] && b[4] == b[5] && b[5] == b[6]))
    }
    fn stability(&self) -> f64 {
        self.known as f64 / self.axis.lines as f64
    }
}

// A field is bounded to 260,000 pixels, including the sampled word.
#[derive(Default)]
struct Evidence {
    matched: u32,
    contrast: u32,
    coloured: u32,
    light: u32,
    dark_paper: u32,
    pale_ink: u32,
}

fn residual(pixel: &[u8], background: &[u8]) -> u8 {
    pixel[0]
        .abs_diff(background[0])
        .max(pixel[1].abs_diff(background[1]))
        .max(pixel[2].abs_diff(background[2]))
}

fn minimum(pixel: &[u8; 4]) -> u8 {
    pixel[0].min(pixel[1]).min(pixel[2])
}

impl Evidence {
    fn collect(
        page: &[u8],
        pitch: usize,
        width: usize,
        word: [usize; 4],
        pixels: &[u8],
        neutral: bool,
    ) -> Self {
        let [x, y, w, h] = word;
        let mut stats = Self::default();
        for row in y..y + h {
            let start = row * pitch + 4 * x;
            let offset = 3 * (row * width + x);
            let source = page[start..start + 4 * w].as_chunks::<4>().0;
            let predicted = pixels[offset..offset + 3 * w].as_chunks::<3>().0;
            if neutral && gray_block(source) {
                for (sample, bgr) in source.iter().zip(predicted) {
                    let diff = sample[0].abs_diff(bgr[0]);
                    stats.pale_ink += u32::from(sample[0] > 209);
                    stats.matched += u32::from(diff <= 9);
                    stats.contrast += u32::from(diff > 53);
                    stats.light += u32::from(bgr[0] >= 190);
                    stats.dark_paper += u32::from(bgr[0] < 108);
                }
                continue;
            }
            for (samples, shades) in source.chunks(8).zip(predicted.chunks(8)) {
                if shades == [[255; 3]; 8] {
                    stats.light += 8;
                    for level in samples.first_chunk::<8>().unwrap().map(|p| minimum(&p)) {
                        stats.pale_ink += u32::from(level > 209);
                        stats.matched += u32::from(level >= 246);
                        stats.contrast += u32::from(level < 202);
                    }
                    continue;
                }
                for (actual, bgr) in samples.iter().zip(shades) {
                    stats.pale_ink += u32::from(minimum(actual) > 209);
                    let diff = residual(actual, bgr);
                    let peak = bgr[0].max(bgr[1]).max(bgr[2]);
                    let low = bgr[0].min(bgr[1]).min(bgr[2]);
                    stats.matched += u32::from(diff <= 9);
                    stats.contrast += u32::from(diff > 53);
                    stats.coloured += u32::from(peak - low > 105);
                    stats.light += u32::from(peak >= 190);
                    stats.dark_paper += u32::from(peak < 108);
                }
            }
        }
        stats
    }

    fn score(&self, area: f64, stability: f64) -> Option<f64> {
        let saturated = f64::from(self.coloured) > 0.98 * area;
        let dark =
            f64::from(self.dark_paper) > 0.96 * area && f64::from(self.pale_ink) > 0.035 * area;
        if !(saturated || f64::from(self.light) >= 0.9 * area || dark)
            || f64::from(self.contrast) < 0.014 * area
            || f64::from(self.matched) < if saturated { 0.025 * area } else { 0.3 * area }
        {
            return None;
        }
        Some(f64::from(self.matched) / area + 0.1 * stability)
    }
}

/// The bank model costs seven bytes per row and column. It can be tested
/// before reserving the colour, residual and review planes for a full fit.
pub(crate) struct PaperField<'a> {
    page: &'a [u8],
    pitch: usize,
    width: usize,
    height: usize,
    word: [usize; 4],
}

impl<'a> PaperField<'a> {
    pub(crate) fn new(
        page: &'a [u8],
        stride: usize,
        width: usize,
        n: usize,
        word: [usize; 4],
    ) -> Option<Self> {
        let (height, pitch) = rows(page, stride, width, n)?;
        let [x, y, w, h] = word;
        if n > 260_000
            || w == 0
            || h == 0
            || x.checked_add(w)? > width
            || y.checked_add(h)? > height
        {
            return None;
        }
        Some(Self {
            page,
            pitch,
            width,
            height,
            word,
        })
    }
    fn axis(&self, vertical: bool) -> Axis {
        Axis::new(self.width, self.height, self.pitch, self.word, vertical)
    }
    fn model_len(&self) -> usize {
        7 * (self.width + self.height)
    }
    pub(crate) fn measure(&self, model: &mut [u8]) -> Option<bool> {
        if model.len() != self.model_len() {
            return None;
        }
        let (horizontal, vertical) = model.as_chunks_mut::<7>().0.split_at_mut(self.height);
        let rows = self.axis(false).measure(self.page, horizontal)?;
        let columns = self.axis(true).measure(self.page, vertical)?;
        Some(rows || columns)
    }

    pub(crate) fn fit(
        &self,
        model: &[u8],
        pixels: &mut [u8],
        errors: &mut [u8],
        summary: &mut [f64; 2],
    ) -> Option<bool> {
        let Self {
            page,
            pitch,
            width,
            height,
            word,
        } = *self;
        if model.len() != self.model_len()
            || pixels.len() != 3 * width * height
            || errors.len() != width * height
        {
            return None;
        }
        let banks = model.as_chunks::<7>().0;
        if banks.iter().any(|bank| bank[0] > 1) {
            return None;
        }
        let [_, _, w, h] = word;
        let (rows, columns) = banks.split_at(height);
        let mut best = None;
        let mut score = None;
        let mut redraw = false;
        for (vertical, banks) in [(false, rows), (true, columns)] {
            let Some(field) = Surface::read(self.axis(vertical), banks) else {
                continue;
            };
            field.render(pixels);
            redraw = true;
            let evidence = Evidence::collect(page, pitch, width, word, pixels, field.neutral());
            let Some(result) = evidence.score((w * h) as f64, field.stability()) else {
                continue;
            };
            if score.is_none_or(|previous| result > previous) {
                best = Some(field);
                score = Some(result);
                *summary = [
                    result,
                    if f64::from(evidence.coloured) > 0.98 * (w * h) as f64 {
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
        let gray = winner.neutral();
        for (row, err) in errors.chunks_exact_mut(width).enumerate() {
            let src = page[row * pitch..][..4 * width].as_chunks::<4>().0;
            let line = pixels[row * 3 * width..][..3 * width].as_chunks::<3>().0;
            if gray && gray_block(src) {
                for ((d, p), v) in err.iter_mut().zip(src).zip(line) {
                    *d = p[0].abs_diff(v[0]);
                }
                continue;
            }
            for ((out, samples), shades) in err.chunks_mut(8).zip(src.chunks(8)).zip(line.chunks(8))
            {
                if shades == [[255; 3]; 8] {
                    out.copy_from_slice(
                        &samples
                            .first_chunk::<8>()
                            .unwrap()
                            .map(|p| 255 - minimum(&p)),
                    );
                } else {
                    for ((dst, actual), predicted) in out.iter_mut().zip(samples).zip(shades) {
                        *dst = residual(actual, predicted);
                    }
                }
            }
        }
        Some(true)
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
    let field = PaperField::new(page, stride, width, errors.len(), word)?;
    if pixels.len() != errors.len() * 3 {
        return None;
    }
    let mut model = vec![0; field.model_len()];
    if !field.measure(&mut model)? {
        return Some(false);
    }
    field.fit(&model, pixels, errors, summary)
}

#[cfg(test)]
mod tests {
    use super::{Axis, Evidence, Surface, residual, shade_byte};

    #[test]
    fn interpolation_matches_rounding_at_and_around_every_half_byte() {
        for n in 0..=255 {
            let half = f64::from(n) + 0.5;
            for v in [half.next_down(), half, half.next_up()] {
                assert_eq!(shade_byte(v), v.round() as u8, "{v:?}");
            }
        }
        for length in [25, 513, 731] {
            let axis = Axis::new(length, 3, 4 * length, [9, 0, length - 17, 3], false);
            let banks = [[1, 7, 8, 9, 42, 0, 8]; 3];
            let field = Surface::read(axis, &banks).unwrap();
            assert!(!field.neutral());
            let mut pixels = vec![0; 9 * length];
            field.render(&mut pixels);
            for (i, sample) in pixels.as_chunks::<3>().0.iter().enumerate() {
                let t = ((2. * (i % length) as f64 - 5.) / (2 * length - 11) as f64).clamp(0., 1.);
                let expected = [7. + 35. * t, 8. - 8. * t, 9. - t].map(|v| v.round() as u8);
                assert_eq!(*sample, expected);
            }
        }
    }

    #[test]
    fn grey_and_tinted_rows_match_scalar_paper_evidence() {
        let (w, h, pitch) = (531, 11, 4 * 537);
        let mut page = vec![0; pitch * h];
        let mut prediction = vec![255; 3 * w * h];
        for y in 0..h {
            for x in 0..w {
                let p = y * pitch + 4 * x;
                let v = (x * 71 + y * 97) as u8;
                page[p..p + 3].fill(v);
                if y % 3 == 1 && x == w - 1 {
                    page[p + 2] = v.wrapping_add(1);
                }
                if y % 3 == 2 {
                    let i = 3 * (y * w + x);
                    prediction[i..i + 3].fill((x * 29 + y) as u8);
                }
            }
        }
        let values = |gray| {
            let e = Evidence::collect(&page, pitch, w, [2, 0, w - 2, h], &prediction, gray);
            [
                e.matched,
                e.contrast,
                e.coloured,
                e.light,
                e.dark_paper,
                e.pale_ink,
            ]
        };
        assert_eq!(values(true), values(false));
    }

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
