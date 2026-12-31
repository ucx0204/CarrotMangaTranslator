//! White printed rims. Measure sectors against *only* the nearest stroke.
//! An isolated sound effect requires agreement on all eight sides.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
    font_ink::median,
    mask_distances,
};
use std::f64::consts::{PI, TAU};

struct Stroke {
    bounds: Component,
    runs: Vec<Run>,
}

struct Grid<'a> {
    width: usize,
    tone: &'a [f32],
    distance: &'a [f32],
}

struct Sector {
    interior: f64,
    exterior: f64,
    radius: f64,
}

#[derive(Clone, Copy)]
struct Center {
    x: f64,
    y: f64,
}

struct Witness {
    center: Center,
    radii: Vec<f64>,
}

#[derive(Default)]
struct Rings {
    counts: [u16; 15],
    light: [u16; 15],
}

impl Rings {
    fn measure(&self) -> Option<Sector> {
        let mut probes = [f64::NAN; 15];
        for (i, p) in probes.iter_mut().enumerate() {
            if self.counts[i] >= 2 {
                *p = f64::from(self.light[i]) / f64::from(self.counts[i]);
            }
        }
        let mut inner = [0.; 3];
        let mut outer = [0.; 7];
        let finite = |src: &[f64], out: &mut [f64]| {
            let mut n = 0;
            for &v in src {
                if v.is_finite() {
                    out[n] = v;
                    n += 1;
                }
            }
            n
        };
        let a = finite(&probes[..3], &mut inner);
        let b = finite(&probes[8..], &mut outer);
        if a == 0 || b < 3 {
            return None;
        }
        let interior = median(&mut inner[..a]);
        let exterior = median(&mut outer[..b]);
        let mut radius = 0.0;
        if interior > 0.76 && interior - exterior > 0.18 {
            radius = 2.;
            let cutoff = 0.71_f64.max(0.42 * exterior + 0.58 * interior);
            for p in &mut probes {
                if !p.is_finite() {
                    *p = interior;
                }
            }
            for j in 1..12 {
                if (probes[j] + probes[j + 1]) / 2. < cutoff {
                    break;
                }
                radius = (j + 2) as f64;
            }
        }
        Some(Sector {
            interior,
            exterior,
            radius,
        })
    }
}

// The eight equal angle bins are bounded by the axes and diagonals.
// Near those boundaries preserve the original atan2 tie breaking, including
// the endpoint at pi. The remaining integer-grid samples need no trig.
fn octant(x: f64, y: f64) -> usize {
    if x.abs() < 1e-10 || y.abs() < 1e-10 || (x.abs() - y.abs()).abs() < 1e-10 {
        return ((((y.atan2(x) + PI) / TAU) * 8.) as usize).min(7);
    }
    let vertical = usize::from(x.abs() < y.abs());
    match (x > 0., y > 0.) {
        (false, false) => vertical,
        (true, false) => 3 - vertical,
        (true, true) => 4 + vertical,
        (false, true) => 7 - vertical,
    }
}

impl Stroke {
    fn scale(&self) -> usize {
        self.bounds.width().max(self.bounds.height())
    }

    // Compute the centroid on the local grid, including page-edge clipping.
    fn local(&self, g: &Grid<'_>, pad: usize) -> (Rect, Center, Vec<f32>) {
        let b = self.bounds;
        let x = b.left.saturating_sub(pad);
        let y = b.top.saturating_sub(pad);
        let w = (b.right + pad).min(g.width) - x;
        let h = (b.bottom + pad).min(g.tone.len() / g.width) - y;
        let mut mask = vec![0; w * h];
        let (mut sx, mut sy) = (0, 0);
        for &run in &self.runs {
            let span = run.range();
            let u = span.start % g.width - x;
            let v = span.start / g.width - y;
            let start = v * w + u;
            mask[start..start + span.len()].fill(1);
            sx += (2 * u + span.len() - 1) * span.len() / 2;
            sy += v * span.len();
        }
        let mut distance = vec![0.; mask.len()];
        mask_distances(&mask, w, &mut distance);
        let center = Center {
            x: sx as f64 / b.area as f64,
            y: sy as f64 / b.area as f64,
        };
        (Rect { x, y, w, h }, center, distance)
    }

