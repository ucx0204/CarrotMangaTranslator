//! Long rays must end on a stable bank. Short rays are allowed between
//! adjacent outlines, but must be supported in a local 3-by-3 majority.
use crate::{components::plane, publisher::Edge};
use std::f64::consts::PI;

struct Direction {
    x: [isize; 33],
    y: [isize; 33],
}

impl Direction {
    fn new(index: usize) -> Self {
        let (dy, dx) = (index as f64 * PI / 8.).sin_cos();
        let offsets =
            |scale: f64| std::array::from_fn(|j| ((j as f64 - 9.) * scale).round() as isize);
        Self {
            x: offsets(dx),
            y: offsets(dy),
        }
    }

    fn trace<const N: usize>(
        &self,
        p: usize,
        w: usize,
        h: usize,
        offset: usize,
    ) -> Option<[usize; N]> {
        let (x, y) = (p % w, p / w);
        for j in [offset, offset + N - 1] {
            if x.wrapping_add_signed(self.x[j]) >= w || y.wrapping_add_signed(self.y[j]) >= h {
                return None;
            }
        }
        // Offsets are monotone on each axis, so checking the endpoints
        // proves all intermediate samples stay inside this image.
        Some(std::array::from_fn(|i| {
            p.wrapping_add_signed(self.y[offset + i] * w as isize + self.x[offset + i])
        }))
    }
}

fn range(samples: &[f64]) -> (f64, f64) {
    samples
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), &v| {
            (low.min(v), high.max(v))
        })
}

fn gradual(raw: &[usize], edge: &Edge<'_>, levels: &[f64], bank: f64, fall: f64) -> bool {
    let (mut start, mut end) = (false, false);
    for &i in &raw[2..21] {
        let v = f64::from(edge.gray[i]);
        start |= v > bank + 0.15 * fall && v < bank + 0.5 * fall;
        end |= v >= bank + 0.5 * fall && v < bank + 0.86 * fall;
    }
    if !start || !end {
        return false;
    }
    let (mut steady, mut reversed) = (0, 0.);
    for i in 3..19 {
        let slope = levels[i] - levels[i + 1];
        if slope >= 0.63 * fall {
            return false;
        }
        steady += usize::from(slope > 1.3);
        reversed += 0.0_f64.max(-slope);
    }
    steady >= 3 && reversed < 6.0_f64.max(0.25 * fall)
}

fn trace_long(at: [usize; 30], edge: &Edge<'_>, added: &mut [u8]) {
    if edge.outer[at[15]] < 3.5 {
        return;
    }
    let values = at.map(|i| f64::from(edge.tone[i]));
    let terminal = &values[20..29];
    let bank = terminal.iter().sum::<f64>() / 9.;
    let start = range(&values[..7]).1;
    let fall = start - bank;
    let (low, high) = range(terminal);
    if start <= 236.
        || fall <= 13.
        || high - low >= 6.0_f64.max(0.28 * fall)
        || !gradual(&at, edge, &values, bank, fall)
    {
        return;
    }
    for j in 7..26 {
        let level = values[j];
        let i = at[j];
        if level <= bank - 5.0_f64.max(0.13 * fall) {
            break;
        }
        let gray = f64::from(edge.gray[i]);
        if edge.outer[i] < 14.
            && level >= bank + 1.7_f64.max(0.045 * fall)
            && gray >= bank + 3.0_f64.max(0.06 * fall)
            && (gray - level).abs() < 18.0_f64.max(0.31 * fall)
        {
            added[i] = 1;
        }
    }
}

