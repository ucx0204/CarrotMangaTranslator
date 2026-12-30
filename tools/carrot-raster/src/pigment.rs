//! Recover a shared cubic colour field from disconnected pieces of a
//! printed title. All groups have equal voting weight, regardless of area.
use crate::{
    components::{Component, Neighbors, Run, plane, scan},
    mask_distances,
};

const TERMS: usize = 10;
const SAMPLES: usize = 21;
const MAX_VOTERS: usize = 320;
type Curve = [f64; TERMS];
type System = [[f64; TERMS + 1]; TERMS];

struct Sample {
    basis: Curve,
    level: f64,
}

struct Group {
    center: f64,
    area: usize,
    points: Vec<u32>,
    samples: Vec<Sample>,
}

#[derive(Clone, Copy)]
struct Field<'a> {
    tone: &'a [u8],
    width: usize,
    height: usize,
}

fn basis(x: f64, y: f64) -> Curve {
    [
        1.,
        x,
        y,
        x * x,
        x * y,
        y * y,
        x * x * x,
        x * x * y,
        x * y * y,
        y * y * y,
    ]
}

fn predict(coef: &Curve, terms: &Curve) -> f64 {
    coef.iter().zip(terms).fold(0., |sum, (a, b)| sum + a * b)
}

impl Group {
    fn error(&self, coef: &Curve) -> f64 {
        let mut errors = [0.; SAMPLES];
        for (dst, sample) in errors.iter_mut().zip(&self.samples) {
            *dst = (predict(coef, &sample.basis) - sample.level).abs();
        }
        *errors.select_nth_unstable_by(SAMPLES / 2, f64::total_cmp).1
    }
}

fn solve(mut matrix: System) -> Option<Curve> {
    // Match pivot choice and operation order in solveLinearSystem.
    for p in 0..TERMS {
        let mut best = p;
        for row in p + 1..TERMS {
            if matrix[row][p].abs() > matrix[best][p].abs() {
                best = row;
            }
        }
        matrix.swap(p, best);
        let divisor = matrix[p][p];
        if divisor.abs() <= 1e-10 {
            return None;
        }
        for v in &mut matrix[p][p..] {
            *v /= divisor;
        }
        let pivot = matrix[p];
        for (row, values) in matrix.iter_mut().enumerate() {
            let factor = values[p];
            if row == p || factor.abs() <= 1e-10 {
                continue;
            }
            for (value, v) in values[p..].iter_mut().zip(&pivot[p..]) {
                *value -= factor * v;
            }
        }
    }
    Some(matrix.map(|r| r[TERMS]))
}

fn surface(groups: &[&Group], indices: &[usize]) -> Option<Curve> {
    let mut matrix = [[0.; TERMS + 1]; TERMS];
    let prior = [0.0001, 0.02, 0.02, 0.06, 0.06, 0.06, 0.1, 0.1, 0.1, 0.1];
    for (i, p) in prior.into_iter().enumerate() {
        matrix[i][i] = p;
    }
    for &k in indices {
        for sample in &groups[k].samples {
            for (i, row) in matrix.iter_mut().enumerate() {
                let term = sample.basis[i];
                row[TERMS] += term * sample.level;
                for (v, t) in row[..=i].iter_mut().zip(&sample.basis) {
                    *v += term * t;
                }
            }
        }
    }
    for i in 0..TERMS {
        for j in 0..i {
            matrix[j][i] = matrix[i][j];
        }
    }
    solve(matrix)
}

// Math.hypot on a vector uses a scaled, compensated sum of squares.
fn norm(coef: &[f64]) -> f64 {
    let maximum = coef.iter().fold(0f64, |a, x| a.max(x.abs()));
    if maximum == 0. {
        return 0.;
    }
    let (mut sum, mut compensation) = (0., 0.);
    for v in coef {
        let n = v / maximum;
        let term = n * n - compensation;
        let next = sum + term;
        compensation = (next - sum) - term;
        sum = next;
    }
    sum.sqrt() * maximum
}

fn initial_curve(groups: &[&Group]) -> Option<Curve> {
    let mut state = 417u32;
    let mut best = f64::NEG_INFINITY;
    let mut chosen = None;
    let mut order = [0; MAX_VOTERS];
    let order = &mut order[..groups.len()];
    for iteration in 0..128 {
        for (i, k) in order.iter_mut().enumerate() {
            *k = i;
        }
        let count = (4 + iteration % 5).min(order.len());
        for j in 0..count {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            let k = j + ((u64::from(state) * (order.len() - j) as u64) >> 32) as usize;
            order.swap(j, k);
        }
        let coef = surface(groups, &order[..count])?;
        let mut support = 0.;
        for g in groups {
            let d = g.error(&coef) / 8.5;
            support += (1. - d * d).max(0.);
        }
        let score = support / groups.len() as f64 - 0.000032 * norm(&coef[1..]);
        if score > best {
            chosen = Some(coef);
            best = score;
        }
    }
    chosen
}

