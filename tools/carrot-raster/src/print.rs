//! Adaptive print detection on a strided crop with a low-contrast retry.
//! Classification and filtering reuse the output mask. Neither the
//! component runs nor the sample grid crosses the native boundary.
mod outline;
use crate::{
    components::{Component, Neighbors, Run, plane, scan},
    pattern::{classify_pattern, crosses_edge, luminance, rows, sample_pattern},
    rgba::order_index,
};
use outline::Strokes;

#[derive(Clone, Copy)]
struct Focus {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

impl Focus {
    // Caller gives half-open bounds in crop coordinates. Integer point
    // membership rounds both edges up, including on fractional selections.
    fn from_limits(values: &[f64], width: usize, height: usize) -> Option<Option<Self>> {
        if values.is_empty() {
            return Some(None);
        }
        let &[left, top, right, bottom] = values else {
            return None;
        };
        let edge = |value: f64, limit: usize| (value.ceil() as usize).min(limit);
        Some(Some(Self {
            left: edge(left, width),
            right: edge(right, width),
            top: edge(top, height),
            bottom: edge(bottom, height),
        }))
    }
    fn contains(self, x: usize, y: usize) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
    fn accepts(self, runs: &[Run], part: Component, width: usize) -> bool {
        if self.contains(part.left, part.top) && self.contains(part.right - 1, part.bottom - 1) {
            return true;
        }
        if part.right <= self.left
            || part.bottom <= self.top
            || part.left >= self.right
            || part.top >= self.bottom
        {
            return false;
        }
        let mut inside = 0;
        for run in runs {
            let span = run.range();
            let row = span.start / width;
            if row < self.top || row >= self.bottom {
                continue;
            }
            let start = span.start % width;
            inside += self
                .right
                .min(start + span.len())
                .saturating_sub(self.left.max(start));
        }
        inside as f64 / part.area as f64 >= 0.12
    }
}

struct Sample<T> {
    grid: Vec<T>,
    limits: [f64; 7],
    median: f64,
    separation: f64,
    width: usize,
    height: usize,
}

fn zeros<T: Default + Clone>(size: usize) -> Option<Vec<T>> {
    let mut data = Vec::new();
    data.try_reserve_exact(size).ok()?;
    data.resize(size, T::default());
    Some(data)
}

fn rank(length: usize, fraction: f64) -> usize {
    ((length - 1) as f64 * fraction).round() as usize
}

impl Sample<f32> {
    fn color(page: &[u8], stride: usize, width: usize, height: usize, step: usize) -> Option<Self> {
        let mut grid = zeros(width * height)?;
        let mut ordered = zeros(width.div_ceil(step) * height.div_ceil(step))?;
        let mut colors = [0; 768];
        sample_pattern(
            page,
            stride,
            width,
            step,
            &mut grid,
            &mut ordered,
            &mut colors,
        )
        .then_some(())?;
        let channels = colors.as_chunks::<256>().0;
        let background = std::array::from_fn(|i| order_index(&channels[i], ordered.len() / 2));
        Some(Self::measure(width, grid, background, |q| {
            ordered[rank(ordered.len(), q)]
        }))
    }
}

impl Sample<u8> {
    // Monochrome luma rounds back to the original byte in f32. Keep
    // that grid and rank only the sampled levels, without a sorted copy.
    // The exact f64 value is still needed at each threshold.
    fn monochrome(
        page: &[u8],
        pitch: usize,
        width: usize,
        height: usize,
        step: usize,
    ) -> Option<Self> {
        let mut grid = plane(width * height)?;
        let mut histogram = [0u32; 256];
        for (y, (row, dest)) in page
            .chunks(pitch)
            .zip(grid.chunks_exact_mut(width))
            .enumerate()
        {
            for (&[b, g, r, _], level) in row.as_chunks::<4>().0.iter().zip(dest.iter_mut()) {
                if b != g || g != r {
                    return None;
                }
                *level = g;
            }
            if y.is_multiple_of(step) {
                for &v in dest.iter().step_by(step) {
                    histogram[v as usize] += 1;
                }
            }
        }
        let n = width.div_ceil(step) * height.div_ceil(step);
        let background = order_index(&histogram, n / 2);
        Some(Self::measure(width, grid, [background; 3], |q| {
            luminance(&[order_index(&histogram, rank(n, q)); 4])
        }))
    }

