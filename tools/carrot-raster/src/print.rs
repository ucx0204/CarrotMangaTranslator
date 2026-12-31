//! Adaptive print detection on a strided crop with a low-contrast retry.
//! Classification, component filtering and outline protection share two
//! byte planes. Neither the sample histogram nor the f32 grid crosses FFI.
use crate::{
    components::{Neighbors, Run, plane, scan},
    masks::dilate_disk,
    pattern::{classify_pattern, crosses_edge, rows, sample_pattern},
};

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
    fn accepts(self, runs: &[Run], area: usize, width: usize) -> bool {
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
        inside as f64 / area as f64 >= 0.12
    }
}

struct Sample {
    grid: Vec<f32>,
    ordered: Vec<f64>,
    colors: [u32; 768],
    width: usize,
    height: usize,
}

fn zeros<T: Default + Clone>(size: usize) -> Option<Vec<T>> {
    let mut data = Vec::new();
    data.try_reserve_exact(size).ok()?;
    data.resize(size, T::default());
    Some(data)
}

impl Sample {
    fn read(page: &[u8], stride: usize, width: usize, height: usize) -> Option<Self> {
        let step = (width.max(height) / 140).max(1);
        let mut sample = Self {
            width,
            height,
            grid: zeros(width * height)?,
            ordered: zeros(width.div_ceil(step) * height.div_ceil(step))?,
            colors: [0; 768],
        };
        sample_pattern(
            page,
            stride,
            width,
            step,
            &mut sample.grid,
            &mut sample.ordered,
            &mut sample.colors,
        )
        .then_some(sample)
    }

    fn percentile(&self, q: f64) -> f64 {
        self.ordered[((self.ordered.len() - 1) as f64 * q).round() as usize]
    }

    fn adaptive_thresholds(&self) -> [f64; 7] {
        let channel = |c: usize| {
            let mut count = 0;
            for (level, &n) in self.colors[256 * c..256 * (c + 1)].iter().enumerate() {
                count += n as usize;
                if count > self.ordered.len() / 2 {
                    return level as f64;
                }
            }
            0.
        };
        let median = self.percentile(0.5);
        [
            (median - 18.).min(self.percentile(0.25) + 10.),
            (median + 24.).max(self.percentile(0.75) - 6.),
            ((self.percentile(0.88) - self.percentile(0.12)) * 0.2).clamp(18., 38.),
            channel(0),
            channel(1),
            channel(2),
            34.,
        ]
    }

    // Threshold the rounded f32 grid, but measure separation and background
    // polarity on the original f64 order statistics.
    fn retry(&self, work: &mut [u8]) -> usize {
        let separation = (self.percentile(0.95) - self.percentile(0.05)).abs();
        if separation < 4. {
            return 0;
        }
        let Some(threshold) = otsu(&self.grid) else {
            return 0;
        };
        let median = self.percentile(0.5);
        let light = median >= 128.;
        let edge = (separation * 0.35).clamp(4., 12.);
        let contrast = (separation * 0.25).max(3.);
        let mut count = 0;
        for (i, (&value, bit)) in self.grid.iter().zip(work).enumerate() {
            let v = f64::from(value);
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
                    self.grid[i] as f64,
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
        work: &mut [u8],
        out: &mut [u8],
    ) -> Option<usize> {
        let pixels = out.len();
        if !(0.0015..=0.42).contains(&(initial as f64 / pixels as f64)) {
            return Some(0);
        }
        let minimum = ((pixels as f64 * 0.00035).round() as usize).max(4);
        let mut count = 0;
        out.fill(0);
        scan(work, self.width, Neighbors::Eight, minimum, |part, runs| {
            if focus.is_none_or(|rect| rect.accepts(runs, part.area, self.width)) {
                count += part.area;
                for run in runs {
                    out[run.range()].fill(1)
                }
            }
            Some(())
        })?;
        if count == 0 || radius == 0 {
            return Some(count);
        }
        if !dilate_disk(out, self.width, radius, work) {
            return None;
        }
        if let Some(focus) = focus {
            self.protect_fringe(focus, out, work, edge)
        }
        count = work.iter().map(|&v| usize::from(v)).sum();
        if count as f64 / pixels as f64 > 0.52 {
            return Some(0);
        }
        out.copy_from_slice(work);
        Some(count)
    }
}

fn otsu(grid: &[f32]) -> Option<f64> {
    let mut histogram = [0usize; 256];
    let mut sum = 0;
    for &v in grid {
        // All luma values are in [0,255]. Promote before adding the half
        // step so the float just below a threshold cannot cross it.
        let index = (f64::from(v) + 0.5) as usize;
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
    let (height, _) = rows(page, stride, width, out.len())?;
    let focus = Focus::from_limits(bounds, width, height)?;
    let sample = Sample::read(page, stride, width, height)?;
    stats[0] = 0;
    if sample.ordered.len() >= 8 {
        let mut work = plane(out.len())?;
        let limits = sample.adaptive_thresholds();
        let initial = classify_pattern(page, stride, width, &sample.grid, &mut work, &limits)?;
        let count = sample.finish(
            initial as usize,
            focus,
            radius as usize,
            limits[2],
            &mut work,
            out,
        )?;
        if count > 0 {
            stats[0] = count as u32;
            return Some(1);
        }
        let retry = sample.retry(&mut work);
        let count = sample.finish(retry, focus, radius as usize, 12., &mut work, out)?;
        if count > 0 {
            stats[0] = count as u32;
            return Some(2);
        }
    }
    out.fill(0);
    Some(0)
}

#[cfg(test)]
mod tests {
    use super::*;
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
