//! Divide overlapping lobes of a single detected text block in reading order.
use crate::{
    Neighbors,
    components::{MAX_PIXELS, Run, scan},
    ownership::length,
};

#[derive(Clone, Copy)]
struct Geometry {
    area: usize,
    min: [i64; 2],
    max: [i64; 2],
    center: [f64; 2],
}

impl Geometry {
    fn measure(mask: &[u8], width: usize, origin: [i64; 2]) -> Option<Self> {
        let mut area = 0usize;
        let mut min = [i64::MAX; 2];
        let mut max = [i64::MIN; 2];
        let mut sum = [0i64; 2];
        for (y, row) in mask.chunks_exact(width).enumerate() {
            let mut count = 0usize;
            for (x, &v) in row.iter().enumerate() {
                if v == 0 {
                    continue;
                }
                count += 1;
                let px = origin[0] + x as i64;
                sum[0] += px;
                min[0] = min[0].min(px);
                max[0] = max[0].max(px + 1);
            }
            if count == 0 {
                continue;
            }
            let py = origin[1] + y as i64;
            area += count;
            sum[1] += py * count as i64;
            min[1] = min[1].min(py);
            max[1] = max[1].max(py + 1);
        }
        if area == 0 {
            return None;
        }
        let center = sum.map(|v| (v as f64 + area as f64 * 0.5) / area as f64);
        Some(Self {
            area,
            min,
            max,
            center,
        })
    }
    fn axis(self, b: Self) -> usize {
        let separation = |i: usize| {
            let extent = self.max[i] - self.min[i] + (b.max[i] - b.min[i]);
            (self.center[i] - b.center[i]).abs() / (extent as f64 / 2.).max(1.)
        };
        usize::from(separation(0) < separation(1))
    }
    fn after(self, b: Self, axis: usize) -> bool {
        self.center[axis] > b.center[axis]
            || (self.center[axis] == b.center[axis] && self.center[1 - axis] > b.center[1 - axis])
    }
}

struct Lobe<'a> {
    width: usize,
    height: usize,
    origin: [i64; 2],
    mask: &'a mut [u8],
}
impl<'a> Lobe<'a> {
    fn read(width: usize, x: f64, y: f64, mask: &'a mut [u8]) -> Option<Self> {
        let valid = |v: f64| v.abs() <= 1_000_000. && v.fract() == 0.;
        if !valid(x)
            || !valid(y)
            || width == 0
            || width > 65535
            || mask.is_empty()
            || mask.len() > 4_000_000
            || !mask.len().is_multiple_of(width)
            || mask.len() / width > 65535
        {
            return None;
        }
        Some(Self {
            width,
            height: mask.len() / width,
            origin: [x as i64, y as i64],
            mask,
        })
    }

    // Bound the search to the common page rectangle plus the gutter. Each
    // stencil row is contiguous so a single slice checks all horizontal offsets.
    fn touches(&self, b: &Self, gap: f64) -> bool {
        let radius = gap.ceil() as i64 + 1;
        let mut spans = [0i64; 8];
        for dy in 0..=radius {
            let vertical = (dy - 1).max(0) as f64;
            let Some(dx) = (0..=radius)
                .rev()
                .find(|dx| length((dx - 1).max(0) as f64, vertical) < gap)
            else {
                spans[dy as usize] = -1;
                continue;
            };
            spans[dy as usize] = dx;
        }
        let dx = self.origin[0] - b.origin[0];
        let dy = self.origin[1] - b.origin[1];
        let left = (-radius - dx).max(0);
        let right = (b.width as i64 + radius - dx).min(self.width as i64);
        let top = (-radius - dy).max(0);
        let bottom = (b.height as i64 + radius - dy).min(self.height as i64);
        for y in top..bottom {
            let cy = y + dy;
            let first = (cy - radius).max(0);
            let last = (cy + radius + 1).min(b.height as i64);
            for x in left..right {
                if self.mask[y as usize * self.width + x as usize] == 0 {
                    continue;
                }
                let cx = x + dx;
                for row in first..last {
                    let span = spans[row.abs_diff(cy) as usize];
                    let a = (cx - span).max(0);
                    let z = (cx + span + 1).min(b.width as i64);
                    if a >= z {
                        continue;
                    }
                    let start = row as usize * b.width;
                    if b.mask[start + a as usize..start + z as usize]
                        .iter()
                        .any(|&v| v != 0)
                    {
                        return true;
                    }
                }
            }
        }
        false
    }

