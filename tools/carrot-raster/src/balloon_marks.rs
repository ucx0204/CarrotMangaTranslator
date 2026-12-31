//! Classify decorative anger curves, flowers and emphasis rays without
//! allocating an object per ink pixel. Segment in original detector order.
use crate::{
    Component, Neighbors,
    components::{Run, scan},
    ownership::length,
    pattern::Frame,
    stroke::ink_pixels,
};

#[derive(Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}

fn points(runs: &[Run], w: usize) -> impl Iterator<Item = Point> + '_ {
    ink_pixels(runs).map(move |i| Point {
        x: (i % w) as f64,
        y: (i / w) as f64,
    })
}

fn mean(points: impl Iterator<Item = Point>) -> Point {
    let mut sum = Point::default();
    let mut n = 0;
    for p in points {
        sum.x += p.x;
        sum.y += p.y;
        n += 1;
    }
    Point {
        x: sum.x / f64::from(n),
        y: sum.y / f64::from(n),
    }
}
fn farthest(runs: &[Run], w: usize, p: Point) -> Point {
    let mut best = p;
    let mut max = -1.;
    for pt in points(runs, w) {
        let d = (pt.x - p.x).powi(2) + (pt.y - p.y).powi(2);
        if d > max {
            best = pt;
            max = d;
        }
    }
    best
}

struct Arc {
    center: Point,
    inward: Point,
    area: f64,
}
impl Arc {
    fn measure(runs: &[Run], area: f64, w: usize, h: usize) -> Option<Self> {
        let center = mean(points(runs, w));
        let a = farthest(runs, w, center);
        let b = farthest(runs, w, a);
        let c = farthest(runs, w, b);
        let len = length(c.x - b.x, c.y - b.y);
        if len < w.min(h) as f64 * 0.31 || len > w.max(h) as f64 * 0.79 {
            return None;
        }
        let dx = (b.y - c.y) / len;
        let dy = (c.x - b.x) / len;
        let offset = |p: Point| dx * (p.x - b.x) + dy * (p.y - b.y);
        let bend = offset(center);
        if bend.abs() < len * 0.05 {
            return None;
        }
        let side = points(runs, w).filter(|&pt| offset(pt) * bend > 0.).count();
        if (side as f64) < area * 0.68 {
            return None;
        }
        let inward = Point {
            x: dx * bend.signum(),
            y: dy * bend.signum(),
        };
        Some(Self {
            center,
            inward,
            area,
        })
    }

    fn faces(&self, mid: Point, size: f64) -> bool {
        let x = mid.x - self.center.x;
        let y = mid.y - self.center.y;
        let d = length(x, y);
        d > size * 0.11 && d < size * 0.4 && x * self.inward.x + y * self.inward.y > d * 0.68
    }
}

fn curved(ink: &mut [u8], w: usize, h: usize) -> Option<bool> {
    let area = ink.len() as f64;
    let mut arcs = Vec::new();
    let mut other = 0usize;
    scan(
        ink,
        w,
        Neighbors::Eight,
        (area * 0.009).ceil().max(5.) as usize,
        |p, runs| {
            if let Some(arc) = Arc::measure(runs, p.area as f64, w, h) {
                arcs.push(arc);
            } else {
                other = other.max(p.area);
            }
            Some(())
        },
    )?;
    if !(3..=4).contains(&arcs.len()) {
        return Some(false);
    }
    let mid = mean(arcs.iter().map(|a| a.center));
    let min = arcs.iter().map(|a| a.area).fold(area, f64::min);
    let max = arcs.iter().map(|a| a.area).fold(0., f64::max);
    Some(
        min > area * 0.018
            && min > max * 0.4
            && (other as f64) < min * 0.64
            && (mid.x / w as f64 - 0.5).abs() < 0.21
            && (mid.y / h as f64 - 0.5).abs() < 0.21
            && arcs.iter().all(|p| p.faces(mid, w.min(h) as f64)),
    )
}

struct Ray {
    x: f64,
    y: f64,
    slope: f64,
    len: f64,
    thickness: f64,
    area: f64,
}