fn shared_curve(groups: &[&Group], width: usize) -> Option<Option<Curve>> {
    if !(5..=MAX_VOTERS).contains(&groups.len()) {
        return Some(None);
    }
    let mut chosen = initial_curve(groups)?;
    let mut inliers = Vec::with_capacity(groups.len());
    let (mut left, mut right) = (width as f64, 0f64);
    let mut tight = 0;
    for (i, g) in groups.iter().enumerate() {
        let error = g.error(&chosen);
        if error < 9. {
            inliers.push(i);
            tight += usize::from(error < 2.);
            left = left.min(g.center);
            right = right.max(g.center);
        }
    }
    if inliers.len() < 5
        || (inliers.len() as f64) < 0.54 * groups.len() as f64
        || right - left < 0.48 * width as f64
    {
        return Some(None);
    }
    let mut shades = Vec::with_capacity(inliers.len() * SAMPLES);
    for &i in &inliers {
        shades.extend(groups[i].samples.iter().map(|s| predict(&chosen, &s.basis)));
    }
    shades.sort_unstable_by(f64::total_cmp);
    let low = (0.1 * shades.len() as f64) as usize;
    let high = (0.9 * (shades.len() - 1) as f64) as usize;
    let agreement = inliers.len() >= 8 && tight as f64 >= 0.8 * groups.len() as f64;
    if shades[high] - shades[low] < if agreement { 8. } else { 15. } {
        return Some(None);
    }
    for _ in 0..2 {
        chosen = surface(groups, &inliers)?;
        inliers.clear();
        for (i, g) in groups.iter().enumerate() {
            if g.error(&chosen) < 10. {
                inliers.push(i);
            }
        }
        if inliers.len() < 5 {
            return Some(None);
        }
    }
    Some(Some(chosen))
}

fn distances(mask: &[u8], width: usize) -> Option<Vec<f32>> {
    let mut out = Vec::new();
    out.try_reserve_exact(mask.len()).ok()?;
    out.resize(mask.len(), 0.);
    mask_distances(mask, width, &mut out).then_some(out)
}

fn away_from_edge(c: Component, width: usize, height: usize) -> bool {
    c.left > 1 && c.top > 1 && c.right < width - 1 && c.bottom < height - 1
}

impl Field<'_> {
    fn local_range(self, i: usize) -> u8 {
        let mut lo = u8::MAX;
        let mut hi = 0;
        for k in [i - self.width, i, i + self.width] {
            let v = &self.tone[k - 1..=k + 1];
            lo = lo.min(v[0]).min(v[1]).min(v[2]);
            hi = hi.max(v[0]).max(v[1]).max(v[2]);
        }
        hi - lo
    }

    fn seeds(self) -> Option<Vec<u8>> {
        let mut flat = plane(self.tone.len())?;
        for y in 1..self.height - 1 {
            for x in 1..self.width - 1 {
                let i = y * self.width + x;
                if (6..162).contains(&self.tone[i]) && self.local_range(i) < 15 {
                    flat[i] = 1;
                }
            }
        }
        Some(flat)
    }

    fn level(self, runs: &[Run], area: usize) -> u8 {
        let mut hist = [0usize; 256];
        for run in runs {
            for &value in &self.tone[run.range()] {
                hist[value as usize] += 1;
            }
        }
        let mut total = 0;
        for (level, count) in hist.into_iter().enumerate() {
            total += count;
            if total > area / 2 {
                return level as u8;
            }
        }
        255
    }

    fn add_rim(self, rect: Component, shape: &mut [u8], p: usize) {
        let x = p % self.width;
        let y = p / self.width;
        for row in rect.top.max(y.saturating_sub(3))..rect.bottom.min(y + 4) {
            let half = (12 - row.abs_diff(y).pow(2)).isqrt();
            for col in rect.left.max(x.saturating_sub(half))..rect.right.min(x + half + 1) {
                if self.tone[row * self.width + col].abs_diff(self.tone[p]) < 30 {
                    shape[(row - rect.top) * rect.width() + col - rect.left] = 1;
                }
            }
        }
    }

    fn sample(self, indices: &[u32]) -> Vec<Sample> {
        if indices.len() < 6 {
            return Vec::new();
        }
        (0..SAMPLES)
            .map(|j| {
                let i = indices[(2 * j + 1) * indices.len() / (2 * SAMPLES)] as usize;
                let x = 2. * (i % self.width) as f64 / (self.width - 1) as f64 - 1.;
                let y = 2. * (i / self.width) as f64 / (self.height - 1) as f64 - 1.;
                Sample {
                    basis: basis(x, y),
                    level: f64::from(self.tone[i]),
                }
            })
            .collect()
    }

    fn group(self, part: Component, runs: &[Run]) -> Option<Option<Group>> {
        if !away_from_edge(part, self.width, self.height)
            || part.width().min(part.height()) < 3
            || part.area as f64 > 0.3 * self.width as f64 * self.height as f64
        {
            return Some(None);
        }
        let level = self.level(runs, part.area);
        if !(10..=153).contains(&level) {
            return Some(None);
        }
        let region = Component {
            left: part.left.saturating_sub(6),
            top: part.top.saturating_sub(6),
            right: self.width.min(part.right + 6),
            bottom: self.height.min(part.bottom + 6),
            area: part.area,
        };
        let w = region.width();
        let mut shape = plane(w * region.height())?;
        for run in runs {
            for p in run.range() {
                self.add_rim(region, &mut shape, p);
            }
        }
        let near = distances(&shape, w)?;
        for v in &mut shape {
            *v = 1 - *v;
        }
        let interior = distances(&shape, w)?;
        let mut indices = Vec::new();
        let mut points = Vec::new();
        let (mut margin, mut contrast) = (0, 0);
        let mut thickness = 0f32;
        // Iterate the crop in page order for the same sample quantiles as
        // a row-major bitmap, regardless of component discovery order.
        for (i, &background) in shape.iter().enumerate() {
            let p = (region.top + i / w) * self.width + region.left + i % w;
            if background == 0 {
                points.push(p as u32);
            }
            thickness = thickness.max(interior[i]);
            if interior[i] >= 2.5 {
                indices.push(p as u32);
            }
            if near[i] >= 1.5 && near[i] < 5. {
                margin += 1;
                contrast += usize::from(self.tone[p].abs_diff(level) > 45);
            }
        }
        if f64::from(thickness) < 1.9
            || (contrast as f64) < 0.56 * margin as f64
            || margin < 8
            || points.len() < 45
            || (points.len() as f64) < 0.061 * part.width() as f64 * part.height() as f64
        {
            return Some(None);
        }
        Some(Some(Group {
            center: part.left as f64 + part.width() as f64 / 2.,
            area: part.area,
            points,
            samples: self.sample(&indices),
        }))
    }
}