    fn read(&self, g: &Grid<'_>) -> (Center, Vec<Sector>) {
        let (rect, c, local) = self.local(g, 18);
        let mut rings: [Rings; 8] = std::array::from_fn(|_| Rings::default());
        for (v, row) in local.chunks_exact(rect.w).enumerate() {
            let base = (v + rect.y) * g.width + rect.x;
            for (u, &d) in row.iter().enumerate() {
                let i = base + u;
                if !(1.5..16.5).contains(&d)
                    || (f64::from(d) - f64::from(g.distance[i])).abs() > 0.25
                {
                    continue;
                }
                let r = (f64::from(d) + 0.5) as usize;
                let ray = &mut rings[octant(u as f64 - c.x, v as f64 - c.y)];
                ray.counts[r - 2] += 1;
                ray.light[r - 2] += u16::from(g.tone[i] >= 242.);
            }
        }
        (
            Center {
                x: c.x + rect.x as f64,
                y: c.y + rect.y as f64,
            },
            rings.iter().filter_map(Rings::measure).collect(),
        )
    }

    fn add(&self, g: &Grid<'_>, radius: f64, output: &mut [u8]) {
        let (rect, _, local) = self.local(g, radius.ceil() as usize + 1);
        for (v, row) in local.chunks_exact(rect.w).enumerate() {
            let base = (v + rect.y) * g.width + rect.x;
            for (u, &d) in row.iter().enumerate() {
                if exposed(d, radius, g.tone[base + u]) {
                    output[base + u] = 1;
                }
            }
        }
    }
}

fn exposed(distance: f32, radius: f64, tone: f32) -> bool {
    let d = f64::from(distance);
    d <= radius && (d <= 2.5 || tone >= if d > radius - 2.4 { 238.0 } else { 207.0 })
}

fn span(values: impl Iterator<Item = f64>) -> f64 {
    let (min, max) = values.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
        (lo.min(v), hi.max(v))
    });
    max - min
}

#[derive(Default)]
struct Readings {
    stems: Vec<Witness>,
    paired: Vec<Witness>,
    singles: Vec<(usize, f64)>,
    exterior: usize,
    agrees: usize,
    dark: usize,
    dark_agrees: usize,
}

impl Readings {
    fn record(&mut self, stroke: &Stroke, index: usize, g: &Grid<'_>, sound: bool) {
        let (center, rays) = stroke.read(g);
        if sound
            && stroke.bounds.area >= 480
            && stroke.scale() >= 40
            && rays.len() == 8
            && rays
                .iter()
                .all(|q| q.interior >= 0.95 && q.exterior < 0.32 && q.radius >= 3.)
            && span(rays.iter().map(|s| s.radius)) <= 2.
        {
            let mut widths: Vec<_> = rays.iter().map(|s| s.radius).collect();
            self.singles.push((index, median(&mut widths) + 2.5));
        }
        if stroke.scale() > 63 {
            return;
        }
        let mut radii = vec![];
        let mut hard = vec![];
        let mut open = 0;
        for ray in rays {
            if ray.radius > 0. {
                radii.push(ray.radius);
            }
            if ray.exterior < 0.8 {
                self.exterior += 1;
                self.agrees += usize::from(ray.interior > 0.83);
                if ray.exterior < 0.6 {
                    self.dark += 1;
                    self.dark_agrees += usize::from(ray.interior > 0.83);
                }
            }
            if sound && ray.exterior < 0.32 {
                open += 1;
                if ray.interior >= 0.94 && ray.radius >= 3. {
                    hard.push(ray.radius);
                }
            }
        }
        if !radii.is_empty() {
            self.stems.push(Witness { center, radii });
        }
        if !hard.is_empty()
            && hard.len() as f64 >= 0.8 * open as f64
            && span(hard.iter().copied()) <= 3.
        {
            self.paired.push(Witness {
                center,
                radii: hard,
            });
        }
    }

