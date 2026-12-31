//! An outlined aside may hide a stretch of the balloon outline. Measure
//! the two visible ends independently. Connecting arbitrary black strokes
//! here would erase panel borders, so the whole exterior must fit a ramp.
use super::Field;
use crate::{font_ink::median, patch::distance_field};

struct Strip<'a> {
    f: &'a Field<'a>,
    flip: bool,
}

#[derive(Clone, Copy)]
struct Sample {
    y: usize,
    gray: u8,
    first: usize,
    edge: Option<f64>,
}

struct Tangent {
    y: usize,
    x: f64,
    slope: f64,
}

struct Gap {
    top: Tangent,
    bottom: Tangent,
    pen: f64,
}

impl Strip<'_> {
    // In local scan order we always encounter the shaded bank first.
    fn at(&self, x: usize, y: usize) -> usize {
        let w = self.f.w;
        y * w + if self.flip { w - 1 - x } else { x }
    }

    fn sample(&self, y: usize, ink: &[u8], widths: &mut Vec<f64>) -> Option<Sample> {
        let f = self.f;
        let mut bank = [0u8; 5];
        for (k, b) in bank.iter_mut().enumerate() {
            let x = k + 3;
            *b = f.gray[self.at(x, y)];
            if f.gray[self.at(f.w - 1 - x, y)] < 243 {
                return None;
            }
        }
        bank.sort_unstable();
        if bank[4] - bank[0] > 12 {
            return None;
        }
        let gray = bank[2];
        let first = (0..f.w).find(|&x| f.owner[self.at(x, y)] != 0)?;
        if first < 12 || first + 6 >= f.w {
            return None;
        }
        let edge = self.edge(y, first, gray, ink, widths);
        Some(Sample {
            y,
            gray,
            first,
            edge,
        })
    }

    // Subpixel crossing from the frame to its white interior. Only the
    // lighter rows can also resolve the outside edge of the black rule.
    fn edge(
        &self,
        y: usize,
        first: usize,
        gray: u8,
        ink: &[u8],
        widths: &mut Vec<f64>,
    ) -> Option<f64> {
        let f = self.f;
        let value = |x| f.gray[self.at(x, y)];
        let x = (12..f.w - 2).rev().find(|&x| value(x) < 128)?;
        if x + 7 >= f.w
            || x.abs_diff(first) > 4
            || (x - 7..x + 4).any(|u| ink[self.at(u, y)] != 0)
            || (x - 7..x - 3).any(|u| value(u).abs_diff(gray) > 12)
            || (x + 2..x + 7).any(|u| value(u) < 243)
        {
            return None;
        }
        let cross = |u, mid: f64| {
            let g = f64::from(value(u));
            u as f64 + (mid - g) / (f64::from(value(u + 1)) - g)
        };
        let right = cross(x, 127.5);
        if gray > 135 {
            let j = (x - 5..=x).find(|&u| 2 * u16::from(value(u)) < u16::from(gray))?;
            let width = right - cross(j - 1, f64::from(gray) / 2.);
            if !(0.85..=3.5).contains(&width) || (x - 3..=x).all(|u| value(u) >= 87) {
                return None;
            }
            widths.push(width);
        }
        Some(right)
    }
}

impl Tangent {
    fn fit(samples: &[Sample], y: usize) -> Option<Self> {
        let count = samples.len() as f64;
        let cy = (samples[0].y + samples.last()?.y) as f64 / 2.;
        let mut x = 0.;
        let mut xy = 0.;
        let mut yy = 0.;
        for sample in samples {
            let dy = sample.y as f64 - cy;
            let u = sample.edge?;
            x += u;
            xy += dy * u;
            yy += dy * dy;
        }
        let slope = xy / yy;
        x = x / count + (y as f64 - cy) * slope;
        let noisy = samples.iter().any(|r| {
            let fit = x + (r.y as f64 - y as f64) * slope;
            (r.edge.unwrap_or_default() - fit).abs() > 0.42
        });
        (!noisy && slope.abs() <= 0.85).then_some(Self { y, x, slope })
    }
}

impl Gap {
    fn locate(rows: &[Sample], em: usize, widths: &mut [f64]) -> Option<Self> {
        if widths.len() < 8 {
            return None;
        }
        let pen = median(widths);
        if !(1.1..=3.).contains(&pen)
            || widths.iter().filter(|&&x| (x - pen).abs() > 0.6).count() * 6 > widths.len()
        {
            return None;
        }
        let mut bands = rows
            .split(|row| row.edge.is_none())
            .filter(|r| r.len() >= 7);
        let before = bands.next()?;
        let after = bands.next()?;
        if bands.next().is_some() || before[0].y != rows[0].y || after.last()?.y != rows.last()?.y {
            return None;
        }
        let top = Tangent::fit(&before[before.len().saturating_sub(10)..], before.last()?.y)?;
        let bottom = Tangent::fit(&after[..after.len().min(10)], after[0].y)?;
        let span = bottom.y - top.y;
        let chord = (bottom.x - top.x) / span as f64;
        if span < em / 2
            || span > 4 * em
            || bottom.slope - top.slope > 1.1
            || top.slope > chord + 0.08
            || bottom.slope < chord - 0.08
        {
            return None;
        }
        Some(Self { top, bottom, pen })
    }

