//! Distinguish an outlined brush stroke from a garment merged by a
//! lower-resolution detector. A single wide patch of paper is insufficient:
//! there must be several independently sampled edges of comparable width.
use crate::{
    Component, Neighbors,
    components::{Run, plane, scan},
    font_ink::median,
    masks::distances,
    ownership::length,
    stroke::{ink_pixels, threshold},
};

struct Page<'a> {
    tone: &'a [u8],
    owned: &'a [u8],
    width: usize,
    height: usize,
}
impl Page<'_> {
    fn ray(&self, pos: usize, dx: f64, dy: f64) -> Option<f64> {
        let (x, y) = ((pos % self.width) as f64, (pos / self.width) as f64);
        let sample = |step: i32| {
            let r = f64::from(step);
            let cx = (x + dx * r).round();
            let cy = (y + dy * r).round();
            if cx < 0. || cy < 0. || cx >= self.width as f64 || cy >= self.height as f64 {
                return None;
            }
            self.tone
                .get(cy as usize * self.width + cx as usize)
                .copied()
        };
        let mut paper = 0;
        for r in 2..=17 {
            let v = sample(r)?;
            if v > 229 {
                paper += 1;
            } else if r >= 5 && v <= 215 && paper as f64 >= 0.84 * f64::from(r - 2) {
                let bank = (r + 1..=r + 3)
                    .filter_map(sample)
                    .filter(|&n| n < 202)
                    .count();
                if bank >= 2 {
                    return Some(f64::from(r));
                }
            }
        }
        None
    }

    fn trusted(&self, part: Component, runs: &[Run]) -> bool {
        if part.margin(self.width, self.height) < 4 || part.width().max(part.height()) < 7 {
            return false;
        }
        let overlap = ink_pixels(runs).filter(|&i| self.owned[i] != 0).count();
        overlap as f64 >= 0.26 * part.area as f64
    }

    fn paper(&self, part: Component, runs: &[Run], radii: &mut Vec<f64>) -> Option<bool> {
        let frame = part.padded(self.width, self.height, 23);
        let ink = frame.raster(runs, self.width)?;
        let field = distances(&ink, frame.w)?;
        let (mut ring, mut light) = (0, 0);
        for (i, &d) in field.iter().enumerate() {
            if !(2.5..6.5).contains(&d) {
                continue;
            }
            ring += 1;
            light += usize::from(self.tone[frame.index(i, self.width)] >= 232);
        }
        if ring == 0 || (light as f64) < 0.86 * ring as f64 {
            return Some(false);
        }
        let mut rays = Vec::new();
        for (i, &bit) in ink.iter().enumerate() {
            if bit == 0 {
                continue;
            }
            let diff = |d: usize| f64::from(field[i + d]) - f64::from(field[i - d]);
            let (dx, dy) = (diff(2), diff(2 * frame.w));
            let norm = length(dx, dy);
            if norm < 1.15 {
                continue;
            }
            if let Some(r) = self.ray(frame.index(i, self.width), dx / norm, dy / norm) {
                rays.push(r);
            }
        }
        if rays.len() >= 6 {
            radii.push(median(&mut rays));
        }
        Some(true)
    }
}

fn shared(anchors: usize, radii: &mut [f64]) -> Option<f64> {
    if anchors < 4 || radii.len() < 3 {
        return None;
    }
    let radius = median(radii);
    let stable = radii.iter().filter(|&&r| (r - radius).abs() <= 3.).count();
    (stable as f64 >= 0.75 * radii.len() as f64).then_some(radius)
}

pub fn recover(width: usize, tone: &[u8], owned: &[u8], out: &mut [u8]) -> Option<usize> {
    let n = tone.len();
    if n == 0
        || n > 1_500_000
        || width == 0
        || !n.is_multiple_of(width)
        || owned.len() != n
        || out.len() != n
    {
        return None;
    }
    let page = Page {
        tone,
        owned,
        width,
        height: n / width,
    };
    let mut mask = threshold(tone, 135)?;
    let mut anchors = 0;
    let mut radii = Vec::new();
    let mut core = plane(n)?;
    scan(&mut mask, width, Neighbors::Eight, 45, |part, runs| {
        if page.trusted(part, runs) && page.paper(part, runs, &mut radii)? {
            anchors += 1;
            for run in runs {
                core[run.range()].fill(1);
            }
        }
        Some(())
    })?;
    let Some(radius) = shared(anchors, &mut radii) else {
        return Some(0);
    };
    let d = distances(&core, width)?;
    let figure = (0..n)
        .filter(|&i| tone[i] < 135 && owned[i] != 0 && d[i] > 14.)
        .nth(799);
    if figure.is_none() {
        return Some(0);
    }
    for (i, &v) in d.iter().enumerate() {
        let v = f64::from(v);
        out[i] = u8::from(v <= radius + 1. && (v < 2.4 || tone[i] > 192));
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn insufficient_or_split_rims_do_not_claim_a_figure() {
        assert_eq!(shared(3, &mut [7., 7., 6.]), None);
        assert_eq!(shared(5, &mut [5., 6., 6., 7., 9.]), Some(6.));
        assert_eq!(shared(5, &mut [5., 6., 14., 15.]), None);
    }
}