    fn supported(&self) -> bool {
        if self.stems.len() < 3
            || self.exterior < 8
            || (self.agrees as f64) < 0.74 * self.exterior as f64
            || (self.dark >= 8 && (self.dark_agrees as f64) < 0.7 * self.dark as f64)
        {
            return false;
        }
        let mut radii: Vec<_> = self
            .stems
            .iter()
            .flat_map(|s| s.radii.iter().copied())
            .collect();
        if radii.len() < 10 {
            return false;
        }
        radii.sort_unstable_by(f64::total_cmp);
        let last = (radii.len() - 1) as f64;
        radii[(last * 0.8) as usize] - radii[(last * 0.2) as usize] <= 4.5
    }

    fn matching(&mut self) -> bool {
        self.paired.len() >= 3
            && self.paired.iter().any(|p| p.radii.len() >= 5)
            && self.paired.iter().map(|s| s.radii.len()).sum::<usize>() >= 10
            && span(self.paired.iter_mut().map(|p| median(&mut p.radii))) <= 2.
    }
}

impl Witness {
    fn accumulate(&mut self, g: &Grid<'_>, instance: &[u8], weights: &mut [[f32; 2]]) {
        let Center { x, y } = self.center;
        let radius = median(&mut self.radii) + 2.5;
        let strength = self.radii.len().min(4) as f64;
        let w = g.width;
        let h = instance.len() / w;
        for v in (y - 90.).floor() as usize..h.min((y + 91.).ceil() as usize) {
            let dy = (v as f64 - y).powi(2);
            for u in (x - 90.).floor() as usize..w.min((x + 91.).ceil() as usize) {
                let i = v * w + u;
                if g.distance[i] > 16. || instance[i] != 0 {
                    continue;
                }
                let weight = strength * (-((u as f64 - x).powi(2) + dy) / 2888.).exp();
                // The source accumulates into two float32 arrays after
                // each witness, retaining double precision up to the store.
                let pair = &mut weights[i];
                pair[0] = (f64::from(pair[0]) + weight) as f32;
                pair[1] = (f64::from(pair[1]) + weight * radius) as f32;
            }
        }
    }
}

