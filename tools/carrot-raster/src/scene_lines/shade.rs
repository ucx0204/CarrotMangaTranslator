//! Fit the two sides of a pen stroke separately. Interpolating its shadow
//! with the paper would drag a dark smear into each missing section.
use super::{
    Field,
    contours::{Join, Tip, View},
};

struct Surface {
    value: Vec<f32>,
    shadow: Vec<f32>,
    pin: Vec<bool>,
}

impl Field {
    fn bank(&self, view: &View<'_>, tip: Tip, direction: isize, side: isize) -> f64 {
        let mut samples = [0u8; 20];
        let mut count = 0;
        for i in 0..5 {
            let offset = i * direction;
            let y = tip.y.wrapping_add_signed(offset);
            if y >= view.rows {
                break;
            }
            let x = (tip.x + tip.slope * offset as f64).round() as usize;
            for j in 3..=6 {
                let col = x.wrapping_add_signed(j * side);
                if col >= view.cols {
                    continue;
                }
                let p = view.at(col, y);
                if self.ink[p] == 0 && self.clean[p] != 0 {
                    samples[count] = self.clean[p];
                    count += 1;
                }
            }
        }
        if count == 0 {
            if side < 0 { tip.left } else { tip.right }
        } else {
            samples[..count].sort_unstable();
            f64::from(samples[56 * count / 100])
        }
    }

    fn contour(&self, s: &mut Surface, join: Join) {
        let view = self.view(join.transpose);
        let (a, b) = (join.first, join.last);
        let gap = b.y - a.y;
        let (left, right) = (-1, 1);
        let start = [
            self.bank(&view, a, -1, left),
            self.bank(&view, a, -1, right),
        ];
        let end = [self.bank(&view, b, 1, left), self.bank(&view, b, 1, right)];
        let stepped = (a.left - a.right).abs().max((b.left - b.right).abs()) > 15.;
        for k in 0..=gap {
            let f = k as f64 / gap as f64;
            let mix = |l: f64, r: f64| l + (r - l) * f;
            let bend = (a.slope - join.slope) * (1. - f) + (join.slope - b.slope) * f;
            let x = a.x + join.slope * k as f64 + f * (1. - f) * gap as f64 * bend * 0.63;
            let y = a.y + k;
            let sigma = mix(a.sigma, b.sigma).max(0.43) + 0.04;
            let peak = mix(a.mass, b.mass) / ((2. * std::f64::consts::PI).sqrt() * sigma);
            let l = mix(start[0], end[0]);
            let r = mix(start[1], end[1]);
            let shade = mix(a.shade, b.shade);
            let first = (x.floor() as usize).saturating_sub(4);
            let last = (x.ceil() as usize + 4).min(view.cols - 1);
            for j in first..=last {
                let p = view.at(j, y);
                if self.ink[p] == 0 {
                    continue;
                }
                let z = j as f64 - x;
                let m = (0.5 + z * 0.38).clamp(0., 1.);
                let value = l * (1. - m) + r * m;
                s.value[p] = value as f32;
                s.pin[p] |= stepped && z.abs() < 2.5;
                let alpha = (-0.5 * z * z / (sigma * sigma)).exp();
                let depth = peak.min((value - shade) * 1.14) * alpha;
                s.shadow[p] = s.shadow[p].max(depth as f32);
            }
        }
    }

    fn free_pixels(&self, s: &mut Surface) -> Vec<usize> {
        let mut free = Vec::new();
        for (i, &v) in self.ink.iter().enumerate() {
            if s.pin[i] {
                continue;
            }
            if v != 0 {
                s.value[i] = self.level as f32;
                free.push(i);
            } else if (self.clean[i].saturating_sub(self.light[i]) >= 15 || self.light[i] < 150)
                && i > self.w
                && i + self.w < self.ink.len()
                && self.ink[i - 1] | self.ink[i + 1] | self.ink[i - self.w] | self.ink[i + self.w]
                    != 0
            {
                // Neighboring ink may constrain a line, but is not paper.
                // These temporary values are never written to the output.
                free.push(i);
                s.value[i] = self.level as f32;
            }
        }
        free
    }

    pub(super) fn restore(&self, paths: &[Join]) -> Option<Vec<u8>> {
        let n = self.light.len();
        let mut surface = Surface {
            value: self.clean.iter().map(|&v| f32::from(v)).collect(),
            shadow: vec![0.; n],
            pin: vec![false; n],
        };
        for &path in paths {
            self.contour(&mut surface, path)
        }
        let free = self.free_pixels(&mut surface);
        let w = self.w;
        let level = &mut surface.value;
        // Solve the discrete Laplace equation on the irregular missing
        // region, holding both banks fixed across a confirmed contour.
        let mut residual = 0.;
        for _ in 0..120 {
            residual = 0.;
            for &i in &free {
                let next = (level[i - 1] + level[i + 1] + level[i - w] + level[i + w]) * 0.25;
                let change = next - level[i];
                level[i] += 1.66 * change;
                residual += change.abs();
            }
            if residual < free.len() as f32 * 0.03 {
                break;
            }
        }
        if residual > free.len() as f32 * 0.12 {
            return None;
        }
        Some(
            level
                .iter()
                .zip(surface.shadow)
                .map(|(v, ink)| (v - ink).round() as u8)
                .collect(),
        )
    }
}