impl Ray {
    fn measure(p: Component, runs: &[Run], w: usize, h: usize, leading: bool) -> Option<Self> {
        let tall = h > w;
        let short = w.min(h) as f64;
        let len = if tall { p.width() } else { p.height() } as f64;
        let area = p.area as f64;
        let thickness = area / len;
        let minimum = if leading { 0.18 } else { 0.26 };
        if len < 0.3 * short
            || len > 0.88 * short
            || thickness < minimum * len
            || thickness > len * 0.78
        {
            return None;
        }
        let (mut x, mut y, mut xx, mut xy) = (0., 0., 0., 0.);
        for pt in points(runs, w) {
            let (u, v) = if tall { (pt.x, pt.y) } else { (pt.y, pt.x) };
            x += u;
            y += v;
            xx += u * u;
            xy += u * v;
        }
        let variance = xx - x * x / area;
        if variance < 0.047 * area * len * len {
            return None;
        }
        let slope = (xy - x * y / area) / variance;
        Some(Self {
            x: x / area,
            y: y / area,
            slope,
            len,
            thickness,
            area,
        })
    }
}

fn fan(rays: &[Ray; 3], short: f64, long: f64, leading: bool) -> bool {
    let [a, b, c] = rays;
    let start = b.slope - a.slope;
    let end = c.slope - b.slope;
    let up = b.y - a.y;
    let down = c.y - b.y;
    let spread = (a.x - b.x).abs().max((c.x - b.x).abs());
    b.slope.abs() < (if leading { 0.46 } else { 0.26 })
        && start * end > 0.08
        && start.abs().min(end.abs()) >= 0.26
        && (a.slope - c.slope).abs() < 1.75
        && (a.slope + c.slope - 2. * b.slope).abs() < 0.5
        && up.min(down) > 0.16 * long
        && (up - down).abs() < 0.11 * long
        && spread < 0.17 * short
}

fn radiating(ink: &mut [u8], w: usize, h: usize, leading: bool) -> Option<bool> {
    let short = w.min(h) as f64;
    let long = w.max(h) as f64;
    let mut rays = Vec::new();
    let mut other = 0;
    let threshold = (0.005 * w as f64 * h as f64).ceil().max(4.) as usize;
    scan(ink, w, Neighbors::Eight, threshold, |p, runs| {
        if let Some(ray) = Ray::measure(p, runs, w, h, leading) {
            rays.push(ray);
        } else {
            other += p.area;
        }
        Some(())
    })?;
    let Ok(mut rays): Result<[Ray; 3], _> = rays.try_into() else {
        return Some(false);
    };
    rays.sort_by(|a, b| a.y.total_cmp(&b.y));
    let min = |read: fn(&Ray) -> f64| rays.iter().map(read).fold(f64::INFINITY, f64::min);
    let max = |read: fn(&Ray) -> f64| rays.iter().map(read).fold(0., f64::max);
    let center = if leading { 0.29 } else { 0.23 };
    Some(
        (other as f64) < 0.35 * min(|r| r.area)
            && min(|r| r.thickness) > 0.63 * max(|r| r.thickness)
            && min(|r| r.len) > 0.66 * max(|r| r.len)
            && rays.iter().all(|r| (r.x / short - 0.5).abs() < center)
            && fan(&rays, short, long, leading),
    )
}

fn petals(part: Component, runs: &[Run], w: usize) -> Option<bool> {
    let r = part.rect();
    let mut outer = r.raster(runs, w)?;
    let radius = (r.w.min(r.h) as f64 * 0.35).powi(2);
    for (i, v) in outer.iter_mut().enumerate() {
        let dx = (i % r.w) as f64 + 0.5 - r.w as f64 / 2.;
        let dy = (i / r.w) as f64 + 0.5 - r.h as f64 / 2.;
        if dx * dx + dy * dy <= radius {
            *v = 0;
        }
    }
    let min = (part.area as f64 * 0.018).ceil().max(4.) as usize;
    let mut count = 0;
    scan(&mut outer, r.w, Neighbors::Four, min, |_, _| {
        count += 1;
        Some(())
    })?;
    Some((5..=7).contains(&count))
}

