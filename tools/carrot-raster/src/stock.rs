//! Background estimation for a white plate abutting shaded artwork.
//! Two interleaved sets of 5px tiles must agree before a local paper
//! estimate participates in the normalized convolution.
use crate::{
    Neighbors,
    components::{plane, scan},
    masks::distances,
    press::Kernel,
    publisher::Edge,
};

fn quantile(values: &mut [f64], fraction: f64) -> f64 {
    let rank = (values.len() - 1) as f64 * fraction;
    let base = rank as usize;
    let (_, v, above) = values.select_nth_unstable_by(base, f64::total_cmp);
    if rank == base as f64 {
        return *v;
    }
    let next = above.iter().copied().fold(f64::INFINITY, f64::min);
    *v + (rank - base as f64) * (next - *v)
}

#[derive(Default)]
struct Sample {
    all: Vec<f64>,
    halves: [Vec<f64>; 2],
}

impl Sample {
    fn estimate(
        &mut self,
        edge: &Edge<'_>,
        stock: &[u8],
        x: usize,
        y: usize,
    ) -> Option<(f32, f32)> {
        let w = edge.width;
        let h = stock.len() / w;
        let mut nearest = usize::MAX;
        self.all.clear();
        for half in &mut self.halves {
            half.clear();
        }
        for row in (y.saturating_sub(20)..h.min(y + 21)).step_by(2) {
            for col in (x.saturating_sub(20)..w.min(x + 21)).step_by(2) {
                let i = row * w + col;
                let d = col.abs_diff(x).pow(2) + row.abs_diff(y).pow(2);
                if stock[i] == 0 || d > 400 {
                    continue;
                }
                nearest = nearest.min(d);
                let v = f64::from(edge.tone[i]);
                self.halves[(col / 5 + row / 5) % 2].push(v);
                self.all.push(v);
            }
        }
        if nearest > 196 || self.all.len() < 19 || self.halves.iter().any(|set| set.len() < 7) {
            return None;
        }
        let center = quantile(&mut self.all, 0.5);
        if center > 201.
            || (quantile(&mut self.halves[0], 0.5) - quantile(&mut self.halves[1], 0.5)).abs() > 2.1
        {
            return None;
        }
        for v in &mut self.all {
            *v = (*v - center).abs();
        }
        let spread = quantile(&mut self.all, 0.75);
        (spread <= 3.5).then_some((center as f32, spread.max(1.) as f32))
    }
}

fn ranges(edge: &Edge<'_>) -> Vec<f32> {
    let w = edge.width;
    let h = edge.tone.len() / w;
    let mut result = vec![0.; edge.tone.len()];
    for (i, span) in result.iter_mut().enumerate() {
        let (x, y) = (i % w, i / w);
        let mut high = edge.tone[i];
        let mut low = high;
        for yy in y.saturating_sub(2)..h.min(y + 3) {
            for &v in &edge.tone[yy * w + x.saturating_sub(2)..yy * w + w.min(x + 3)] {
                high = high.max(v);
                low = low.min(v);
            }
        }
        *span = high - low;
    }
    result
}

struct Stock {
    center: Vec<f32>,
    spread: Vec<f32>,
    mass: Vec<f32>,
}

impl Stock {
    fn sample(edge: &Edge<'_>, span: &[f32]) -> Option<Self> {
        let w = edge.width;
        let h = span.len() / w;
        let n = span.len();
        let mut stock = plane(n)?;
        for (i, p) in stock.iter_mut().enumerate() {
            let v = f64::from(edge.tone[i]);
            *p = u8::from(
                edge.outer[i] > 6.
                    && edge.outer[i] < 67.
                    && (90.0..=206.).contains(&v)
                    && (f64::from(edge.gray[i]) - v).abs() < 7.
                    && span[i] < 6.5,
            );
        }
        let mut sample = Sample::default();
        let mut field = vec![0.; n];
        let mut spread = vec![0.; n];
        let mut mass = vec![0.; n];
        for y in (1..h).step_by(3) {
            for x in (1..w).step_by(3) {
                let index = y * w + x;
                if edge.inner[index] >= 17. || edge.outer[index] >= 15. {
                    continue;
                }
                let Some((v, d)) = sample.estimate(edge, &stock, x, y) else {
                    continue;
                };
                for row in y - 1..h.min(y + 2) {
                    let range = row * w + x - 1..row * w + w.min(x + 2);
                    field[range.clone()].fill(v);
                    spread[range.clone()].fill(d);
                    mass[range].fill(1.);
                }
            }
        }
        // Reuse the mass and value planes once each convolution is done.
        let mut weight = vec![0.; n];
        Kernel::Glow.apply(w, &mass, &mut weight)?;
        Kernel::Glow.apply(w, &field, &mut mass)?;
        for (p, &m) in mass.iter_mut().zip(&weight) {
            *p = (f64::from(*p) / f64::from(m).max(0.001)) as f32;
        }
        Some(Self {
            center: mass,
            spread,
            mass: weight,
        })
    }

    fn masks(&self, edge: &Edge<'_>, span: &[f32]) -> Option<(Vec<u8>, Vec<u8>)> {
        let mut eligible = plane(span.len())?;
        let mut taper = plane(span.len())?;
        for (i, &range) in span.iter().enumerate() {
            let c = f64::from(self.center[i]);
            let s = f64::from(self.spread[i]);
            let tone = f64::from(edge.tone[i]);
            if f64::from(self.mass[i]) > 0.13
                && f64::from(edge.outer[i]) < 15.1
                && tone > c + (0.165 * (255. - c)).max(1.4 * s)
                && f64::from(edge.gray[i]) > c + 1.2_f64.max(s)
            {
                eligible[i] = 1;
                let fraction = (tone - c) / (255. - c);
                taper[i] = u8::from(fraction > 0.13 && fraction < 0.83 && range > 6.);
            }
        }
        Some((eligible, taper))
    }
}

pub(crate) fn shaded(edge: &Edge<'_>) -> Option<Vec<u8>> {
    let (mut eligible, mut taper) = {
        let span = ranges(edge);
        Stock::sample(edge, &span)?.masks(edge, &span)?
    };
    let mut connected = plane(eligible.len())?;
    scan(&mut eligible, edge.width, Neighbors::Eight, 5, |_, runs| {
        let white = crate::stroke::ink_pixels(runs).any(|i| {
            edge.mask[i] != 0 && edge.inner[i] < 17. && edge.tone[i] >= 237. && edge.gray[i] >= 239
        });
        if white {
            for run in runs {
                connected[run.range()].fill(1);
            }
        }
        Some(())
    })?;
    for (a, &b) in taper.iter_mut().zip(&connected) {
        *a &= b;
    }
    let d = distances(&taper, edge.width)?;
    for (p, r) in connected.iter_mut().zip(d) {
        *p &= u8::from(r < 7.5);
    }
    Some(connected)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quartiles_keep_linear_interpolation_for_even_and_odd_samples() {
        for size in 2..40 {
            for q in [0.5, 0.75] {
                let mut v: Vec<_> = (0..size).rev().map(f64::from).collect();
                assert_eq!(quantile(&mut v, q), f64::from(size - 1) * q);
            }
        }
    }
}
