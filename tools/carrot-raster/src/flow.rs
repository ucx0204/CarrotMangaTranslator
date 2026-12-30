//! Smooth contour displacement for lettering. The working grids contain
//! subpixel offsets in grid units. The full-size projection is the only
//! byte-quantized step.
#[derive(Clone, Copy)]
pub(crate) struct Size {
    pub w: usize,
    pub h: usize,
}

impl Size {
    pub fn from_plane(n: usize, width: usize) -> Option<Self> {
        if width == 0 || n == 0 || n > 4_000_000 || !n.is_multiple_of(width) {
            return None;
        }
        let h = n / width;
        if width.min(h) < 5 || width.max(h) > 65535 {
            return None;
        }
        Some(Self { w: width, h })
    }

    pub fn len(self) -> usize {
        self.w * self.h
    }

    #[inline]
    pub fn sample<T: Copy + Into<f64>>(self, data: &[T], x: f64, y: f64) -> f64 {
        if x < 0. || y < 0. || x >= (self.w - 1) as f64 || y >= (self.h - 1) as f64 {
            return 0.;
        }
        let ax = x as usize;
        let ay = y as usize;
        let p = ay * self.w + ax;
        let fx = x - ax as f64;
        let fy = y - ay as f64;
        let row = |i: usize| data[i].into() * (1. - fx) + data[i + 1].into() * fx;
        row(p) * (1. - fy) + row(p + self.w) * fy
    }

    // Retain the edge pixels after each pass. The first inner pixel
    // has a zero left/top predecessor, matching the source scan order.
    pub fn blur(self, values: &mut [f32], passes: usize) {
        let mut above = vec![0.0_f32; self.w];
        for _ in 0..passes {
            for row in values.chunks_exact_mut(self.w) {
                let mut before = 0.;
                for x in 1..self.w - 1 {
                    let v = f64::from(row[x]);
                    row[x] = ((before + 2. * v + f64::from(row[x + 1])) * 0.25) as f32;
                    before = v;
                }
            }
            above.fill(0.);
            for y in 1..self.h - 1 {
                let (previous, rest) = values.split_at_mut((y + 1) * self.w);
                let row = &mut previous[y * self.w..];
                for ((v, before), &next) in row.iter_mut().zip(&mut above).zip(rest.iter()) {
                    let old = *v;
                    *v = ((f64::from(*before) + 2. * f64::from(old) + f64::from(next)) * 0.25)
                        as f32;
                    *before = old;
                }
            }
        }
    }
}

pub(crate) struct Grid {
    pub image: Size,
    pub level: Size,
    pub step: usize,
}

impl Grid {
    pub fn new(image: Size, step: usize) -> Self {
        Self {
            image,
            step,
            level: Size {
                w: image.w.div_ceil(step),
                h: image.h.div_ceil(step),
            },
        }
    }

    pub fn coordinate(&self, x: usize) -> f64 {
        (x as f64 + 0.5) / self.step as f64 - 0.5
    }

    fn downsample(&self, mask: &[u8]) -> Vec<f32> {
        let mut out = vec![0.; self.level.len()];
        for (y, row) in mask.chunks_exact(self.image.w).enumerate() {
            let start = y / self.step * self.level.w;
            for (sum, cell) in out[start..].iter_mut().zip(row.chunks(self.step)) {
                for &v in cell {
                    *sum += f32::from(v);
                }
            }
        }
        let size = 255. * self.step as f64 * self.step as f64;
        for v in &mut out {
            *v = (f64::from(*v) / size) as f32;
        }
        out
    }

    fn displacement(&self, guide: &[f32], model: &[f32]) -> (Vec<f32>, Vec<f32>) {
        let grid = self.level;
        let (w, h) = (grid.w, grid.h);
        let mut coarse = guide.to_vec();
        let mut target = model.to_vec();
        grid.blur(&mut coarse, 3);
        grid.blur(&mut target, 3);
        let mut dx = vec![0.; grid.len()];
        let mut dy = vec![0.; grid.len()];
        let mut u = vec![0.; grid.len()];
        let mut v = vec![0.; grid.len()];
        for pass in 0..6 {
            let (g, m, rate) = if pass < 4 {
                (coarse.as_slice(), target.as_slice(), 1.5)
            } else {
                (guide, model, 1.05)
            };
            for y in 1..h - 1 {
                for x in 1..w - 1 {
                    let i = y * w + x;
                    let s = x as f64 + f64::from(dx[i]);
                    let t = y as f64 + f64::from(dy[i]);
                    let residual = f64::from(m[i]) - grid.sample(g, s, t);
                    let vx = (grid.sample(g, s + 1., t) - grid.sample(g, s - 1., t)) * 0.5;
                    let vy = (grid.sample(g, s, t + 1.) - grid.sample(g, s, t - 1.)) * 0.5;
                    let k = residual
                        / (vx * vx + vy * vy + residual * residual / (rate * rate) + 0.003);
                    u[i] = (k * vx) as f32;
                    v[i] = (k * vy) as f32;
                }
            }
            grid.blur(&mut u, 7);
            grid.blur(&mut v, 7);
            for i in 0..dx.len() {
                dx[i] += u[i];
                dy[i] += v[i];
            }
            grid.blur(&mut dx, 1);
            grid.blur(&mut dy, 1);
        }
        grid.blur(&mut dx, 2);
        grid.blur(&mut dy, 2);
        (dx, dy)
    }

    pub fn warp(&self, guide: &[u8], model: &[u8], out: &mut [u8]) {
        let (dx, dy) = self.displacement(&self.downsample(guide), &self.downsample(model));
        let step = self.step as f64;
        let plane = self.image;
        out.fill(0);
        for y in 2..plane.h - 2 {
            let v = self.coordinate(y);
            for x in 2..plane.w - 2 {
                let u = self.coordinate(x);
                let px = x as f64 + step * self.level.sample(&dx, u, v);
                let py = y as f64 + step * self.level.sample(&dy, u, v);
                out[y * plane.w + x] = plane.sample(guide, px, py).round() as u8;
            }
        }
    }
}

/// Project the reference mask into an existing ink field. No image decoder
/// or model access is required. The guide and output may not overlap.
pub fn follow_ink(guide: &[u8], ink: &[u8], width: usize, stroke: f64, out: &mut [u8]) -> bool {
    let Some(size) = Size::from_plane(ink.len(), width) else {
        return false;
    };
    if guide.len() != ink.len() || out.len() != ink.len() || !stroke.is_finite() {
        return false;
    }
    let step = (size.w.min(size.h) as f64 / 46.)
        .min(stroke * 0.39)
        .round()
        .max(2.) as usize;
    Grid::new(size, step).warp(guide, ink, out);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn coincident_contours_keep_the_same_interior() {
        let w = 63;
        let mut a = vec![0; w * 89];
        for y in 5..70 {
            a[y * w + 20..y * w + 29].fill(214);
        }
        let mut b = vec![0; a.len()];
        assert!(follow_ink(&a, &a, w, 14., &mut b));
        assert_eq!(b, a);
        assert!(!follow_ink(&a, &a, w, f64::NAN, &mut b));
        assert!(!follow_ink(&a[1..], &a, w, 4., &mut b));
    }
    #[test]
    fn rejects_incomplete_pages_and_handles_single_column_grids() {
        assert!(Size::from_plane(100, 6).is_none());
        let shape = Size { w: 1, h: 2 };
        let mut input = [0.5, 0.25];
        shape.blur(&mut input, 3);
        assert_eq!(shape.sample(&input, 0., 0.), 0.);
        assert_eq!(input, [0.5, 0.25]);
    }
}
