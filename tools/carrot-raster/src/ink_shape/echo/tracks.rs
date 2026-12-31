//! Fit echo syllables to the erased strokes in the measured writing frame.
//! Preserve point order for the nine center updates. Only the two extent
//! ranks per axis need selection, independent of the number of iterations.
use crate::sound_points::trim_range;

type Point = [f64; 2];
const CELLS: usize = 16;

#[derive(Clone, Copy)]
struct Frame {
    w: f64,
    h: f64,
    dx: f64,
    dy: f64,
}

#[derive(Clone, Copy, Default)]
struct Bounds {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Bounds {
    fn read(points: &[Point], trim: f64, scratch: &mut Vec<f64>) -> Self {
        let mut axis = |i: usize| {
            scratch.clear();
            scratch.extend(points.iter().map(|p| p[i]));
            trim_range(scratch, trim)
        };
        let (x, right) = axis(0);
        let (y, bottom) = axis(1);
        Self {
            x,
            y,
            w: right - x,
            h: bottom - y,
        }
    }

    fn cells(self) -> Point {
        [self.x + self.w, self.y + self.h]
    }
}

struct Group {
    points: Vec<Point>,
    count: usize,
}

struct Split {
    tracks: [Group; 2],
    vertical: bool,
}

impl Group {
    fn flanks(&self, bounds: Bounds, cut: f64, scratch: &mut Vec<f64>) -> Option<Split> {
        let (right, left): (Vec<_>, Vec<_>) =
            self.points.iter().copied().partition(|p| p[0] >= cut);
        if (right.len().min(left.len()) as f64) < self.points.len() as f64 * 0.146 {
            return None;
        }
        let a = Bounds::read(&right, 0.025, scratch);
        let b = Bounds::read(&left, 0.025, scratch);
        if a.h.min(b.h) < bounds.h * 0.36 || a.h < a.w * 0.86 || b.h < b.w * 0.86 {
            return None;
        }
        let overlap = (a.y + a.h).min(b.y + b.h) - a.y.max(b.y);
        let staggered = overlap < 0.54 * a.h.min(b.h);
        let vertical = !staggered || (a.h / a.w).min(b.h / b.w) > 1.75;
        let (u, v) = if vertical { (a.h, b.h) } else { (a.w, b.w) };
        let count = ((self.count as f64 * u / (u + v)).round() as usize).clamp(1, self.count - 1);
        let mut tracks = [
            Group {
                points: right,
                count,
            },
            Group {
                points: left,
                count: self.count - count,
            },
        ];
        if staggered && a.y > b.y {
            tracks.reverse();
        }
        Some(Split { tracks, vertical })
    }

    fn separate(&self, bounds: Bounds, scratch: &mut Vec<f64>) -> Option<Split> {
        if self.count < 3 || bounds.w < 1.16 * bounds.h {
            return None;
        }
        let mut buckets = [0u32; 48];
        for &[x, _] in &self.points {
            let i = (48. * (x - bounds.x) / bounds.w).floor();
            if (0. ..48.).contains(&i) {
                buckets[i as usize] += 1;
            }
        }
        let threshold = self.points.len() as f64 * 0.0016;
        let mut k = 4;
        while k < 44 {
            let start = k;
            while k < 44 && f64::from(buckets[k]) <= threshold {
                k += 1;
            }
            if k - start >= 9 {
                let cut = bounds.x + (start + k) as f64 * bounds.w / 96.;
                if let Some(pair) = self.flanks(bounds, cut, scratch) {
                    return Some(pair);
                }
            }
            k += 1;
        }
        None
    }

    fn arrange(&self, scratch: &mut Vec<f64>) -> Option<(Vec<Bounds>, f64, f64)> {
        let range = Bounds::read(&self.points, 0.017, scratch);
        let pitch = (range.cells()[0] - range.x) / self.count as f64;
        if pitch < 6. {
            return None;
        }
        let scheduled = |i: usize| range.x + (i as f64 + 0.5) * pitch;
        let mut centers = std::array::from_fn::<_, CELLS, _>(scheduled);
        let mut groups: Vec<Vec<Point>> = (0..self.count).map(|_| Vec::new()).collect();
        let minimum = (self.points.len() as f64 / (self.count * 22) as f64).max(3.);
        for turn in 0..9 {
            let mut counts = [0; CELLS];
            let mut sums = [0.; CELLS];
            for &point in &self.points {
                let mut slot = 0;
                while slot + 1 < self.count && point[0] > (centers[slot] + centers[slot + 1]) / 2. {
                    slot += 1;
                }
                counts[slot] += 1;
                sums[slot] += point[0];
                if turn == 8 {
                    groups[slot].push(point);
                }
            }
            for i in 0..self.count {
                if (counts[i] as f64) < minimum {
                    return None;
                }
                let center = sums[i] / counts[i] as f64;
                centers[i] = center * 0.91 + scheduled(i) * 0.09;
                if turn == 7 {
                    groups[i].reserve(counts[i]);
                }
            }
        }
        let spans = groups
            .iter()
            .map(|group| Bounds::read(group, 0.017, scratch))
            .collect();
        Some((spans, pitch, range.x))
    }