fn flowers(ink: &[u8], w: usize, h: usize) -> Option<bool> {
    let short = w.min(h) as f64;
    if short < 32. {
        return Some(false);
    }
    let area = ink.len() as f64;
    let mut count = 0;
    let mut work = ink.to_vec();
    scan(
        &mut work,
        w,
        Neighbors::Eight,
        (area * 0.002).ceil().max(4.) as usize,
        |_, _| {
            count += 1;
            Some(())
        },
    )?;
    if count != 2 {
        return Some(false);
    }
    for (v, &bit) in work.iter_mut().zip(ink) {
        *v = 1 - bit;
    }
    let mut pair = Vec::new();
    scan(
        &mut work,
        w,
        Neighbors::Four,
        (0.045 * area).ceil() as usize,
        |p, runs| {
            if !p.interior(w, h) {
                return Some(());
            }
            let size = p.width().min(p.height()) as f64;
            if size < short * 0.24
                || size < p.width().max(p.height()) as f64 * 0.72
                || p.area as f64 >= area * 0.24
            {
                return Some(());
            }
            if petals(p, runs, w)? {
                pair.push(p);
            }
            Some(())
        },
    )?;
    let &[a, b] = pair.as_slice() else {
        return Some(false);
    };
    let dx = (a.left + a.right).abs_diff(b.left + b.right) as f64 / 2.;
    let dy = (a.top + a.bottom).abs_diff(b.top + b.bottom) as f64 / 2.;
    Some(
        dx > w as f64 * 0.24
            && dy > h as f64 * 0.24
            && a.area.min(b.area) as f64 > 0.45 * a.area.max(b.area) as f64,
    )
}

fn expressive(frame: Frame<'_>) -> Option<bool> {
    let (w, h) = (frame.w, frame.h);
    let mut ink: Vec<_> = frame
        .lines()
        .flatten()
        .map(|p| u8::from(p[0].max(p[1]).max(p[2]) < 125))
        .collect();
    let ratio = w.min(h) as f64 / w.max(h) as f64;
    if ratio <= 0.82 && radiating(&mut ink.clone(), w, h, false)? {
        return Some(true);
    }
    Some(ratio > 0.68 && (flowers(&ink, w, h)? || curved(&mut ink, w, h)?))
}

/// A leading fan of short strokes above a reading. Return the next row only
/// when a genuine white gap separates those rays from the first glyph.
fn leading(frame: Frame<'_>, full: usize) -> Option<usize> {
    let w = frame.w;
    let h = (full as f64 * 0.77).round() as usize;
    if w != full.div_ceil(2) || frame.h != (full as f64 * 1.25).round() as usize {
        return None;
    }
    let mut ink = vec![0; w * h];
    let mut last = None;
    for (y, row) in frame.lines().enumerate() {
        let mut count = 0;
        for (x, &[b, g, r, _]) in row.iter().enumerate() {
            if b.max(g).max(r) >= 144 {
                continue;
            }
            count += 1;
            if y >= h {
                continue;
            }
            if x == 0 || x + 1 == w {
                return Some(0);
            }
            ink[y * w + x] = 1;
            last = Some(y);
        }
        if y >= h && count >= 2 {
            let Some(tail) = last else { return Some(0) };
            if (y - tail) as f64 >= full as f64 * 0.29 && radiating(&mut ink, w, h, true)? {
                return Some(y);
            }
            break;
        }
    }
    Some(0)
}

pub fn classify(stride: usize, page: &[u8], params: &[u32]) -> Option<usize> {
    let &[w, h, full] = params else { return None };
    if w > 1024 || h > 1024 || full > 1024 {
        return None;
    }
    let frame = Frame::view(page, stride, w as usize, (w * h) as usize)?;
    if full == 0 {
        return Some(usize::from(expressive(frame)?));
    }
    leading(frame, full as usize)
}
