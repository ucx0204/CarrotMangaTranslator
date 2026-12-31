//! White printed rims. Measure sectors against *only* the nearest stroke.
//! An isolated sound effect requires agreement on all eight sides.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    font_ink::median,
    mask_distances,
    masks::DistanceWindow,
};
use std::f64::consts::{PI, TAU};

struct Stroke {
    bounds: Component,
    runs: Vec<Run>,
}

#[derive(Default)]
struct LocalField {
    mask: Vec<u8>,
    distance: Vec<f32>,
}

struct Grid<'a> {
    width: usize,
    tone: &'a [f32],
    distance: &'a DistanceWindow,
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

// Read rings through distance 16.5. The widest confirmed rim reaches
// only 15.5, so the same 18-pixel window covers both passes.
const MARGIN: usize = 18;

impl Stroke {
    fn scale(&self) -> usize {
        self.bounds.width().max(self.bounds.height())
    }

    // Compute the centroid on the local grid, including page-edge clipping.
    fn local<'a>(
        &self,
        g: &Grid<'_>,
        pad: usize,
        field: &'a mut LocalField,
    ) -> (Rect, Center, &'a [f32]) {
        let b = self.bounds;
        let x = b.left.saturating_sub(pad);
        let y = b.top.saturating_sub(pad);
        let w = (b.right + pad).min(g.width) - x;
        let h = (b.bottom + pad).min(g.tone.len() / g.width) - y;
        field.mask.clear();
        field.mask.resize(w * h, 0);
        let (mut sx, mut sy) = (0, 0);
        for &run in &self.runs {
            let span = run.range();
            let u = span.start % g.width - x;
            let v = span.start / g.width - y;
            let start = v * w + u;
            field.mask[start..start + span.len()].fill(1);
            sx += (2 * u + span.len() - 1) * span.len() / 2;
            sy += v * span.len();
        }
        field.distance.resize(w * h, 0.);
        mask_distances(&field.mask, w, &mut field.distance);
        let center = Center {
            x: sx as f64 / b.area as f64,
            y: sy as f64 / b.area as f64,
        };
        (Rect { x, y, w, h }, center, &field.distance)
    }

    fn read(&self, g: &Grid<'_>, field: &mut LocalField) -> (Center, Vec<Sector>) {
        let (rect, c, local) = self.local(g, MARGIN, field);
        let mut rings: [Rings; 8] = std::array::from_fn(|_| Rings::default());
        for (v, row) in local.chunks_exact(rect.w).enumerate() {
            let base = (v + rect.y) * g.width + rect.x;
            let nearest = g.distance.row(v + rect.y, rect.x, rect.w);
            for (u, &d) in row.iter().enumerate() {
                let i = base + u;
                if !(1.5..16.5).contains(&d) || (f64::from(d) - f64::from(nearest[u])).abs() > 0.25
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

    fn add(&self, g: &Grid<'_>, radius: f64, output: &mut [u8], field: &mut LocalField) {
        let (rect, _, local) = self.local(g, radius.ceil() as usize + 1, field);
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
    fn record(
        &mut self,
        stroke: &Stroke,
        index: usize,
        g: &Grid<'_>,
        sound: bool,
        field: &mut LocalField,
    ) {
        let (center, rays) = stroke.read(g, field);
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

    // Each unmeasured stroke can contribute at most eight agreeing
    // sectors. A perfect suffix must still be able to meet the ratios.
    fn enough(&self, remaining: usize) -> bool {
        let votes = remaining * 8;
        self.stems.len() + remaining >= 3
            && self.exterior + votes >= 8
            && (self.agrees + votes) as f64 >= 0.74 * (self.exterior + votes) as f64
            && (self.dark < 8
                || (self.dark_agrees + votes) as f64 >= 0.7 * (self.dark + votes) as f64)
    }

    fn supported(&self) -> bool {
        if !self.enough(0) {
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

struct Support {
    center: Center,
    radius: f64,
    strength: f64,
    rows: std::ops::Range<usize>,
    columns: std::ops::Range<usize>,
}

impl Witness {
    fn support(&mut self) -> Support {
        let Center { x, y } = self.center;
        Support {
            center: self.center,
            radius: median(&mut self.radii) + 2.5,
            strength: self.radii.len().min(4) as f64,
            rows: (y - 90.).floor() as usize..(y + 91.).ceil() as usize,
            columns: (x - 90.).floor() as usize..(x + 91.).ceil() as usize,
        }
    }
}

// Hold a single pixel's two Float32 accumulators instead of two full
// image planes. The witness order and rounding after each vote matter.
fn reaches(x: usize, d: f32, tone: f32, active: &[(&Support, f64)], [lo, hi]: [f64; 2]) -> bool {
    if !exposed(d, hi, tone) {
        return false;
    }
    // A witness within 60px alone has weight > 0.2. If even the
    // smallest radius exposes this pixel, no further votes are needed.
    let inner = exposed(d, lo, tone);
    let mut mass = 0f32;
    let mut reach = 0f32;
    for &(support, dy) in active {
        if !support.columns.contains(&x) {
            continue;
        }
        let squared = (x as f64 - support.center.x).powi(2) + dy;
        if inner && squared <= 3600. {
            return true;
        }
        let weight = support.strength * (-squared / 2888.).exp();
        mass = (f64::from(mass) + weight) as f32;
        reach = (f64::from(reach) + weight * support.radius) as f32;
    }
    f64::from(mass) > 0.2 && exposed(d, f64::from(reach) / f64::from(mass), tone)
}

fn complete_rims(g: &Grid<'_>, confirmed: &mut [Witness], out: &mut [u8]) {
    let votes: Vec<_> = confirmed.iter_mut().map(Witness::support).collect();
    let mut active = Vec::with_capacity(votes.len());
    let bounds = g.distance.bounds;
    for y in bounds.rows() {
        let mut left = g.width;
        let mut right = 0;
        let (mut low, mut high) = (f64::INFINITY, 0f64);
        active.clear();
        for vote in &votes {
            if vote.rows.contains(&y) {
                left = left.min(vote.columns.start);
                right = right.max(vote.columns.end);
                low = low.min(vote.radius);
                high = high.max(vote.radius);
                active.push((vote, (y as f64 - vote.center.y).powi(2)));
            }
        }
        left = left.max(bounds.x);
        right = right.min(bounds.x + bounds.w);
        if left >= right {
            continue;
        }
        // With positive weights the exact mean is between the extreme
        // radii. Each accumulator has <=250 rounded additions, each within
        // 2^-23 relative error. The quotient error is <0.001 px at a
        // maximum radius of 15.5. Keep a wider margin and do the original
        // ordered sum whenever the rounded vote could change the answer.
        let range = [low - 0.01, high + 0.01];
        let line = &mut out[y * g.width + left..y * g.width + right];
        let nearby = g.distance.row(y, left, right - left);
        for (j, pixel) in line.iter_mut().enumerate() {
            let x = left + j;
            let i = y * g.width + x;
            if *pixel == 0 && reaches(x, nearby[j], g.tone[i], &active, range) {
                *pixel = 1;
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
    let mut candidate = plane(n)?;
    let selected = keyline_candidate(instance, tone, width, sound, &mut candidate)?;
    if selected {
        out.copy_from_slice(&candidate);
    }
    Some(selected)
}

/// For a validated crop, the same private plane can hold the destructive
/// component pass, the exact dark ink and finally the accepted keyline.
/// The standalone API above preserves its caller's buffer on rejection.
pub(crate) fn keyline_candidate(
    instance: &[u8],
    tone: &[f32],
    width: usize,
    sound: bool,
    out: &mut [u8],
) -> Option<bool> {
    let write_ink = |work: &mut [u8]| {
        for ((bit, &on), &t) in work.iter_mut().zip(instance).zip(tone) {
            *bit = u8::from(on != 0 && t < 180.);
        }
    };
    write_ink(out);
    let mut strokes = Vec::new();
    scan(out, width, Neighbors::Eight, 20, |b, runs| {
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
    if strokes.len() < if sound { 1 } else { 3 } || strokes.len() > 250 {
        return Some(false);
    }
    write_ink(out);
    let distance = DistanceWindow::around(out, width, MARGIN)?;
    let grid = Grid {
        width,
        tone,
        distance: &distance,
    };
    let mut readings = Readings::default();
    let mut local = LocalField::default();
    for (i, stroke) in strokes.iter().enumerate() {
        readings.record(stroke, i, &grid, sound, &mut local);
        if !sound && !readings.enough(strokes.len() - 1 - i) {
            return Some(false);
        }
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
        complete_rims(&grid, confirmed, out);
    }
    for (index, radius) in readings.singles {
        strokes[index].add(&grid, radius, out, &mut local);
    }
    Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn radius_bounds_match_250_ordered_votes_at_both_exposure_thresholds() {
        for radius in [4.5, 7.25, 15.5] {
            let supports: Vec<_> = (0..250)
                .map(|i| Support {
                    center: Center {
                        x: (i * 31 % 166) as f64 + 0.6,
                        y: 0.,
                    },
                    strength: (1 + i % 4) as f64,
                    radius,
                    columns: 0..170,
                    rows: 0..1,
                })
                .collect();
            let active: Vec<_> = supports
                .iter()
                .enumerate()
                .map(|(i, support)| (support, ((i * 13 % 90) as f64).powi(2)))
                .collect();
            let (mut mass, mut total) = (0f32, 0f32);
            for &(vote, dy) in &active {
                let weight = vote.strength * (-((83. - vote.center.x).powi(2) + dy) / 2888.).exp();
                mass = (f64::from(mass) + weight) as f32;
                total = (f64::from(total) + weight * radius) as f32;
            }
            for tone in [206., 207., 237., 238.] {
                for cutoff in [2.5, radius - 2.4, radius] {
                    for diff in [-0.02, -0.00001, 0., 0.00001, 0.02] {
                        let d = (cutoff + diff) as f32;
                        assert_eq!(
                            reaches(83, d, tone, &active, [radius - 0.01, radius + 0.01]),
                            exposed(d, f64::from(total) / f64::from(mass), tone)
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_possible_suffix_is_retained_even_on_the_ratio_boundary() {
        let mut readings = Readings {
            exterior: 26,
            agrees: 13,
            dark: 7,
            dark_agrees: 0,
            ..Readings::default()
        };
        // Three perfect strokes bring the agreement to exactly 37/50.
        // Fewer than eight dark sectors don't veto this reading.
        assert!(readings.enough(3));
        readings.agrees -= 1;
        assert!(!readings.enough(3));
        readings.agrees += 1;
        readings.dark = 11;
        assert!(!readings.enough(3));
        readings.dark_agrees = 1;
        assert!(readings.enough(3));
    }

    #[test]
    fn rejecting_a_keyline_never_consumes_the_public_destination() {
        let mut out = [71; 1024];
        for sound in [false, true] {
            assert_eq!(
                printed_keyline(&[255; 1024], &[20.; 1024], 32, sound, &mut out),
                Some(false)
            );
            assert_eq!(out, [71; 1024]);
        }
    }

    #[test]
    fn row_votes_match_two_float_planes_at_page_and_sector_edges() {
        let (width, height) = (229, 143);
        let n = width * height;
        let tone: Vec<f32> = (0..n)
            .map(|i| [15., 206.99, 207., 237.9, 238., 255.][i % 6])
            .collect();
        let distance: Vec<f32> = (0..n)
            .map(|i| [1., 2.5, 2.51, 3.5, 4., 4.5, 5., 7.1, 10., 13., 16., 16.1][(i / 7) % 12])
            .collect();
        let distance = DistanceWindow {
            bounds: Rect {
                x: 0,
                y: 0,
                w: width,
                h: height,
            },
            data: distance,
        };
        let grid = Grid {
            width,
            tone: &tone,
            distance: &distance,
        };
        let mut witnesses = vec![];
        for (x, y, radii) in [
            (0., 4., vec![2.]),
            (65.2, 15.5, vec![5., 4.]),
            (128., 142., vec![10., 7., 9., 9., 8.]),
            (226.75, 114.3, vec![13.]),
        ] {
            witnesses.push(Witness {
                center: Center { x, y },
                radii,
            });
        }
        let mut got: Vec<u8> = (0..n).map(|i| if i % 37 == 0 { 255 } else { 0 }).collect();
        let mut expected = got.clone();
        let mut weights = vec![[0f32; 2]; n];
        for witness in &mut witnesses {
            let Center { x, y } = witness.center;
            let strength = witness.radii.len().min(4) as f64;
            let radius = median(&mut witness.radii) + 2.5;
            for v in (y - 90.).floor() as usize..height.min((y + 91.).ceil() as usize) {
                for u in (x - 90.).floor() as usize..width.min((x + 91.).ceil() as usize) {
                    let i = v * width + u;
                    if expected[i] != 0 || distance.data[i] > 16. {
                        continue;
                    }
                    let amount = strength
                        * (-((u as f64 - x).powi(2) + (v as f64 - y).powi(2)) / 2888.).exp();
                    weights[i][0] = (f64::from(weights[i][0]) + amount) as f32;
                    weights[i][1] = (f64::from(weights[i][1]) + amount * radius) as f32;
                }
            }
        }
        for (i, [mass, reach]) in weights.into_iter().enumerate() {
            if expected[i] == 0
                && f64::from(mass) > 0.2
                && exposed(
                    distance.data[i],
                    f64::from(reach) / f64::from(mass),
                    tone[i],
                )
            {
                expected[i] = 1;
            }
        }
        complete_rims(&grid, &mut witnesses, &mut got);
        assert_eq!(got, expected);
    }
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