    fn position(&self, y: usize) -> f64 {
        let span = (self.bottom.y - self.top.y) as f64;
        let dy = (y - self.top.y) as f64;
        let t = dy / span;
        let blend = t * t * (3. - 2. * t);
        self.top.x
            + (self.bottom.x - self.top.x) * blend
            + dy * (1. - t).powi(2) * self.top.slope
            + (dy - span) * t * t * self.bottom.slope
    }

    fn shade(&self, dx: f64, gray: u8) -> u8 {
        // The two ramps describe the inner and outer antialiased edges.
        let coverage = |x: f64| (x / 1.55 + 0.5).clamp(0., 1.);
        (255. * coverage(dx) + f64::from(gray) * coverage(-self.pen - dx))
            .round()
            .max(1.) as u8
    }
}

// Only the original detected row and the previously approved strokes may
// seed a repair. Every visible pixel away from them must agree with the
// reconstruction. In particular, no unregistered line may enter the halo.
impl Strip<'_> {
    fn restore(&self, ink: &mut [u8]) -> Option<()> {
        let f = self.f;
        let mut widths = Vec::new();
        let rows = (1..f.h - 4)
            .map(|y| self.sample(y, ink, &mut widths))
            .collect::<Option<Vec<_>>>()?;
        if rows[0].gray.abs_diff(rows.last()?.gray) < 80
            || rows.windows(2).any(|r| r[0].gray.abs_diff(r[1].gray) > 10)
        {
            return None;
        }
        let gap = Gap::locate(&rows, f.em, &mut widths)?;
        let radius = f.em.div_ceil(4).clamp(5, 11) as u8;
        let near = distance_field(ink, f.w, radius + 1)?;
        let mut exterior = 0;
        let mut interior = 0;
        let mut crosses = 0;
        let mut halo = 0;
        for sample in rows {
            let y = sample.y;
            let repair = gap.top.y < y && y < gap.bottom.y;
            let edge = if repair {
                gap.position(y)
            } else {
                sample.edge?
            };
            if edge < 9.
                || edge >= (f.w - 4) as f64
                || (edge - sample.first as f64).abs() > 0.6 * f.em as f64
            {
                return None;
            }
            for x in 3..f.w - 3 {
                let i = self.at(x, y);
                let dx = x as f64 - edge;
                let v = f.gray[i];
                let registered = ink[i] != 0;
                if registered && v < 140 {
                    exterior += usize::from(dx < -3.);
                    interior += usize::from(dx > 1.);
                    crosses += usize::from(dx.abs() < 4.);
                }
                ink[i] = 0;
                if !repair && dx.abs() < 3. {
                    if registered {
                        return None;
                    }
                    continue;
                }
                let fill = gap.shade(dx, sample.gray);
                let delta = fill.abs_diff(v);
                if near[i] > u16::from(radius).pow(2) {
                    if delta > 13 {
                        return None;
                    }
                    continue;
                }
                if near[i] > 4 && dx.abs() > 3. && v.saturating_add(20) < fill {
                    return None;
                }
                halo += usize::from(dx < -4. && v > fill.saturating_add(50) && !registered);
                if !registered && delta <= 3 {
                    continue;
                }
                if !(f.word.x..f.word.x + f.word.w).contains(&(i % f.w))
                    || !(f.word.y..f.word.y + f.word.h).contains(&y)
                {
                    if registered || delta > 9 {
                        return None;
                    }
                    continue;
                }
                ink[i] = fill;
            }
        }
        (exterior >= f.em && interior >= f.em && halo >= f.em && crosses >= f.em).then_some(())
    }
}

pub(super) fn ramp(f: &Field<'_>, data: &[u8]) -> Option<Vec<u8>> {
    let r = f.word;
    if f.w < 38
        || f.h < 64
        || f.em < 13
        || r.x < 6
        || r.y < 6
        || r.x + r.w + 6 > f.w
        || r.y + r.h + 6 > f.h
        || r.w < f.em
        || r.w > 4 * f.em
        || r.h < 3 * f.em
        || r.h > 14 * f.em
        || f.peers.iter().any(|&v| v != 0)
    {
        return None;
    }
    let mid = (f.h / 2) * f.w;
    let flip = match (f.owner[mid + 5], f.owner[mid + f.w - 6]) {
        (0, 1) => false,
        (1, 0) => true,
        _ => return None,
    };
    let mut ink = Vec::with_capacity(data.len());
    for (i, &value) in data.iter().enumerate() {
        let known = value != 0 || f.print[i] != 0;
        if known
            && (!(r.x..r.x + r.w).contains(&(i % f.w)) || !(r.y..r.y + r.h).contains(&(i / f.w)))
        {
            return None;
        }
        ink.push(u8::from(known));
    }
    Strip { f, flip }.restore(&mut ink)?;
    Some(ink)
}