impl Field<'_> {
    fn residuals(self, c: &Curve) -> Option<Vec<f32>> {
        let mut result = Vec::new();
        result.try_reserve_exact(self.tone.len()).ok()?;
        for row in 0..self.height {
            let y = 2. * row as f64 / (self.height - 1) as f64 - 1.;
            let a = c[0] + y * (c[2] + y * (c[5] + y * c[9]));
            let b = c[1] + y * (c[4] + y * c[8]);
            let d = c[3] + y * c[7];
            for col in 0..self.width {
                let x = 2. * col as f64 / (self.width - 1) as f64 - 1.;
                let observed = f64::from(self.tone[row * self.width + col]);
                result.push((observed - (a + x * (b + x * (d + x * c[6])))).abs() as f32);
            }
        }
        Some(result)
    }

    fn visible_edge(self, runs: &[Run], matched: &[u8]) -> bool {
        let mut perimeter = 0;
        let mut visible = 0;
        for run in runs {
            for i in run.range() {
                let x = i % self.width;
                let y = i / self.width;
                if x < 4 || y < 4 || x + 4 >= self.width || y + 4 >= self.height {
                    continue;
                }
                let stride = self.width as isize;
                for step in [1, -1, stride, -stride] {
                    let at = |n| (i as isize + n * step) as usize;
                    if matched[at(1)] != 0 {
                        continue;
                    }
                    perimeter += 1;
                    let differs = |n| self.tone[at(n)].abs_diff(self.tone[i]) > 31;
                    visible += usize::from(differs(3) || differs(4));
                }
            }
        }
        perimeter >= 8 && visible as f64 > 0.51 * perimeter as f64
    }

    fn extend_across_art(self, output: &mut [u8], error: &[f32]) -> Option<()> {
        let mut matched = plane(output.len())?;
        for y in 1..self.height - 1 {
            for x in 1..self.width - 1 {
                let i = y * self.width + x;
                if error[i] < 12. && self.local_range(i) < 27 {
                    matched[i] = 1;
                }
            }
        }
        let mut work = matched.clone();
        scan(&mut work, self.width, Neighbors::Eight, 18, |c, runs| {
            if c.area as f64 > 0.24 * self.width as f64 * self.height as f64
                || !away_from_edge(c, self.width, self.height)
            {
                return Some(());
            }
            let close = runs
                .iter()
                .flat_map(|run| run.range())
                .filter(|&i| error[i] < 5.)
                .count();
            if close as f64 >= 0.7 * c.area as f64 && self.visible_edge(runs, &matched) {
                for run in runs {
                    output[run.range()].fill(1);
                }
            }
            Some(())
        })
    }

    fn apply(self, groups: &[Group], coef: &Curve, output: &mut [u8]) -> Option<bool> {
        let error = self.residuals(coef)?;
        output.fill(0);
        for g in groups {
            let mut close = 0;
            let mut strong = 0;
            for &p in &g.points {
                close += usize::from(error[p as usize] < 18.);
                strong += usize::from(error[p as usize] < 13.);
            }
            let all = close as f64 > 0.66 * g.points.len() as f64;
            if (if all { g.points.len() } else { strong }) < 28 {
                continue;
            }
            for &p in &g.points {
                if all || error[p as usize] < 13. {
                    output[p as usize] = 1;
                }
            }
        }
        let size = output.iter().filter(|&&v| v != 0).count();
        if (size as f64) < (0.045 * self.width as f64 * self.height as f64).min(6000.) {
            return Some(false);
        }
        self.extend_across_art(output, &error)?;
        let distance = distances(output, self.width)?;
        for (i, dst) in output.iter_mut().enumerate() {
            if f64::from(distance[i]) <= 2.3 && error[i] < 27. {
                *dst = 1;
            }
        }
        Some(true)
    }
}