    fn layout(
        mut self,
        f: Frame,
        vertical: bool,
        scratch: &mut Vec<f64>,
        out: &mut Vec<Bounds>,
    ) -> Option<()> {
        let det = 1. - f.dx * f.dy;
        for p in &mut self.points {
            let [x, y] = *p;
            let u = (x - f.dy * y) / det;
            let v = (y - f.dx * x) / det;
            *p = if vertical { [v, u] } else { [u, v] };
        }
        let (spans, pitch, first) = self.arrange(scratch)?;
        let base = out.len();
        for (i, r) in spans.iter().enumerate() {
            let [last, right] = r.cells();
            let local = 0.5 * (r.x + last);
            let scheduled = first + (i as f64 + 0.5) * pitch;
            let mid = scheduled + ((local - scheduled) * 0.53).clamp(-0.124 * pitch, 0.124 * pitch);
            let start = if i == 0 { r.x } else { spans[i - 1].cells()[0] };
            let end = spans.get(i + 1).map_or(last, |p| p.x);
            let near = (end - start).clamp(pitch * 0.86, pitch * 1.32);
            let cross = (r.y + right) * 0.5;
            let along = (near * 0.92)
                .min((last - r.x) * 1.08)
                .clamp(pitch * 0.81, pitch * 0.99);
            let wide = ((right - r.y) * 1.12).clamp(along * 0.88, along * 1.29);
            let (u, v, w, h) = if vertical {
                (cross, mid, wide, along)
            } else {
                (mid, cross, along, wide)
            };
            out.push(Bounds {
                x: u + f.dy * v,
                y: v + f.dx * u,
                w,
                h,
            });
        }
        f.fit(&mut out[base..], vertical)
    }
}

impl Frame {
    // Clip each slanted footprint first. Then check neighbours again in
    // writing coordinates so a clipped end cannot hide the previous cell.
    fn fit(self, poses: &mut [Bounds], vertical: bool) -> Option<()> {
        for p in poses.iter_mut() {
            let w = p.w + self.dy.abs() * p.h;
            let h = p.h + self.dx.abs() * p.w;
            let factor = 1f64.min((self.w - 2.) / w).min((self.h - 2.) / h);
            if factor < 0.4 {
                return None;
            }
            let (rx, ry) = (w * factor * 0.5, h * factor * 0.5);
            p.w *= factor;
            p.h *= factor;
            p.x = p.x.max(rx + 1.).min(self.w - rx - 1.);
            p.y = p.y.max(ry + 1.).min(self.h - ry - 1.);
        }
        let position = |p: Bounds| {
            let s = if vertical {
                p.y - p.x * self.dx
            } else {
                p.x - p.y * self.dy
            };
            s / (1. - self.dy * self.dx)
        };
        let span = |p: Bounds| if vertical { p.h } else { p.w };
        for i in 1..poses.len() {
            let (a, b) = (poses[i - 1], poses[i]);
            let fit = (position(b) - position(a)) * 1.78 / (span(a) + span(b));
            if fit >= 1. {
                continue;
            }
            if fit < 0.46 {
                return None;
            }
            for p in &mut poses[i - 1..=i] {
                p.w *= if vertical { fit.sqrt() } else { fit };
                p.h *= if vertical { fit } else { fit.sqrt() };
            }
        }
        Some(())
    }
}

/// Return one plus flags for writing axis and split, or zero for a veto.
/// The first row is the original extent, followed by center/size per cell.
pub fn fit(w: usize, dots: &[u32], params: &[f64], rows: &mut [f64]) -> Option<usize> {
    let &[height, dx, dy] = params else {
        return None;
    };
    let (records, tail) = rows.as_chunks_mut::<4>();
    let (bounds, cells) = records.split_first_mut()?;
    if !(1..=65535).contains(&w)
        || !(1. ..=65535.).contains(&height)
        || height.fract() != 0.
        || !(-0.64..=0.64).contains(&dx)
        || !(-0.43..=0.43).contains(&dy)
        || !(1..=CELLS).contains(&cells.len())
        || !tail.is_empty()
        || !(28..=32768).contains(&dots.len())
        || dots.iter().any(|&i| i as usize >= w * height as usize)
    {
        return None;
    }
    let frame = Frame {
        w: w as f64,
        h: height,
        dx,
        dy,
    };
    let group = Group {
        points: dots
            .iter()
            .map(|&i| [(i as usize % w) as f64, (i as usize / w) as f64])
            .collect(),
        count: cells.len(),
    };
    let mut scratch = Vec::with_capacity(dots.len());
    let extent = Bounds::read(&group.points, 0.012, &mut scratch);
    if extent.w.min(extent.h) < 9. {
        return Some(0);
    }
    let mut poses = Vec::with_capacity(cells.len());
    let flags = if let Some(pair) = group.separate(extent, &mut scratch) {
        for track in pair.tracks {
            if track
                .layout(frame, pair.vertical, &mut scratch, &mut poses)
                .is_none()
            {
                return Some(0);
            }
        }
        2 + usize::from(pair.vertical)
    } else {
        let vertical = extent.h > extent.w;
        if group
            .layout(frame, vertical, &mut scratch, &mut poses)
            .is_none()
        {
            return Some(0);
        }
        usize::from(vertical)
    };
    *bounds = [extent.x, extent.y, extent.w, extent.h];
    for (row, p) in cells.iter_mut().zip(poses) {
        *row = [p.x, p.y, p.w, p.h];
    }
    Some(1 + flags)
}
