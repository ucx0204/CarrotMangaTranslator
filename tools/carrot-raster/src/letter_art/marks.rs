//! White rings and flecks from heavy black sound effects. Only an
//! accepted fleck needs its actual pixels in the lettering renderer.
use crate::{
    Component, Neighbors,
    components::{Run, plane, scan},
    ownership::length,
    rgba::Pair,
    stroke::ink_pixels,
};

const MAX_MARKS: usize = 24;
const RECORD: usize = 11;

// Math.round takes a negative half toward the higher integer. Rays can
// extend beyond an island even when that island is strictly interior.
pub(crate) fn nearest(v: f64) -> isize {
    let lower = v.floor();
    lower as isize + isize::from(v - lower >= 0.5)
}

struct Mark {
    bounds: Component,
    x: f64,
    y: f64,
    radius: f64,
    line: f64,
    offset: usize,
    count: usize,
}

impl Mark {
    fn measure(bounds: Component, runs: &[Run], w: usize) -> Option<Self> {
        let a = bounds.width() as f64;
        let b = bounds.height() as f64;
        let radius = (a + b) * 0.25;
        // The smallest transferable chip has a radius of 1.75. A narrow
        // opening cannot be a ring or a chip.
        if radius < 1.75 || a.min(b) < a.max(b) * 0.43 {
            return None;
        }
        let (mut sx, mut sy) = (0_u64, 0_u64);
        for run in runs {
            let row = run.range();
            let x = row.start % w;
            let n = row.len();
            sx += ((2 * x + n - 1) * n / 2) as u64;
            sy += ((row.start / w) * n) as u64;
        }
        Some(Self {
            bounds,
            x: sx as f64 / bounds.area as f64,
            y: sy as f64 / bounds.area as f64,
            radius,
            line: 2. * radius,
            offset: 0,
            count: 0,
        })
    }

    fn ring(&self, pair: &Pair<'_>, runs: &[Run], directions: &[[f64; 2]]) -> bool {
        let w = pair.art.width;
        let a = self.bounds.width() as f64;
        let b = self.bounds.height() as f64;
        let area = self.bounds.area as f64;
        if area < 20.
            || self.radius < 4.
            || a.min(b) < a.max(b) * 0.65
            || area > a * b * 0.62
            || area < a * b * 0.09
        {
            return false;
        }
        let shell = ink_pixels(runs)
            .filter(|&i| {
                let d = length(((i % w) as f64 - self.x) / a, ((i / w) as f64 - self.y) / b);
                d > 0.29 && d < 0.61
            })
            .count();
        if (shell as f64) < area * 0.73 {
            return false;
        }
        let mut outside = 0;
        for &[cos, sin] in directions {
            // The reference samples a linear index even if the ray
            // crosses the left or right edge of a row.
            let x = nearest(self.x + cos * a * 0.63);
            let y = nearest(self.y + sin * b * 0.63);
            let index = (y * w as isize + x) as usize;
            if pair.art.pixels.get(index).is_some_and(|p| p[1] < 94) {
                outside += 1;
            }
        }
        outside >= 12
    }

    fn fleck(&self, pair: &Pair<'_>, directions: &[[f64; 2]]) -> bool {
        let w = pair.art.width;
        let a = self.bounds.width() as f64;
        let b = self.bounds.height() as f64;
        if self.radius > w.min(pair.art.height) as f64 * 0.034
            || (self.bounds.area as f64) < a * b * 0.38
        {
            return false;
        }
        let (mut dark, mut removed) = (0, 0);
        for &[cos, sin] in directions {
            let x = nearest(self.x + 0.91 * a * cos) as usize;
            let y = nearest(self.y + 0.91 * b * sin) as usize;
            if x >= w || y >= pair.art.height {
                continue;
            }
            let i = y * w + x;
            let ink = pair.art.pixels[i][1];
            dark += usize::from(ink < 120);
            removed += usize::from(i16::from(pair.paper[i][1]) - i16::from(ink) > 66);
        }
        dark >= 12 && removed >= 11
    }

    fn record(&self) -> [f64; RECORD] {
        let w = self.bounds.width() as f64;
        let h = self.bounds.height() as f64;
        [
            self.x,
            self.y,
            self.radius,
            self.line,
            w / h,
            self.bounds.left as f64,
            self.bounds.top as f64,
            w,
            h,
            self.offset as f64,
            self.count as f64,
        ]
    }
}

/// The JS side provides the same 16 trigonometric samples used in its
/// fallback. This keeps half-pixel rounding stable across host libms.
pub fn motion_marks(
    w: usize,
    src: &[u8],
    clean: &[u8],
    rays: &[f64],
    records: &mut [f64],
    indices: &mut [u32],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    if rays.len() != 32
        || rays.iter().any(|v| !(-1.0..=1.0).contains(v))
        || records.len() != MAX_MARKS * RECORD
    {
        return None;
    }
    let directions = rays.as_chunks::<2>().0;
    let mut white = plane(pair.art.pixels.len())?;
    for (v, p) in white.iter_mut().zip(pair.art.pixels) {
        *v = u8::from(p[1] > 146);
    }
    let h = pair.art.height;
    let mut rings = Vec::new();
    let mut chips = Vec::new();
    let mut used = 0;
    scan(&mut white, w, Neighbors::Four, 8, |part, runs| {
        let radius = (part.width() + part.height()) as f64 * 0.25;
        if !part.interior(w, h) || radius > w.min(h) as f64 * 0.065 || rings.len() > MAX_MARKS {
            return Some(());
        }
        let Some(mut mark) = Mark::measure(part, runs, w) else {
            return Some(());
        };
        let i = mark.y.round() as usize * w + mark.x.round() as usize;
        let center = pair.art.pixels[i][1];
        if center <= 94 && pair.paper[i][1] >= center + 54 && mark.ring(&pair, runs, directions) {
            mark.line =
                (part.area as f64 / (std::f64::consts::PI * radius * 1.7)).clamp(1., radius * 0.46);
            rings.push(mark);
        } else if center >= 150
            && rings.is_empty()
            && chips.len() <= MAX_MARKS
            && mark.fleck(&pair, directions)
        {
            // A 25th chip invalidates the set. Keep only the count in that case.
            if chips.len() < MAX_MARKS {
                let next = used + part.area;
                let pixels = indices.get_mut(used..next)?;
                for (dst, index) in pixels.iter_mut().zip(ink_pixels(runs)) {
                    *dst = index as u32;
                }
                mark.offset = used;
                mark.count = part.area;
                used = next;
            }
            chips.push(mark);
        }
        Some(())
    })?;
    if rings.is_empty() && chips.len() >= 4 {
        rings = chips;
    }
    if !(3..=MAX_MARKS).contains(&rings.len()) {
        return Some(0);
    }
    // The reference stably sorts islands by left, then marks by radius.
    // A tied pair must be settled in the same order on the new lettering.
    rings.sort_by_key(|mark| {
        (
            std::cmp::Reverse(mark.bounds.width() + mark.bounds.height()),
            mark.bounds.left,
        )
    });
    for (dst, mark) in records.as_chunks_mut::<RECORD>().0.iter_mut().zip(&rings) {
        dst.copy_from_slice(&mark.record());
    }
    Some(rings.len())
}