    fn trim(&mut self, axis: usize, limit: f64, lower: bool) -> bool {
        let n = if axis == 0 { self.width } else { self.height };
        let edge = if lower { limit.floor() } else { limit.ceil() };
        let at = (edge as i64 - self.origin[axis]).clamp(0, n as i64) as usize;
        let section = if lower { at..n } else { 0..at };
        let mut changed = false;
        let mut clear = |slice: &mut [u8]| {
            changed |= slice.iter().any(|&v| v != 0);
            slice.fill(0);
        };
        if axis == 0 {
            for row in self.mask.chunks_exact_mut(self.width) {
                clear(&mut row[section.clone()]);
            }
        } else {
            clear(&mut self.mask[section.start * self.width..section.end * self.width]);
        }
        changed
    }
}

/// Bits 0 and 1 report whether the left and right copies changed respectively.
pub fn separate(w: usize, params: &[f64], left: &mut [u8], right: &mut [u8]) -> Option<usize> {
    let &[width, ax, ay, bx, by, gap] = params else {
        return None;
    };
    if !(3.0..=6.0).contains(&gap) || width.fract() != 0. {
        return None;
    }
    let mut a = Lobe::read(w, ax, ay, left)?;
    let mut b = Lobe::read(width as usize, bx, by, right)?;
    if !a.touches(&b, gap) {
        return Some(0);
    }
    let one = Geometry::measure(a.mask, a.width, a.origin)?;
    let two = Geometry::measure(b.mask, b.width, b.origin)?;
    let axis = one.axis(two);
    let swapped = one.after(two, axis);
    let (lo, hi) = if swapped { (two, one) } else { (one, two) };
    let half = gap / 2.;
    let min = lo.min[axis] as f64 + 1. + half;
    let max = hi.max[axis] as f64 - 1. - half;
    if min > max {
        if one.area < two.area {
            a.mask.fill(0);
            return Some(1);
        }
        b.mask.fill(0);
        return Some(2);
    }
    let cut = ((lo.max[axis] + hi.min[axis]) as f64 / 2.).clamp(min, max);
    let (before, after) = (cut - half, cut + half);
    let first = a.trim(axis, if swapped { after } else { before }, !swapped);
    let second = b.trim(axis, if swapped { before } else { after }, swapped);
    Some(usize::from(first) + 2 * usize::from(second))
}

pub fn largest(width: usize, src: &[u8], out: &mut [u8]) -> Option<usize> {
    if src.len() != out.len() || src.len() > MAX_PIXELS {
        return None;
    }
    let mut work = src.to_vec();
    let mut largest = Vec::<Run>::new();
    let mut area = 0;
    scan(&mut work, width, Neighbors::Four, 1, |part, runs| {
        if part.area > area {
            largest.clear();
            largest.extend_from_slice(runs);
            area = part.area;
        }
        Some(())
    })?;
    out.fill(0);
    for run in largest {
        out[run.range()].fill(1);
    }
    Some(area)
}

pub fn extents(width: usize, src: &[u8], out: &mut [u32]) -> Option<usize> {
    if width == 0 || !src.len().is_multiple_of(width) || src.len() > MAX_PIXELS || out.len() != 4 {
        return None;
    }
    let Some(region) = Geometry::measure(src, width, [0, 0]) else {
        return Some(0);
    };
    out.copy_from_slice(&[
        region.min[0] as u32,
        region.min[1] as u32,
        region.max[0] as u32 - 1,
        region.max[1] as u32 - 1,
    ]);
    Some(region.area)
}