/// Returns Some(false) when the crop is valid but there is no corroborated
/// rim. None requests a portable pass. The destination is only set on success.
pub fn printed_keyline(
    instance: &[u8],
    tone: &[f32],
    width: usize,
    sound: bool,
    out: &mut [u8],
) -> Option<bool> {
    let n = instance.len();
    if n == 0
        || n > 4_000_000
        || width == 0
        || !n.is_multiple_of(width)
        || n != tone.len()
        || n != out.len()
    {
        return None;
    }
    let ink: Vec<u8> = instance
        .iter()
        .zip(tone)
        .map(|(&on, &t)| u8::from(on != 0 && t < 180.))
        .collect();
    let mut strokes = Vec::new();
    let mut work = ink.clone();
    scan(&mut work, width, Neighbors::Eight, 20, |b, runs| {
        let w = b.width();
        let h = b.height();
        let max = if sound { 144 } else { 63 };
        if strokes.len() <= 250
            && w.min(h) >= 3
            && (6..=max).contains(&w.max(h))
            && (b.area as f64) < 0.86 * w as f64 * h as f64
        {
            strokes.push(Stroke {
                bounds: b,
                runs: runs.to_vec(),
            });
        }
        Some(())
    })?;
    drop(work);
    if strokes.len() < if sound { 1 } else { 3 } || strokes.len() > 250 {
        return Some(false);
    }
    let mut distance = vec![0.; n];
    if !mask_distances(&ink, width, &mut distance) {
        return None;
    }
    drop(ink);
    let grid = Grid {
        width,
        tone,
        distance: &distance,
    };
    let mut readings = Readings::default();
    for (i, stroke) in strokes.iter().enumerate() {
        readings.record(stroke, i, &grid, sound);
    }
    let confirmed: &mut [Witness] = if readings.supported() {
        &mut readings.stems
    } else if readings.matching() {
        &mut readings.paired
    } else if !readings.singles.is_empty() {
        &mut []
    } else {
        return Some(false);
    };
    out.copy_from_slice(instance);
    if !confirmed.is_empty() {
        let mut weights = vec![[0f32; 2]; n];
        for witness in confirmed {
            witness.accumulate(&grid, instance, &mut weights);
        }
        for (i, [mass, reach]) in weights.into_iter().enumerate() {
            if out[i] == 0
                && f64::from(mass) > 0.2
                && exposed(distance[i], f64::from(reach) / f64::from(mass), tone[i])
            {
                out[i] = 1;
            }
        }
    }
    for (index, radius) in readings.singles {
        strokes[index].add(&grid, radius, out);
    }
    Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bins_agree_with_angles_on_axes_and_near_diagonal_ties() {
        for x in -34..=34 {
            for y in -34..=34 {
                for offset in [0., 1e-13, -1e-13, 1e-8, -1e-8, 0.33] {
                    let x = f64::from(x) + offset;
                    let y = f64::from(y);
                    let expected = ((((y.atan2(x) + PI) / TAU) * 8.) as usize).min(7);
                    assert_eq!(octant(x, y), expected);
                }
            }
        }
    }
    #[test]
    fn single_sound_needs_all_sides() {
        let n = 100 * 100;
        let mut ink = vec![0; n];
        for y in 25..75 {
            for x in 25..75 {
                if !(32..68).contains(&x) || !(32..68).contains(&y) {
                    ink[y * 100 + x] = 1;
                }
            }
        }
        let mut distance = vec![0.; n];
        mask_distances(&ink, 100, &mut distance);
        let tone: Vec<_> = distance
            .iter()
            .map(|&d| {
                if d == 0. {
                    20.
                } else if d <= 7. {
                    255.
                } else {
                    150.
                }
            })
            .collect();
        let mut out = vec![0; n];
        assert_eq!(
            printed_keyline(&ink, &tone, 100, false, &mut out),
            Some(false)
        );
        assert_eq!(
            printed_keyline(&ink, &tone, 100, true, &mut out),
            Some(true)
        );
        assert_eq!(out[50 * 100 + 20], 1);
        assert_eq!(out[50 * 100 + 14], 0);
        assert_eq!(out[50 * 100 + 50], 0);
        assert_eq!(printed_keyline(&ink, &tone[1..], 100, true, &mut out), None);
    }
    #[test]
    fn no_interference_between_strokes() {
        let mut mask = vec![0; 132 * 60];
        for x in [18, 58, 98] {
            for y in 20..40 {
                mask[y * 132 + x..y * 132 + x + 4].fill(1);
            }
            mask[20 * 132 + x..20 * 132 + x + 12].fill(1);
        }
        let mut d = vec![0.; mask.len()];
        mask_distances(&mask, 132, &mut d);
        let tone: Vec<_> = d
            .iter()
            .map(|&v| {
                if v == 0. {
                    0.
                } else if v < 6. {
                    250.
                } else {
                    125.
                }
            })
            .collect();
        let mut out = vec![0; mask.len()];
        assert_eq!(
            printed_keyline(&mask, &tone, 132, false, &mut out),
            Some(true)
        );
        assert_eq!(out[30 * 132 + 16], 1);
        assert_eq!(out[30 * 132 + 38], 0);
    }
}
