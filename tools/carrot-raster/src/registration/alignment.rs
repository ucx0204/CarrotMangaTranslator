//! Match a generated crop against preserved background samples.
use super::{Gray, IDENTITY, Offset, Rect, Sample, Samples, Size, Transform};

const SHIFTS: usize = 11;

// An axis holds the left neighbour and interpolation fraction of a projected
// coordinate. The last pixel uses fraction one on the previous interval.
#[derive(Clone, Copy)]
struct Tap {
    at: usize,
    fraction: f64,
}

struct Axis {
    taps: Vec<Tap>,
    count: usize,
    length: usize,
    stride: usize,
}

impl Axis {
    fn new(length: usize, stride: usize, pitch: usize) -> Self {
        let count = (length - 4).div_ceil(pitch);
        Self {
            taps: vec![
                Tap {
                    at: usize::MAX,
                    fraction: 0.
                };
                SHIFTS * count
            ],
            count,
            length,
            stride,
        }
    }
    fn project(&mut self, pitch: usize, scale: f64, origin: f64, step: f64, radius: i32) {
        let center = (self.length - 1) as f64 / 2.;
        for (line, shift) in self.taps.chunks_exact_mut(self.count).zip(-radius..=radius) {
            let delta = origin + f64::from(shift) * step;
            for (i, tap) in line.iter_mut().enumerate() {
                // Keep the operation order of Size::map at fractional borders.
                let x = ((2 + i * pitch) as f64 - center) * scale + center + delta;
                if x < 0. || x > (self.length - 1) as f64 {
                    tap.at = usize::MAX;
                } else {
                    let pos = (x as usize).min(self.length - 2);
                    *tap = Tap {
                        at: pos * self.stride,
                        fraction: x - pos as f64,
                    };
                }
            }
        }
    }
    fn shift(&self, index: i32, radius: i32) -> &[Tap] {
        &self.taps[(index + radius) as usize * self.count..][..self.count]
    }
}

#[derive(Clone, Copy)]
struct Point {
    col: u16,
    row: u16,
    value: f32,
    weight: f64,
}

fn pixel(data: &[f32], stride: usize, u: Tap, v: Tap) -> f64 {
    if u.at == usize::MAX || v.at == usize::MAX {
        return 0.5;
    }
    let first = u.at + v.at;
    let fx = u.fraction;
    let fy = v.fraction;
    let sample = |pos: usize| {
        let pair = data[pos..].first_chunk::<2>().unwrap();
        f64::from(pair[0]) * (1. - fx) + f64::from(pair[1]) * fx
    };
    sample(first) * (1. - fy) + sample(first + stride) * fy
}

struct Context {
    points: Vec<Point>,
    edges: Vec<Point>,
    weight: f64,
    error: f64,
    pitch: usize,
}

impl Context {
    fn collect(original: &Gray, candidate: &Gray, erase: Rect, permission: Option<&[u8]>) -> Self {
        let Size { w, h } = candidate.size;
        let pitch = candidate.size.context_pitch();
        let capacity = w.div_ceil(pitch) * h.div_ceil(pitch);
        let mut points = Vec::with_capacity(capacity);
        let mut weight = 0.;
        let mut initial = 0.;
        original.visit_context(erase, permission, |p: Sample| {
            let (x, y) = (p.x as usize, p.y as usize);
            // Size::read requires at least five pixels per axis and at most
            // four million pixels. Sampling leaves < 31,000 sites per axis.
            points.push(Point {
                col: ((x - 2) / pitch) as u16,
                row: ((y - 2) / pitch) as u16,
                value: p.value as f32,
                weight: p.weight,
            });
            weight += p.weight;
            initial += p.weight * (f64::from(candidate.data[y * w + x]) - p.value).abs();
        });
        // Probe the strongest contours in original scan order. No point is
        // excluded from the full score of any potentially winning transform.
        let mut edges = Vec::with_capacity(points.len() / 3);
        edges.extend(
            points
                .iter()
                .copied()
                .filter(|p| p.weight > 2.2)
                .take(points.len() / 3),
        );
        Self {
            points,
            edges,
            weight,
            error: if weight == 0. { 0. } else { initial / weight },
            pitch,
        }
    }
    fn score(&self, limit: f64, sample: impl Fn(&Point) -> f64) -> f64 {
        let measure = |list: &[Point]| {
            let mut sum = 0.;
            for (index, p) in list.iter().enumerate() {
                sum += p.weight * (sample(p) - f64::from(p.value)).abs();
                if index & 31 == 31 && sum / self.weight >= limit {
                    return limit;
                }
            }
            sum / self.weight
        };
        // Nonnegative errors, evaluated in order with the original denominator,
        // give a lower bound. Keep the first candidate on equal scores.
        if measure(&self.edges) >= limit {
            return limit;
        }
        measure(&self.points)
    }

    fn axes(&self, size: Size) -> Option<(Axis, Axis)> {
        let Size { w, h } = size;
        let nx = (w - 4).div_ceil(self.pitch);
        let ny = (h - 4).div_ceil(self.pitch);
        // Points and taps occupy 16 bytes each on supported hosts. Bound both
        // projections plus edges to the space saved from 32-byte samples.
        (SHIFTS * (nx + ny) <= self.points.len() * 2 / 3)
            .then(|| (Axis::new(w, 1, self.pitch), Axis::new(h, w, self.pitch)))
    }
}

