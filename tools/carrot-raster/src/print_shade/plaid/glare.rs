//! The original print has broad, soft flares at some crossings. Interpolate
//! the residual light only, never the stripe edges or the glyph silhouette.
use super::{Paper, Plaid, UNKNOWN};

#[derive(Clone, Copy, Default)]
struct Sample {
    value: f32,
    mass: f32,
}

pub(super) struct Glare {
    samples: Vec<Sample>,
    base: f32,
}

fn sensitivity(d: f32, base: f32) -> f32 {
    // Barely any gray can be displaced at a white stripe. Keep a small
    // floor so a light area still contributes to the surrounding fit.
    (1. + 2. * d / base) / 3.
}

impl Glare {
    pub(super) fn measure(paper: &Paper, plaid: &Plaid, edge: &[f32]) -> Self {
        let mut samples = vec![Sample::default(); edge.len()];
        for (i, &z) in paper.level.iter().enumerate() {
            // Exclude the inside of every closed gap and its white halo.
            if z == UNKNOWN || edge[i] < -1.5 {
                continue;
            }
            let d = plaid.depth(i % paper.w, i / paper.w);
            let weight = sensitivity(d, paper.base);
            samples[i] = Sample {
                value: (f32::from(z) - d) * weight,
                mass: weight * weight,
            };
        }
        spread(&mut samples, paper.w, 0);
        Self {
            samples,
            base: paper.base,
        }
    }

    pub(super) fn adjust(&self, i: usize, d: f32) -> f32 {
        let z = d + sensitivity(d, self.base) * self.samples[i].value;
        z.clamp(0., self.base + 1.)
    }
}

// A weighted pyramid crosses wide gaps in linear time. Average numerator
// and denominator together so missing data cannot look like white paper.
// Each coarser sample is centred between two input rows and columns.
fn spread(samples: &mut [Sample], w: usize, depth: usize) {
    let h = samples.len() / w;
    if depth == 5 || w.min(h) <= 2 {
        for s in samples {
            s.value /= s.mass + 0.03;
        }
        return;
    }
    let (sw, sh) = (w.div_ceil(2), h.div_ceil(2));
    let mut coarse = vec![Sample::default(); sw * sh];
    const TAPS: [f32; 4] = [1., 3., 3., 1.];
    for (y, row) in coarse.chunks_exact_mut(sw).enumerate() {
        for (x, dst) in row.iter_mut().enumerate() {
            for (j, wy) in TAPS.into_iter().enumerate() {
                let offset = (2 * y + j).saturating_sub(1).min(h - 1) * w;
                for (i, wx) in TAPS.into_iter().enumerate() {
                    let src = samples[offset + (2 * x + i).saturating_sub(1).min(w - 1)];
                    let a = wx * wy / 64.;
                    dst.value += src.value * a;
                    dst.mass += src.mass * a;
                }
            }
        }
    }
    spread(&mut coarse, sw, depth + 1);
    for (y, row) in samples.chunks_exact_mut(w).enumerate() {
        let t = y / 2 * sw;
        let b = if y % 2 == 0 {
            t.saturating_sub(sw)
        } else {
            (t + sw).min((sh - 1) * sw)
        };
        for (x, s) in row.iter_mut().enumerate() {
            let i = x / 2;
            let j = if x % 2 == 0 {
                i.saturating_sub(1)
            } else {
                (i + 1).min(sw - 1)
            };
            let v = (9. * coarse[t + i].value
                + 3. * (coarse[t + j].value + coarse[b + i].value)
                + coarse[b + j].value)
                / 16.;
            // A well-supported local measurement overrides its coarser
            // estimate, an empty cell receives pure bilinear prediction.
            const PRIOR: f32 = 0.0001;
            s.value = (s.value + PRIOR * v) / (s.mass + PRIOR);
        }
    }
}
