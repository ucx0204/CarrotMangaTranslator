//! Detect light diagonal manga screentones under unboxed captions.
//! The 1D diagonal sums supply only the initial pitch. The shared 2D
//! solver independently refines each axis for scanner shear and validates
//! a fitted tone table using the fifth of the paper it has not seen.
use super::Field;
use crate::screen_texture;
use std::f64::consts::TAU;

struct Profile {
    rising: Vec<f64>,
    falling: Vec<f64>,
    mass: f64,
}

impl Profile {
    fn read(f: &Field<'_>, locations: &[u32]) -> Option<Self> {
        if locations.len() < 430 {
            return None;
        }
        let count = locations.len() - locations.len().div_ceil(5);
        let training = locations
            .iter()
            .enumerate()
            .filter(|(j, _)| j % 5 != 0)
            .map(|(_, i)| *i as usize);
        let mean =
            training.clone().map(|i| u64::from(f.gray[i])).sum::<u64>() as f64 / count as f64;
        if !(214.0..254.9).contains(&mean) {
            return None;
        }
        let (w, h) = (f.frame.w, f.frame.h);
        let mut rising = vec![0.; w + h];
        let mut falling = vec![0.; w + h];
        let mut mass = 0.;
        for i in training {
            let a = f.gray[i] as f64 - mean;
            let (x, y) = (i % w, i / w);
            rising[x + y] += a;
            falling[x + h - y] += a;
            mass += a.abs();
        }
        (mass > 2.1 * count as f64).then_some(Self {
            rising,
            falling,
            mass,
        })
    }

    fn power(&self, pitch: f64) -> f64 {
        let (sin, cos) = (TAU * pitch).sin_cos();
        let (mut a, mut b, mut c, mut d) = (0., 0., 0., 0.);
        let (mut u, mut v) = (1., 0.);
        for (&x, &y) in self.rising.iter().zip(&self.falling) {
            a += u * x;
            b += v * x;
            c += u * y;
            d += v * y;
            (u, v) = (u * cos - v * sin, u * sin + v * cos);
        }
        (a * a + b * b).min(c * c + d * d)
    }

    fn guess(&self) -> Option<f64> {
        let mut best = (0., 0.);
        for j in 21..=175 {
            let f = j as f64 / 500.;
            let power = self.power(f);
            if power > best.0 {
                best = (power, f)
            }
        }
        // Both diagonals must have a peak at the same frequency. A single
        // surviving row of kana or panel hatching is not a dot screen.
        (best.0 > (self.mass * 0.16).powi(2)).then_some(best.1)
    }
}

pub(super) fn predict(f: &Field<'_>, samples: &[u32]) -> Option<Vec<u8>> {
    let q = Profile::read(f, samples)?.guess()?;
    let mut params = [0.; 14];
    params[..5].copy_from_slice(&[q, q, q, -q, 1.]);
    for (i, w) in params[5..].iter_mut().enumerate() {
        *w = (-1.35 * i as f64).exp()
    }
    let mut pixels = vec![0; f.gray.len()];
    let mut levels = vec![0.; 1024];
    let mut fit = [0.; 8];
    let w = f.frame.w;
    screen_texture::screen_fit(w, f.gray, samples, &params, &mut levels, &mut fit)?;
    let [ax, ay, bx, by, center, gain, corr, error] = fit;
    if corr < 0.865
        || error > 5.
        || (ax - bx).abs() > 0.007
        || (ay + by).abs() > 0.007
        || gain < 0.72
        || gain > 1.199
        || error > (255. - center) * 0.78
    {
        return None;
    }
    screen_texture::predict(w, &levels, &fit[..6], &mut pixels)?;
    Some(pixels)
}
