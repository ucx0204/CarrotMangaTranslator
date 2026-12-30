//! Find a lossless OCR box cut on the original half-pixel lattice.
//! The protected union must remain completely covered. A valid cut leaves
//! the boxes disjoint, so their protected counts can be added exactly.
#[derive(Clone, Copy)]
struct Region {
    bounds: [f64; 4],
    center: [f64; 2],
}

impl Region {
    fn read(words: &[f64]) -> Option<Self> {
        let &[x, y, r, b, cx, cy] = words else {
            return None;
        };
        if x >= r || y >= b {
            return None;
        }
        Some(Self {
            bounds: [x, y, r, b],
            center: [cx, cy],
        })
    }
    fn inside(&self, x: f64, y: f64) -> bool {
        let [left, top, right, bottom] = self.bounds;
        x >= left && x < right && y >= top && y < bottom
    }
    fn area(self) -> f64 {
        let [left, top, right, bottom] = self.bounds;
        (right - left).max(0.) * (bottom - top).max(0.)
    }
}

#[derive(Clone, Copy, Default)]
struct Mass {
    protected: usize,
    source: usize,
}

struct Profile {
    region: Region,
    total: usize,
    axes: [Vec<Mass>; 2],
}

impl Profile {
    fn empty(region: Region, w: usize, h: usize) -> Self {
        Self {
            region,
            total: 0,
            axes: [vec![Mass::default(); w + 1], vec![Mass::default(); h + 1]],
        }
    }
    fn add(&mut self, pixel: [usize; 2], point: [f64; 2], source: bool, protected: bool) {
        self.total += usize::from(source);
        if !self.region.inside(point[0], point[1]) {
            return;
        }
        for (axis, i) in pixel.into_iter().enumerate() {
            let v = &mut self.axes[axis][i + 1];
            v.source += usize::from(source);
            v.protected += usize::from(protected);
        }
    }
    fn cumulative(&mut self) {
        for axis in &mut self.axes {
            for i in 1..axis.len() {
                axis[i].source += axis[i - 1].source;
                axis[i].protected += axis[i - 1].protected;
            }
        }
    }
    fn right(&self, axis: usize, i: usize) -> Mass {
        let prefix = &self.axes[axis];
        let last = prefix[prefix.len() - 1];
        Mass {
            source: last.source - prefix[i].source,
            protected: last.protected - prefix[i].protected,
        }
    }
    fn fraction(&self, mass: Mass) -> f64 {
        mass.source as f64 / self.total.max(1) as f64
    }
}

struct Selection {
    score: [f64; 3],
    left: Region,
    right: Region,
}

struct Inventory {
    profiles: [Profile; 2],
    coords: [Vec<f64>; 2],
    required: usize,
}

impl Inventory {
    fn measure(masks: [&[u8]; 3], a: Region, b: Region, page: [f64; 2]) -> Self {
        let n = masks[0].len();
        // Retention uses this virtual grid in the sealed geometry contract,
        // even for a rectangular logit plane. Do not round the height.
        let width = (n as f64).sqrt().round() as usize;
        let height = n.div_ceil(width);
        let sx = page[0] / width as f64;
        let sy = page[1] / (n as f64 / width as f64);
        let xs: Vec<_> = (0..width).map(|x| (x as f64 + 0.5) * sx).collect();
        let ys: Vec<_> = (0..height).map(|y| (y as f64 + 0.5) * sy).collect();
        let mut profiles = [
            Profile::empty(a, width, height),
            Profile::empty(b, width, height),
        ];
        let mut required = 0;
        let [first, second, guard] = masks;
        for (i, &p) in guard.iter().enumerate() {
            if p | first[i] | second[i] == 0 {
                continue;
            }
            let pixel = [i % width, i / width];
            let point = [xs[pixel[0]], ys[pixel[1]]];
            required += usize::from(p != 0);
            profiles[0].add(pixel, point, first[i] != 0, p != 0);
            profiles[1].add(pixel, point, second[i] != 0, p != 0);
        }
        for profile in &mut profiles {
            profile.cumulative();
        }
        Self {
            profiles,
            coords: [xs, ys],
            required,
        }
    }

