//! Reproduce a screen or hatch inside the translated strokes. The regular
//! ink renderer handles opacity, keyline depth and the translated pen cap.
use crate::{
    letter_art::marks::nearest, ownership::length, rgba::Image, screen_imprint::Wave,
    sound_paper::render,
};

fn byte(v: f64) -> f64 {
    f64::from(v.round() as u8)
}

enum Pattern<'a> {
    Screen {
        wave: Wave<'a>,
        contrast: f64,
    },
    Rule {
        vertical: bool,
        step: f64,
        half: f64,
    },
    Checker {
        step: f64,
    },
    Dots {
        step: f64,
        radius: f64,
        c: f64,
        s: f64,
    },
}

impl<'a> Pattern<'a> {
    fn read(w: usize, h: usize, values: &[f64], table: &'a [f64]) -> Option<Self> {
        if values.iter().any(|v| !v.is_finite()) {
            return None;
        }
        match *values {
            [0., contrast] if (0. ..=1.).contains(&contrast) => Some(Self::Screen {
                wave: Wave::read(w, h, table)?,
                contrast,
            }),
            [axis @ (1. | 2.), step, half] if step > 0. && half > 0. => Some(Self::Rule {
                vertical: axis == 2.,
                step,
                half,
            }),
            [3., step] if step >= 1e-4 => Some(Self::Checker { step }),
            [4., step, radius, c, s]
                if step >= 1e-4 && radius > 0. && c.abs().max(s.abs()) <= 1. =>
            {
                Some(Self::Dots { step, radius, c, s })
            }
            _ => None,
        }
    }

    fn at(&self, x: usize, y: usize, h: usize, distance: f64, pen: f64) -> f64 {
        match *self {
            Self::Screen { ref wave, contrast } => {
                let (a, b) = wave.at(x, y, h);
                let fade = (distance - pen * (1.8 - contrast * 0.65)).clamp(0., 1.);
                let dark = byte((0.9 * contrast - 1.35 - (a + b)) * 240. + 107.);
                255. - fade * dark * (0.35 + 0.65 * contrast)
            }
            Self::Rule {
                vertical,
                step,
                half,
            } => {
                let v = (if vertical { x } else { y }) as f64 + 0.5;
                let d = (v - (v / step).round() * step).abs();
                byte(255. * (d - half + 0.5))
            }
            Self::Checker { step } => {
                let edge = |pixel: usize| {
                    let v = pixel as f64 + 0.5;
                    let i = (v / step).floor();
                    let weight = (2. * (v - i * step).min((i + 1.) * step - v)).min(1.);
                    if i as usize % 2 == 1 { weight } else { -weight }
                };
                byte(127.5 * (1. + edge(x) * edge(y)))
            }
            Self::Dots { step, radius, c, s } => {
                let (x, y) = (x as f64, y as f64);
                let delta = |v: f64| v - step * nearest(v / step) as f64;
                let d = length(delta(c * x + s * y), delta(c * y - s * x));
                byte(255. * (d - radius + 0.5))
            }
        }
    }
}

pub fn paint(w: usize, values: &[f64], table: &[f64], layer: &mut [u8]) -> Option<usize> {
    fill(w, values, table, layer, false)
}

/// Measured pressure must precede the keyline. Keep both operations on
/// the same alpha plane even when the paper has no registered pattern.
pub fn hollow(w: usize, values: &[f64], table: &[f64], layer: &mut [u8]) -> Option<usize> {
    fill(w, values, table, layer, true)
}

fn fill(w: usize, values: &[f64], table: &[f64], layer: &mut [u8], expand: bool) -> Option<usize> {
    let h = Image::new(w, layer)?.height;
    let (&[rim, tone, pen], settings) = values.split_first_chunk::<3>()?;
    let pressure = expand.then_some(pen * 0.62);
    let inks = &[rim, tone, pen, 1.];
    if expand && settings.is_empty() {
        return render(w, inks, layer, pressure, |_, _, _| 255.);
    }
    let pattern = Pattern::read(w, h, settings, table)?;
    render(w, inks, layer, pressure, |i, distance, cap| {
        pattern.at(i % w, i / w, h, distance, cap)
    })
}