impl Gray {
    pub(super) fn search(
        &self,
        original: &Gray,
        erase: Rect,
        permission: Option<&[u8]>,
    ) -> Transform {
        let context = Context::collect(original, self, erase, permission);
        let mut best = IDENTITY;
        let mut error = context.error;
        if error == 0. {
            return best;
        }
        let pitch = context.pitch;
        let mut axes = context.axes(self.size);
        for (step, radius) in [(2., 5), (0.5, 3), (0.125, 3)] {
            if error == 0. {
                break;
            }
            let origin = best;
            for scale in -2..=2 {
                let scale = origin.scale + f64::from(scale) * step * 0.01;
                if let Some((xs, ys)) = &mut axes {
                    xs.project(pitch, scale, origin.shift.dx, step, radius);
                    ys.project(pitch, scale, origin.shift.dy, step, radius);
                }
                for y in -radius..=radius {
                    for x in -radius..=radius {
                        let t = Transform {
                            shift: Offset {
                                dx: origin.shift.dx + f64::from(x) * step,
                                dy: origin.shift.dy + f64::from(y) * step,
                            },
                            scale,
                        };
                        if !self.size.covers(t, erase) {
                            continue;
                        }
                        let next = if let Some((columns, rows)) = &axes {
                            let xs = columns.shift(x, radius);
                            let ys = rows.shift(y, radius);
                            context.score(error, |p| {
                                pixel(
                                    &self.data,
                                    self.size.w,
                                    xs[p.col as usize],
                                    ys[p.row as usize],
                                )
                            })
                        } else {
                            context.score(error, |p| {
                                let (u, v) = self.size.map(
                                    (2 + p.col as usize * pitch) as f64,
                                    (2 + p.row as usize * pitch) as f64,
                                    t,
                                );
                                self.sample(u, v)
                            })
                        };
                        if next < error {
                            best = t;
                            error = next;
                        }
                    }
                }
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(size: Size) -> Gray {
        Gray {
            size,
            data: (0..size.w * size.h)
                .map(|i| ((i * 7717 + i / 7) % 1009) as f32 / 1008.)
                .collect(),
        }
    }

    #[test]
    fn projections_match_sampling_at_edges_and_between_pixels() {
        let size = Size { w: 137, h: 93 };
        let image = ramp(size);
        let pitch = size.context_pitch();
        let mut cols = Axis::new(size.w, 1, pitch);
        let mut rows = Axis::new(size.h, size.w, pitch);
        for (scale, step) in [(1., 2.), (1.04, 0.5), (0.96125, 0.125)] {
            cols.project(pitch, scale, -2., step, 5);
            rows.project(pitch, scale, 2., step, 5);
            for index in [-5, -1, 0, 3, 5] {
                let t = Transform {
                    scale,
                    shift: Offset {
                        dx: -2. + f64::from(index) * step,
                        dy: 2. - f64::from(index) * step,
                    },
                };
                for (j, &v) in rows.shift(-index, 5).iter().enumerate() {
                    for (i, &u) in cols.shift(index, 5).iter().enumerate() {
                        let (x, y) = size.map((2 + i * pitch) as f64, (2 + j * pitch) as f64, t);
                        assert_eq!(pixel(&image.data, size.w, u, v), image.sample(x, y));
                    }
                }
            }
        }
    }

    #[test]
    fn ordinary_and_narrow_contexts_recover_the_same_pixel_shift() {
        for size in [Size { w: 94, h: 87 }, Size { w: 417, h: 17 }] {
            let mut original = ramp(size);
            // A white border leaves no other source of variation near the crop edge.
            for row in original.data.chunks_mut(size.w) {
                row[..6].fill(1.);
                row[size.w - 6..].fill(1.);
            }
            let mut shifted = ramp(size);
            for (dst, src) in shifted
                .data
                .chunks_mut(size.w)
                .zip(original.data.chunks(size.w))
            {
                dst[..2].fill(1.);
                dst[2..].copy_from_slice(&src[..size.w - 2]);
            }
            let rect = Rect {
                x: 35,
                y: 6,
                w: 11,
                h: 6,
            };
            let samples = Context::collect(&original, &shifted, rect, None);
            assert_eq!(samples.axes(size).is_some(), size.h == 87);
            assert!(!samples.edges.is_empty());
            let t = shifted.search(&original, rect, None);
            assert_eq!((t.shift.dx, t.shift.dy, t.scale), (2., 0., 1.));
        }
    }

    #[test]
    fn ordered_edge_probe_cannot_lower_the_score_of_a_losing_candidate() {
        let size = Size { w: 127, h: 83 };
        let image = ramp(size);
        let rect = Rect {
            x: 32,
            y: 32,
            w: 16,
            h: 16,
        };
        let candidates = Context::collect(&image, &image, rect, None);
        let probe = |p: &Point| if p.col.is_multiple_of(3) { 0.375 } else { 0. };
        let sum = candidates
            .points
            .iter()
            .map(|p| p.weight * (probe(p) - f64::from(p.value)).abs())
            .sum::<f64>();
        let exact = sum / candidates.weight;
        assert_eq!(candidates.score(exact.next_up(), probe), exact);
        for limit in [0., 0.01, exact * 0.5, exact] {
            assert!(candidates.score(limit, probe) >= limit);
        }
    }
}
