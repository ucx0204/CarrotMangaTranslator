//! Fourier search for comic screentones. Positions that are held back to
//! validate the paper are never used for fitting. Refined frequencies
//! determine addressing of the original discrete dot bins; only the order
//! of powers is needed, never their approximate magnitudes.
use crate::{flow::Size, ownership::length};
use std::f64::consts::TAU;

pub(crate) type Axis = [f64; 2];

#[derive(Clone, Copy, Default)]
struct Wave {
    real: f64,
    imaginary: f64,
}

impl Wave {
    const ONE: Self = Self {
        real: 1.,
        imaginary: 0.,
    };

    #[inline]
    fn cis(phase: f64) -> Self {
        let (imaginary, real) = phase.sin_cos();
        Self { real, imaginary }
    }
    #[inline]
    fn rotate(self, b: Self) -> Self {
        Self {
            real: self.real * b.real - self.imaginary * b.imaginary,
            imaginary: self.real * b.imaginary + self.imaginary * b.real,
        }
    }
    #[inline]
    fn scale(self, w: f64) -> Self {
        Self {
            real: self.real * w,
            imaginary: self.imaginary * w,
        }
    }
    #[inline]
    fn conjugate(self) -> Self {
        Self {
            real: self.real,
            imaginary: -self.imaginary,
        }
    }
    fn magnitude(self) -> f64 {
        length(self.real, self.imaginary)
    }
}

fn shifts(step: Wave) -> [Wave; 5] {
    let twice = step.rotate(step);
    [twice.conjugate(), step.conjugate(), Wave::ONE, step, twice]
}

struct Probe {
    x: f64,
    y: f64,
    signal: f64,
}

pub(crate) struct Spectrum {
    samples: Vec<Probe>,
    ambiguity: f64,
}

impl Spectrum {
    pub(crate) fn training(width: usize, gray: &[u8], points: &[u32], mean: f64) -> Self {
        let count = points.len() - points.len().div_ceil(5);
        let stride = count.div_ceil(1600).max(1);
        let mut samples = Vec::with_capacity(count.min(1600));
        let mut mass = 0.;
        for (slot, &point) in points
            .iter()
            .enumerate()
            .filter_map(|(j, p)| (!j.is_multiple_of(5)).then_some(p))
            .enumerate()
        {
            if slot % stride != 0 {
                continue;
            }
            let i = point as usize;
            let signal = gray[i] as f64 - mean;
            mass += signal.abs();
            samples.push(Probe {
                x: (i % width) as f64,
                y: (i / width) as f64,
                signal,
            });
        }
        // With |axis| <= 2 and coordinates <= 65535 this guard is much
        // wider than the phase roundoff. Re-evaluate uncertain orderings
        // on the host, where equality and first-on-tie are observable.
        Self {
            samples,
            ambiguity: 1e-8 * (1. + mass),
        }
    }

    pub(crate) fn refine(&self, seed: Axis) -> Option<Axis> {
        if seed.iter().any(|x| !x.is_finite() || x.abs() > 2.) {
            return None;
        }
        let mut best = seed;
        let mut delta = 0.0025;
        for _ in 0..5 {
            let mut grid = [Wave::default(); 25];
            for point in &self.samples {
                let a = point.x * best[0] + point.y * best[1];
                let anchor = Wave::cis(TAU * a).scale(point.signal);
                // Evaluate five x steps and five y steps with just three
                // sin/cos pairs instead of one per trial.
                let dx = shifts(Wave::cis(TAU * point.x * delta));
                let dy = shifts(Wave::cis(TAU * point.y * delta));
                for (row, &phase) in grid.as_chunks_mut::<5>().0.iter_mut().zip(&dy) {
                    let y = anchor.rotate(phase);
                    for (sum, &x) in row.iter_mut().zip(&dx) {
                        let add = y.rotate(x);
                        sum.real += add.real;
                        sum.imaginary += add.imaginary;
                    }
                }
            }
            let mut maximum = -1.;
            let mut second = -1.;
            let mut location = 0usize;
            for (i, value) in grid.iter().enumerate() {
                let power = value.magnitude();
                if power > maximum {
                    second = maximum;
                    maximum = power;
                    location = i;
                } else if power > second {
                    second = power;
                }
            }
            if maximum - second <= self.ambiguity {
                return None;
            }
            best[0] += ((location % 5) as f64 - 2.) * delta;
            best[1] += ((location / 5) as f64 - 2.) * delta;
            delta /= 3.;
        }
        Some(best)
    }
}

