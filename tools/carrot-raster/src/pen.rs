//! Find a partly bleached pen line entering a plate. The two gray banks
//! and the dark trough are measured independently along the tensor normal.
use crate::{font_ink::median, ownership::length, press::Kernel, publisher::Edge};

const LEFT: [i32; 3] = [-6, -4, -3];
const RIGHT: [i32; 3] = [3, 4, 6];

fn normal(fine: &[f32], weights: &[f64], w: usize, center: usize) -> Option<(f64, f64)> {
    let (mut xx, mut yy, mut xy) = (0., 0., 0.);
    for (i, &weight) in weights.iter().enumerate() {
        let p = center + (i / 13) * w + i % 13 - 6 * w - 6;
        let dx = f64::from(fine[p + 1]) - f64::from(fine[p - 1]);
        let dy = f64::from(fine[p + w]) - f64::from(fine[p - w]);
        xx += weight * dx * dx;
        yy += weight * dy * dy;
        xy += weight * dx * dy;
    }
    if length(xx - yy, 2. * xy) <= 0.66 * (xx + yy) {
        return None;
    }
    let angle = 0.5 * (2. * xy).atan2(xx - yy);
    Some((angle.cos(), angle.sin()))
}

fn stable_bank(samples: &[f64]) -> Option<f64> {
    let mut anchor = [0.; 8];
    anchor.copy_from_slice(&samples[..8]);
    let center = median(&mut anchor);
    let mean = anchor.iter().sum::<f64>() / 8.;
    let variance = anchor.iter().map(|&v| (v - mean).powi(2)).sum::<f64>() / 8.;
    ((133.0..=231.).contains(&center) && variance <= 23. * 23.).then_some(center)
}

struct Profile<'a> {
    edge: &'a Edge<'a>,
    x: f64,
    y: f64,
    nx: f64,
    ny: f64,
    sign: f64,
}
impl Profile<'_> {
    fn at(&self, s: i32, n: i32) -> usize {
        let forward = self.sign * f64::from(s);
        let normal = f64::from(n);
        // All samples lie within hypot(18,11) of a center inset by 22.
        let y = (self.y + forward * self.nx + normal * self.ny).round() as usize;
        let x = (self.x - forward * self.ny + normal * self.nx).round() as usize;
        y * self.edge.width + x
    }
    fn read(&self, s: i32, n: i32) -> f64 {
        f64::from(self.edge.gray[self.at(s, n)])
    }
    fn distance(&self, s: i32, n: i32) -> f64 {
        f64::from(self.edge.outer[self.at(s, n)])
    }
    fn bank(&self, side: [i32; 3]) -> [f64; 22] {
        std::array::from_fn(|j| median(&mut side.map(|n| self.read(j as i32 - 7, n))))
    }
    fn fade_end(&self) -> Option<i32> {
        let a = self.bank(LEFT);
        let b = self.bank(RIGHT);
        let gray_a = stable_bank(&a)?;
        let gray_b = stable_bank(&b)?;
        let stroke: [f64; 22] = std::array::from_fn(|j| {
            (-1..=1)
                .map(|n| self.read(j as i32 - 7, n))
                .fold(255., f64::min)
        });
        if stroke[..8].iter().filter(|&&v| v < 135.).count() < 5 {
            return None;
        }
        let mut depth: [f64; 8] = std::array::from_fn(|j| a[j].min(b[j]) - stroke[j]);
        if median(&mut depth) < 64. {
            return None;
        }
        let mut pale = [0; 12];
        let mut count = 0;
        for j in 10..22 {
            let s = j as i32 - 7;
            if self.distance(s, 0) <= self.distance(0, 0)
                && stroke[j] > 226.
                && a[j] > 237.
                && b[j] > 237.
            {
                pale[count] = s;
                count += 1;
            }
        }
        if count < 3
            || LEFT.into_iter().chain(RIGHT).any(|n| {
                pale[..count].iter().map(|&s| self.read(s, n)).sum::<f64>() / (count as f64) < 232.
            })
        {
            return None;
        }
        let first = pale[0];
        let end = 14.min(first + 3);
        let transition = (-2..first).any(|s| {
            let v = stroke[(s + 7) as usize];
            v > 73. && v < 218.
        });
        let shoulder = (-2..=end).any(|s| {
            let j = (s + 7) as usize;
            (a[j] > gray_a + 8. && a[j] < 249.) || (b[j] > gray_b + 8. && b[j] < 249.)
        });
        (transition && shoulder).then_some(end)
    }

    fn follow(&self, out: &mut [u8]) {
        if ![5, 8, 11, 14]
            .into_iter()
            .any(|s| (-1..=1).any(|n| self.distance(s, n) < 0.6))
        {
            return;
        }
        if [-7, -5, -3]
            .into_iter()
            .map(|s| self.distance(s, 0))
            .sum::<f64>()
            / 3.
            < self.distance(0, 0) + 1.1
        {
            return;
        }
        let Some(end) = self.fade_end() else {
            return;
        };
        for n in -11i32..=11 {
            let background = median(&mut [-7, -6, -5, -4, -3, -2].map(|s| self.read(s, n)));
            for s in -2..end + 5 {
                let v = self.read(s, n);
                if v > background + 5. && (v > 201. || n.abs() <= 2) && self.distance(s, n) < 14.2 {
                    out[self.at(s, n)] = 1;
                }
            }
        }
    }
}

pub(crate) fn extend(edge: &Edge<'_>, config: &[f64], out: &mut [u8]) -> Option<()> {
    let w = edge.width;
    let h = edge.gray.len() / w;
    if config.len() != 172 || config.iter().any(|v| !(0.0..=1.).contains(v)) {
        return None;
    }
    let kernel = Kernel::decode(&config[..3])?;
    if w <= 44 || h <= 44 {
        return Some(());
    }
    let mut fine = Vec::new();
    for y in 22..h - 22 {
        for x in 22..w - 22 {
            let i = y * w + x;
            if edge.gray[i] >= 152 || edge.outer[i] < 2. || edge.outer[i] >= 15. {
                continue;
            }
            let low = [i - w, i, i + w]
                .into_iter()
                .flat_map(|j| &edge.gray[j - 1..=j + 1])
                .min()?;
            if edge.gray[i] >= low.saturating_add(28) {
                continue;
            }
            if fine.is_empty() {
                let source: Vec<_> = edge.gray.iter().copied().map(f32::from).collect();
                fine.resize(source.len(), 0.);
                kernel.apply(w, &source, &mut fine)?;
            }
            let Some((nx, ny)) = normal(&fine, &config[3..], w, i) else {
                continue;
            };
            for sign in [-1., 1.] {
                Profile {
                    edge,
                    x: x as f64,
                    y: y as f64,
                    nx,
                    ny,
                    sign,
                }
                .follow(out);
            }
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn flat_surfaces_have_no_direction() {
        let w = 51;
        let mut pixels = vec![73.; w * w];
        let weights = [1.; 169];
        assert!(normal(&pixels, &weights, w, 25 * w + 25).is_none());
        for y in 0..w {
            pixels[y * w + 25] = 0.;
        }
        assert_eq!(normal(&pixels, &weights, w, 25 * w + 25), Some((1., 0.)));
    }
}
