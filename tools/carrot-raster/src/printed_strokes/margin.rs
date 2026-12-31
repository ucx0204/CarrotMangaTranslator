//! Estimate the axis of outlined marginal captions without letting a
//! single broad glyph, a nearby frame or open paper tilt the result.
use super::{ENCLOSED, FILL, OUTLINE, Print, mark, median, plane, range};

struct Fit {
    center: f64,
    slope: f64,
    thickness: f64,
    outliers: usize,
}

impl Print<'_> {
    fn repeated_cores(&mut self) -> Option<bool> {
        let mut work = plane(self.labels.len())?;
        let mut total = 0;
        let mut largest = 0;
        let mut pieces = 0;
        let minimum = 0.015 * self.face * self.face;
        self.cavities(&mut work, OUTLINE, |runs, labels| {
            let light: usize = runs
                .iter()
                .map(|run| labels[run.range()].iter().filter(|&&v| v == FILL).count())
                .sum();
            mark(labels, runs);
            if light as f64 >= minimum {
                pieces += 1;
                total += light;
                largest = largest.max(light);
            }
        })?;
        Some(pieces >= 4 && largest as f64 <= 0.35 * total as f64)
    }

    fn printed_row(&self, row: &[u8]) -> Option<(usize, f64, f64)> {
        let (mut first, mut last, mut count) = (row.len(), 0, 0);
        for (x, &label) in row.iter().enumerate() {
            if label & ENCLOSED != 0 {
                first = first.min(x);
                last = x;
                count += 1;
            }
        }
        if (count as f64) < 0.04 * self.face {
            return None;
        }
        // Permit a single antialiasing pixel immediately beside the fill.
        let rim = |start: usize, step: isize| {
            let mut n = 0;
            for k in 1..row.len() {
                if k > 2 + n || k as f64 > self.face * 0.25 + 2. {
                    break;
                }
                let Some(&v) = row.get(start.wrapping_add_signed(step * k as isize)) else {
                    break;
                };
                if v == OUTLINE {
                    n += 1
                } else if n != 0 {
                    break;
                }
            }
            n
        };
        let thickness = rim(first, -1).min(rim(last, 1));
        Some((count, (first + last + 1) as f64 / 2., thickness as f64))
    }

    fn fit(&self) -> Option<Fit> {
        let mut bands: [Vec<f64>; 12] = std::array::from_fn(|_| Vec::new());
        let h = self.height as f64;
        let face = self.face;
        let mut strokes = Vec::with_capacity(self.height);
        let mut rows = 0.;
        let mut ink = 0.;
        for (y, row) in self.labels.chunks_exact(self.width).enumerate() {
            if let Some((n, center, thickness)) = self.printed_row(row) {
                rows += 1.;
                ink += n as f64;
                bands[y * 12 / self.height].push(center);
                if thickness >= (0.085 * face).round().max(2.) {
                    strokes.push(thickness)
                }
            }
        }
        if rows < 0.61 * h
            || ink < 0.16 * face * h
            || ink > 0.47 * face * h
            || (strokes.len() as f64) < 0.4 * h
            || (strokes.len() as f64) < 0.6 * rows
        {
            return None;
        }
        let mut samples = Vec::with_capacity(12);
        for (i, band) in bands.iter_mut().enumerate() {
            if band.len() as f64 > h / 80. {
                samples.push((median(band), (i as f64 + 0.5) * h / 12. - h / 2.));
            }
        }
        if samples.len() < 10 {
            return None;
        }
        // Use distant pairs only. The host retains the angular conversion.
        let mut slopes = Vec::with_capacity(45);
        for (i, &(x, y)) in samples.iter().enumerate() {
            for &(u, v) in samples.iter().skip(i + 3) {
                slopes.push((u - x) / (v - y))
            }
        }
        let slope = median(&mut slopes);
        let mut offsets: Vec<_> = samples.iter().map(|&(x, y)| x - y * slope).collect();
        let center = median(&mut offsets);
        let outliers = samples
            .iter()
            .filter(|&&(x, y)| (x - center - y * slope).abs() > 0.15 * face)
            .count();
        Some(Fit {
            center,
            slope,
            thickness: median(&mut strokes) / face,
            outliers,
        })
    }

    fn paper_at_edges(&self, center: f64, slope: f64) -> bool {
        let mut sides = [(0usize, 0usize); 2];
        for y in 0..self.height {
            let mid = center + (y as f64 - self.height as f64 / 2.) * slope;
            // Restrict the scan to the two neighbourhoods tested below.
            let span = 0.94 * self.face;
            let lo = (mid - span - 1.) as usize;
            let hi = self.width.min((mid + span + 2.) as usize);
            let row = self.row(y);
            for (x, pixel) in row.iter().enumerate().take(hi).skip(lo) {
                let along = (x as f64 - mid) / self.face;
                if !(0.59..=0.94).contains(&along.abs()) {
                    continue;
                }
                let side = &mut sides[usize::from(along > 0.)];
                side.0 += 1;
                side.1 += usize::from(range(pixel).0 > 178);
            }
        }
        sides
            .iter()
            .all(|&(n, light)| n >= self.height && light as f64 >= 0.6 * n as f64)
    }

    // One continuous contour can cut into the bottom glyph. In that case
    // shift it away from the contour while leaving the top glyph anchored.
    fn edge_line(&self, right: bool) -> bool {
        let face = self.face;
        let mid = self.width as f64 / 2.;
        let rows = (1.5 * face).ceil() as usize;
        let limit = (mid - 0.28 * face).ceil() as usize;
        let (mut good, mut close, mut last) = (0, 0, None::<usize>);
        for y in self.height - rows..self.height {
            let mut first = self.width;
            let mut end = None;
            let row = self.row(y);
            for i in 0..limit {
                let x = if right { self.width - 1 - i } else { i };
                let (lo, hi) = range(&row[x]);
                if hi <= 175 && hi - lo <= 24 {
                    first = first.min(i);
                    end = Some(i);
                }
            }
            let Some(end) = end else { continue };
            if (end - first + 1) as f64 > 3f64.max(0.14 * face) {
                continue;
            }
            if last.is_none_or(|x| x.abs_diff(end) <= 2) {
                good += 1;
                close += usize::from(mid - end as f64 - 1. < 0.56 * face);
            }
            last = Some(end);
        }
        good as f64 >= 0.86 * rows as f64 && close as f64 >= 0.55 * rows as f64
    }

    fn plain(&self) -> Option<[f64; 4]> {
        let (w, h, face) = (self.width as f64, self.height as f64, self.face);
        if !self.paper_at_edges(w / 2., 0.) {
            return None;
        }
        let right = self.edge_line(true);
        if right == self.edge_line(false) {
            return Some([w / 2., 0., 0., 0.]);
        }
        let spare = (((w - 1.1 * face) / 2.).floor() - 1.).max(0.);
        let shift = (face * 0.1).floor().min(spare);
        let center = w / 2. + if right { -shift } else { shift };
        let bottom = (0.6 * face).min(0.05 * h).floor();
        Some([center, bottom, 0., 0.])
    }

    pub(super) fn margin_axis(&mut self, ink: usize) -> Option<Option<[f64; 4]>> {
        let h = self.height as f64;
        if (ink as f64) < 0.15 * h * self.face || ink as f64 > h * self.face {
            return Some(None);
        }
        if self.repeated_cores()?
            && let Some(fit) = self.fit()
        {
            if fit.outliers > 2
                || fit.slope.abs() > 0.21
                || !self.paper_at_edges(fit.center, fit.slope)
            {
                return Some(None);
            }
            return Some(Some([fit.center, 0., fit.slope, fit.thickness]));
        }
        Some(self.plain())
    }
}