fn descends(edge: &Edge<'_>, at: &[usize; 21], start: usize, bank: f64, fall: f64) -> bool {
    let (mut reversed, mut midtones) = (0., 0);
    for j in 3..=start {
        let gray = f64::from(edge.gray[at[j]]);
        if j < start && gray > bank + 0.2 * fall && gray < bank + 0.8 * fall {
            midtones += 1;
        }
        if j > 3 {
            let rise = f64::from(edge.tone[at[j + 1]]) - f64::from(edge.tone[at[j]]);
            if rise <= -0.5 * fall {
                return false;
            }
            reversed += rise.max(0.);
        }
    }
    reversed < 4.7 && midtones >= 2
}

fn stable(edge: &Edge<'_>, at: &[usize; 21], start: usize) -> bool {
    let mut levels: [f64; 5] = std::array::from_fn(|j| f64::from(edge.tone[at[start + j]]));
    levels.sort_unstable_by(f64::total_cmp);
    let bank = levels[2];
    let peak = at[..6]
        .iter()
        .map(|&i| f64::from(edge.tone[i]))
        .fold(0., f64::max);
    let fall = peak - bank;
    let center = at[9];
    let v = f64::from(edge.tone[center]);
    let raw = f64::from(edge.gray[center]);
    let strip: [f64; 5] = std::array::from_fn(|j| f64::from(edge.gray[at[start + j]]));
    let (low, high) = range(&strip);
    bank > 122.
        && bank < 209.
        && fall > 32.
        && levels[4] - levels[0] < 4.6
        && high - low < 13.
        && v - bank > 6.0_f64.max(0.16 * fall)
        && raw > bank + 4.
        && (raw - v).abs() < 12.
        && descends(edge, at, start, bank, fall)
}

fn trace_short(at: [usize; 21], edge: &Edge<'_>) -> bool {
    let anchors = at[..6]
        .iter()
        .filter(|&&i| edge.mask[i] != 0 && edge.tone[i] > 241. && edge.gray[i] > 242);
    anchors.take(2).count() == 2 && [12, 14, 16].into_iter().any(|s| stable(edge, &at, s))
}

pub(crate) fn measure(edge: &Edge<'_>, printed: &[f32], detected: &[f32]) -> Option<Vec<u8>> {
    let w = edge.width;
    let h = edge.gray.len() / w;
    let mut added = plane(edge.gray.len())?;
    let mut support = plane(edge.gray.len())?;
    let directions: [_; 16] = std::array::from_fn(Direction::new);
    for (i, &v) in edge.gray.iter().enumerate() {
        if edge.mask[i] != 0 && f64::from(edge.inner[i]) < 1.6 {
            for dir in &directions {
                if let Some(ray) = dir.trace(i, w, h, 3) {
                    trace_long(ray, edge, &mut added);
                }
            }
        }
        let (x, y) = (i % w, i / w);
        if edge.outer[i] > 0.
            && edge.outer[i] < 9.
            && printed[i] < 17.
            && detected[i] < 18.
            && v > 128
            && edge.tone[i] < 250.
            && x > 11
            && y > 11
            && x + 12 < w
            && y + 12 < h
            && directions.iter().any(|dir| {
                dir.trace(i, w, h, 0)
                    .is_some_and(|at| trace_short(at, edge))
            })
        {
            support[i] = 1;
        }
    }
    for (i, &bit) in support.iter().enumerate() {
        if bit == 0 {
            continue;
        }
        let mut total = 0;
        for p in [i - w, i, i + w] {
            total += support[p - 1] + support[p] + support[p + 1];
        }
        if total >= 5 {
            added[i] = 1;
        }
    }
    Some(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sampled_rays_never_fold_at_scanline_edges() {
        for angle in 0..16 {
            let dir = Direction::new(angle);
            let indices = dir.trace::<30>(44 * 91 + 43, 91, 92, 3).unwrap();
            assert_eq!(indices[6], 44 * 91 + 43);
            let reverse = dir.trace::<21>(44 * 91 + 43, 91, 92, 0).unwrap();
            assert_eq!(reverse[3..], indices[..18]);
            assert!(dir.trace::<30>(0, 15, 15, 3).is_none());
        }
    }
}