#[derive(Clone, Copy)]
struct Frequency {
    axis: Axis,
    radius: f64,
    power: f64,
}

impl Frequency {
    fn perpendicular(self, b: Self) -> bool {
        let dot = self.axis[0] * b.axis[0] + self.axis[1] * b.axis[1];
        dot.abs() < 0.17 * self.radius * b.radius
            && (self.radius - b.radius).abs() < 0.16 * self.radius
    }
}

struct Sample {
    x: usize,
    y: usize,
    value: f64,
}

fn strongest(candidates: impl Iterator<Item = Frequency>, limit: f64) -> Option<Option<Frequency>> {
    let mut winner = None;
    let mut high = 11.;
    let mut second = 11.;
    for item in candidates {
        if item.power > high {
            second = high;
            high = item.power;
            winner = Some(item);
        } else if item.power > second {
            second = item.power;
        }
    }
    if winner.is_some() && high - second <= limit {
        return None;
    }
    Some(winner)
}

// The coarse search uses frequencies on a 64x64 grid. Only the low
// six bits of each coordinate affect phase, even for very long strips.
fn panel_peaks(samples: &[Sample]) -> Option<Option<[Axis; 2]>> {
    let phases: [Wave; 64] = std::array::from_fn(|k| Wave::cis(TAU * (k as f64 / 64.)));
    let uncertainty = 1e-7;
    let mut candidates = Vec::with_capacity(128);
    for k in 0..=29usize {
        for j in -29..=29i32 {
            // k=0, +/-j are conjugates, with identical rankings on the
            // host. Keep the one encountered first in the original loop.
            if k == 0 && j > 0 {
                continue;
            }
            let x = k as f64 / 64.;
            let y = j as f64 / 64.;
            let radius = length(x, y);
            if !(0.155..=0.49).contains(&radius) {
                continue;
            }
            let mut sum = Wave::default();
            let v = (j + 64) as usize;
            for p in samples {
                let z = phases[(p.x * k + p.y * v) & 63];
                sum.real += p.value * z.real;
                sum.imaginary += p.value * z.imaginary;
            }
            let power = sum.magnitude() / samples.len() as f64;
            if (power - 11.).abs() <= uncertainty {
                return None;
            }
            if power > 11. {
                candidates.push(Frequency {
                    axis: [x, y],
                    radius,
                    power,
                });
            }
        }
    }
    let Some(a) = strongest(candidates.iter().copied(), uncertainty)? else {
        return Some(None);
    };
    let b = strongest(
        candidates.into_iter().filter(|&b| a.perpendicular(b)),
        uncertainty,
    )?;
    Some(b.map(|b| [a.axis, b.axis]))
}

pub fn panel_axes(width: usize, gray: &[u8], points: &[u32], out: &mut [f64]) -> Option<usize> {
    Size::from_plane(gray.len(), width)?;
    if points.len() != 470 || out.len() != 4 {
        return None;
    }
    let mut sum = 0.;
    let mut samples = Vec::with_capacity(points.len());
    for &point in points {
        let i = point as usize;
        let value = *gray.get(i)? as f64;
        sum += value;
        samples.push(Sample {
            x: (i % width) & 63,
            y: (i / width) & 63,
            value,
        });
    }
    let mean = sum / points.len() as f64;
    for item in &mut samples {
        item.value -= mean;
    }
    let Some([a, b]) = panel_peaks(&samples)? else {
        return Some(0);
    };
    out[..2].copy_from_slice(&a);
    out[2..].copy_from_slice(&b);
    Some(1)
}