    fn classify(&self, work: &mut [u8]) -> usize {
        let [dark, bright, threshold, level, _, _, gap] = self.limits;
        let classes: [u8; 256] = std::array::from_fn(|v| {
            let lum = v as f64;
            if lum > dark && lum < bright {
                0
            } else if lum <= dark && 3. * (lum - level).powi(2) >= gap * gap {
                // Both the squared distance and 34 squared are integers.
                2
            } else {
                1
            }
        });
        let mut count = 0;
        for (y, (row, dest)) in self
            .grid
            .chunks_exact(self.width)
            .zip(work.chunks_exact_mut(self.width))
            .enumerate()
        {
            for (x, (&lum, bit)) in row.iter().zip(dest).enumerate() {
                let class = classes[lum as usize];
                let selected = class == 2
                    || class == 1
                        && crosses_edge(
                            &self.grid,
                            self.width,
                            self.height,
                            x,
                            y,
                            lum as f64,
                            threshold,
                        );
                *bit = u8::from(selected);
                count += usize::from(selected);
            }
        }
        count
    }
}

impl<T: Copy + Into<f64>> Sample<T> {
    fn measure(
        width: usize,
        grid: Vec<T>,
        background: [u8; 3],
        percentile: impl Fn(f64) -> f64,
    ) -> Self {
        let median = percentile(0.5);
        let limits = [
            (median - 18.).min(percentile(0.25) + 10.),
            (median + 24.).max(percentile(0.75) - 6.),
            ((percentile(0.88) - percentile(0.12)) * 0.2).clamp(18., 38.),
            f64::from(background[0]),
            f64::from(background[1]),
            f64::from(background[2]),
            34.,
        ];
        Self {
            width,
            height: grid.len() / width,
            grid,
            limits,
            median,
            separation: (percentile(0.95) - percentile(0.05)).abs(),
        }
    }

    // Threshold the rounded f32 grid, but measure separation and background
    // polarity on the original f64 order statistics.
    fn retry(&self, work: &mut [u8]) -> usize {
        let separation = self.separation;
        if separation < 4. {
            return 0;
        }
        let Some(threshold) = otsu(&self.grid) else {
            return 0;
        };
        let median = self.median;
        let light = median >= 128.;
        let edge = (separation * 0.35).clamp(4., 12.);
        let contrast = (separation * 0.25).max(3.);
        let mut count = 0;
        for (i, (&value, bit)) in self.grid.iter().zip(work).enumerate() {
            let v = value.into();
            let selected = (v <= threshold) == light
                && ((v - median).abs() >= contrast
                    || crosses_edge(
                        &self.grid,
                        self.width,
                        self.height,
                        i % self.width,
                        i / self.width,
                        v,
                        edge,
                    ));
            *bit = u8::from(selected);
            count += usize::from(selected);
        }
        count
    }

    fn protect_fringe(&self, focus: Focus, connected: &[u8], expanded: &mut [u8], limit: f64) {
        let edge = (limit * 1.2).max(24.);
        for (i, bit) in expanded.iter_mut().enumerate() {
            if *bit == 0 || connected[i] != 0 {
                continue;
            }
            let x = i % self.width;
            let y = i / self.width;
            if !focus.contains(x, y)
                && crosses_edge(
                    &self.grid,
                    self.width,
                    self.height,
                    x,
                    y,
                    self.grid[i].into(),
                    edge,
                )
            {
                *bit = 0;
            }
        }
    }

    fn finish(
        &self,
        initial: usize,
        focus: Option<Focus>,
        radius: usize,
        edge: f64,
        out: &mut [u8],
    ) -> Option<usize> {
        let pixels = out.len();
        if !(0.0015..=0.42).contains(&(initial as f64 / pixels as f64)) {
            return Some(0);
        }
        let minimum = ((pixels as f64 * 0.00035).round() as usize).max(4);
        let mut connected = Strokes::new(self.width, self.height, radius)?;
        let mut any = false;
        scan(out, self.width, Neighbors::Eight, minimum, |part, runs| {
            if focus.is_none_or(|rect| rect.accepts(runs, part, self.width)) {
                connected.add(runs, self.width);
                any = true;
            }
            Some(())
        })?;
        if !any {
            return Some(0);
        }
        let count = connected.paint(self, focus, radius, edge, out)?;
        if count as f64 / pixels as f64 > 0.52 {
            return Some(0);
        }
        Some(count)
    }