    fn choose(&self, axis: usize, margin: f64, best: &mut Option<Selection>) {
        let [a, b] = &self.profiles;
        let x = a.region.center[axis];
        let y = b.region.center[axis];
        if (x - y).abs() < 0.01 {
            return;
        }
        let ordered = x < y;
        let (lower, upper) = if ordered { (a, b) } else { (b, a) };
        let end = axis + 2;
        let low = lower.region.bounds[axis].max(upper.region.bounds[axis]);
        let high = lower.region.bounds[end].min(upper.region.bounds[end]);
        if high <= low {
            return;
        }
        let old = a.region.area() + b.region.area();
        let centers = &self.coords[axis];
        let mut coordinate = (low * 2.).ceil() / 2.;
        while coordinate <= high {
            let mut first = lower.region;
            let mut second = upper.region;
            let edge = first.bounds[end].min(coordinate - margin / 2.);
            let start = second.bounds[axis].max(coordinate + margin / 2.);
            if edge > first.bounds[axis]
                && start < second.bounds[end]
                && first.center[axis] < edge
                && second.center[axis] >= start
            {
                let m = lower.axes[axis][centers.partition_point(|v| *v < edge)];
                let n = upper.right(axis, centers.partition_point(|v| *v < start));
                if m.protected + n.protected == self.required {
                    first.bounds[end] = edge;
                    second.bounds[axis] = start;
                    let remaining = first.area() + second.area();
                    let score = [
                        -lower.fraction(m).min(upper.fraction(n)),
                        (old - remaining).max(0.),
                        (coordinate - (x + y) / 2.).abs(),
                    ];
                    // Equal scores retain their original insertion order:
                    // horizontal before vertical, then ascending cut.
                    if best.as_ref().is_none_or(|v| score < v.score) {
                        let (left, right) = if ordered {
                            (first, second)
                        } else {
                            (second, first)
                        };
                        *best = Some(Selection { score, left, right });
                    }
                }
            }
            coordinate += 0.5;
        }
    }
}

/// Each region is [left, top, right, bottom, cx, cy]. The trailing
/// values are the page width, height and separation margin. None rejects
/// malformed input. Some(false) is a genuine no-cut result.
pub fn lossless_cut(
    first: &[u8],
    second: &[u8],
    protected: &[u8],
    request: &[f64],
    out: &mut [f64],
) -> Option<bool> {
    if first.is_empty()
        || first.len() > crate::components::MAX_PIXELS
        || second.len() != first.len()
        || protected.len() != first.len()
        || out.len() != 8
        || request.len() != 15
        || request
            .iter()
            .any(|v| !v.is_finite() || v.abs() > 1_000_000.)
    {
        return None;
    }
    let a = Region::read(&request[..6])?;
    let b = Region::read(&request[6..12])?;
    let (w, h, margin) = (request[12], request[13], request[14]);
    if w <= 0. || h <= 0. || margin < 0. {
        return None;
    }
    let data = Inventory::measure([first, second, protected], a, b, [w, h]);
    let mut best = None;
    for axis in 0..2 {
        data.choose(axis, margin, &mut best);
    }
    let Some(cut) = best else {
        return Some(false);
    };
    out[..4].copy_from_slice(&cut.left.bounds);
    out[4..].copy_from_slice(&cut.right.bounds);
    Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protects_both_sides_and_keeps_input_order() {
        let mut a = [0; 100];
        let mut b = [0; 100];
        let mut guard = [0; 100];
        a[52] = 1;
        b[57] = 1;
        guard[52] = 1;
        guard[57] = 1;
        let mut out = [0.; 8];
        let mut req = [
            0., 0., 80., 100., 25., 55., 20., 0., 100., 100., 75., 55., 100., 100., 2.,
        ];
        assert_eq!(lossless_cut(&a, &b, &guard, &req, &mut out), Some(true));
        assert_eq!(out, [0., 0., 49., 100., 51., 0., 100., 100.]);
        req[..12].rotate_left(6);
        assert_eq!(lossless_cut(&b, &a, &guard, &req, &mut out), Some(true));
        assert_eq!(out, [51., 0., 100., 100., 0., 0., 49., 100.]);
        guard.fill(1);
        req[14] = 12.;
        assert_eq!(lossless_cut(&b, &a, &guard, &req, &mut out), Some(false));
        req[0] = f64::NAN;
        assert_eq!(lossless_cut(&b, &a, &guard, &req, &mut out), None);
    }
}