/// Estimate the mask for a display title. None is reserved for a rejected
/// input or exhausted scratch budget. Some(false) means no pigment consensus.
pub fn printed_pigment(tone: &[u8], width: usize, output: &mut [u8]) -> Option<bool> {
    if width < 3
        || tone.len() != output.len()
        || tone.len() > 1_500_000
        || !tone.len().is_multiple_of(width)
        || tone.len() / width < 3
    {
        return None;
    }
    let field = Field {
        tone,
        width,
        height: tone.len() / width,
    };
    let mut flat = field.seeds()?;
    let mut groups = Vec::new();
    let mut voters = 0usize;
    let mut total = 0;
    scan(&mut flat, width, Neighbors::Eight, 19, |part, runs| {
        if voters > MAX_VOTERS {
            return Some(());
        }
        if let Some(group) = field.group(part, runs)? {
            total += group.points.len();
            if total > 4 * tone.len() {
                return None;
            }
            voters += usize::from(!group.samples.is_empty());
            groups.push(group);
        }
        Some(())
    })?;
    if !(5..=MAX_VOTERS).contains(&voters) {
        return Some(false);
    }
    // The original component list is stable, descending by seed area.
    // RANSAC draws indices into that order, including ties.
    groups.sort_by_key(|g| std::cmp::Reverse(g.area));
    let selected: Vec<_> = groups.iter().filter(|g| !g.samples.is_empty()).collect();
    let Some(coef) = shared_curve(&selected, width)? else {
        return Some(false);
    };
    field.apply(&groups, &coef, output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn continuous_title_over_differently_shaded_panels() {
        let (w, h) = (380, 90);
        let mut tone = vec![0; w * h];
        let mut dst = vec![0; w * h];
        for (i, v) in tone.iter_mut().enumerate() {
            let (x, y) = (i % w, i / w);
            *v = if x > 190 {
                18 + ((x + 3 * y) % 13) as u8
            } else {
                215 + ((x + 3 * y) % 16) as u8
            };
        }
        assert_eq!(printed_pigment(&tone, w, &mut dst), Some(false));
        for start in (13..).step_by(41).take(9) {
            for y in 16..72 {
                for x in start..start + 28 {
                    if x < start + 12 || y < 27 || (y > 39 && y < 50 && x < start + 23) {
                        tone[y * w + x] = (60. + 65. * x as f64 / w as f64).round() as u8;
                    }
                }
            }
        }
        assert_eq!(printed_pigment(&tone, w, &mut dst), Some(true));
        for start in (13..).step_by(41).take(9) {
            assert_eq!(dst[42 * w + start + 6], 1);
        }
        assert_eq!(dst[60 * w + 40], 0);
        assert_eq!(dst[44 * w + 335], 0);
        for v in &mut tone {
            if *v > 40 && *v < 160 {
                *v = 83;
            }
        }
        assert_eq!(printed_pigment(&tone, w, &mut dst), Some(false));
    }

    #[test]
    fn degenerate_inputs_never_reach_the_solver() {
        assert!(solve([[0.; TERMS + 1]; TERMS]).is_none());
        assert_eq!(norm(&[0.; 10]), 0.);
        assert_eq!(norm(&[3., 4.]), 5.);
        assert_eq!(printed_pigment(&[0; 9], 3, &mut [0; 8]), None);
        assert_eq!(printed_pigment(&[0; 9], 0, &mut [0; 9]), None);
        assert_eq!(printed_pigment(&[0; 9], 4, &mut [0; 9]), None);
    }
}