    fn accept(
        &self,
        initial: usize,
        focus: Option<Focus>,
        radius: usize,
        out: &mut [u8],
    ) -> Option<(usize, usize)> {
        let count = self.finish(initial, focus, radius, self.limits[2], out)?;
        if count > 0 {
            return Some((1, count));
        }
        let retry = self.retry(out);
        let count = self.finish(retry, focus, radius, 12., out)?;
        if count > 0 {
            return Some((2, count));
        }
        out.fill(0);
        Some((0, 0))
    }
}

fn otsu<T: Copy + Into<f64>>(grid: &[T]) -> Option<f64> {
    let mut histogram = [0usize; 256];
    let mut sum = 0;
    for &v in grid {
        // All luma values are in [0,255]. Promote before adding the half
        // step so the float just below a threshold cannot cross it.
        let index = (v.into() + 0.5) as usize;
        histogram[index] += 1;
        sum += index;
    }
    let mut left_count = 0;
    let mut left_sum = 0;
    let mut best = 0.;
    let mut selected = None;
    for (i, &n) in histogram[..255].iter().enumerate() {
        left_count += n;
        if left_count == 0 {
            continue;
        }
        let right_count = grid.len() - left_count;
        if right_count == 0 {
            break;
        }
        left_sum += n * i;
        let d = left_sum as f64 / left_count as f64 - (sum - left_sum) as f64 / right_count as f64;
        let variance = left_count as f64 * right_count as f64 * (d * d);
        if variance > best {
            best = variance;
            selected = Some(i as f64)
        }
    }
    selected
}

/// Returns an empty (0), adaptive (1), or Otsu (2) selection. The result
/// count is stored separately. None means discard this scratch tile.
pub fn detect(
    width: usize,
    page: &[u8],
    limits: &[f64],
    out: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    let &[stride, radius, ref bounds @ ..] = limits else {
        return None;
    };
    if stats.len() != 1
        || out.len() > 4 * 1024 * 1024
        || !limits.iter().all(|v| v.is_finite())
        || stride.fract() != 0.
        || radius.fract() != 0.
        || !(0. ..=64.).contains(&radius)
    {
        return None;
    }
    let stride = stride as usize;
    let (height, pitch) = rows(page, stride, width, out.len())?;
    let focus = Focus::from_limits(bounds, width, height)?;
    let step = (width.max(height) / 140).max(1);
    if width.div_ceil(step) * height.div_ceil(step) < 8 {
        stats[0] = 0;
        out.fill(0);
        return Some(0);
    }
    let (kind, count) = if let Some(sample) = Sample::monochrome(page, pitch, width, height, step) {
        let initial = sample.classify(out);
        sample.accept(initial, focus, radius as usize, out)?
    } else {
        let sample = Sample::color(page, stride, width, height, step)?;
        let initial = classify_pattern(page, stride, width, &sample.grid, out, &sample.limits)?;
        sample.accept(initial as usize, focus, radius as usize, out)?
    };
    stats[0] = count as u32;
    Some(kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_luma_matches_original_float_ranks_thresholds_and_masks() {
        for value in 0..=255u8 {
            assert_eq!(luminance(&[value; 4]) as f32, f32::from(value));
        }
        for (w, h, step) in [
            (9, 1, 1),
            (1, 128, 1),
            (121, 79, 1),
            (383, 95, 2),
            (44, 132, 5),
        ] {
            let stride = w + 13;
            let mut page = vec![37; 4 * ((h - 1) * stride + w)];
            for y in 0..h {
                for x in 0..w {
                    let i = 4 * (y * stride + x);
                    let v = ((x * 19 + y * 29 + x * y) % 256) as u8;
                    page[i..i + 4].copy_from_slice(&[v, v, v, 255 - v]);
                }
            }
            let gray = Sample::monochrome(&page, stride * 4, w, h, step).unwrap();
            let color = Sample::color(&page, stride, w, h, step).unwrap();
            assert_eq!(gray.limits, color.limits);
            assert_eq!(gray.median, color.median);
            assert_eq!(gray.separation, color.separation);
            let mut bytes = vec![0; w * h];
            let mut floats = vec![0; w * h];
            let expected =
                classify_pattern(&page, stride, w, &color.grid, &mut floats, &color.limits)
                    .unwrap();
            assert_eq!(gray.classify(&mut bytes), expected as usize);
            assert_eq!(bytes, floats);
            assert_eq!(gray.retry(&mut bytes), color.retry(&mut floats));
            assert_eq!(bytes, floats);
            let blank = vec![0; w * h];
            let focus = Focus::from_limits(&[2.5, 3., 29.01, 75.], w, h).unwrap();
            gray.protect_fringe(focus.unwrap(), &blank, &mut bytes, gray.limits[2]);
            color.protect_fringe(focus.unwrap(), &blank, &mut floats, color.limits[2]);
            assert_eq!(bytes, floats);
            let count = bytes.iter().filter(|&&v| v != 0).count();
            assert_eq!(
                gray.accept(count, focus, 3, &mut bytes),
                color.accept(count, focus, 3, &mut floats)
            );
            assert_eq!(bytes, floats);
            // Even one off-grid coloured pixel must retain the RGB path.
            page[4] ^= 1;
            if w > 1 {
                assert!(Sample::monochrome(&page, stride * 4, w, h, step).is_none());
            }
        }
    }

    #[test]
    fn keeps_a_faint_caption_without_removing_the_neighbour() {
        let mut page = vec![180; 40 * 40 * 4];
        for y in 13..25 {
            page[4 * (y * 40 + 15)..4 * (y * 40 + 23)].fill(165);
            page[4 * (y * 40 + 28)..4 * (y * 40 + 34)].fill(165);
        }
        let mut mask = [0; 1600];
        let mut stats = [0];
        assert_eq!(
            detect(
                40,
                &page,
                &[40., 1., 12., 10., 28., 30.],
                &mut mask,
                &mut stats
            ),
            Some(2)
        );
        assert_eq!(stats[0], 136);
        assert_eq!(mask[17 * 40 + 14], 1);
        assert_eq!(mask[17 * 40 + 28], 0);
        assert_eq!(detect(40, &page, &[39., 1.], &mut mask, &mut stats), None);
        assert_eq!(
            detect(40, &page, &[40., f64::NAN], &mut mask, &mut stats),
            None
        );
        page.fill(120);
        assert_eq!(
            detect(40, &page, &[40., 1.], &mut mask, &mut stats),
            Some(0)
        );
        assert!(mask.iter().all(|&v| v == 0));
    }
}
