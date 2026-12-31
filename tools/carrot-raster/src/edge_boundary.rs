//! Right-hand sides and affine starting values for the existing sparse
//! Poisson solver. Compute all channels in one traversal, but leave iteration
//! and cancellation at the same host boundaries.
#[derive(Clone, Copy, Default)]
struct Plane([[f64; 4]; 3]);
impl Plane {
    fn add(&mut self, p: usize, w: usize, v: f64) {
        let basis = [1., (p % w) as f64 / w as f64, (p / w) as f64 / w as f64];
        for (row, &a) in self.0.iter_mut().zip(&basis) {
            for (cell, &b) in row.iter_mut().zip(&basis) {
                *cell += a * b;
            }
            row[3] += a * v;
        }
    }
    fn initialize(mut self, positions: &[i32], w: usize, out: &mut [f32]) {
        let m = &mut self.0;
        let mean = if m[0][0] != 0. { m[0][3] / m[0][0] } else { 0. };
        for p in 0..3 {
            let pivot = m[p][p];
            if pivot.abs() < 1e-10 {
                out.fill(mean as f32);
                return;
            }
            for v in &mut m[p][p..] {
                *v /= pivot;
            }
            let basis = m[p];
            for (i, row) in m.iter_mut().enumerate() {
                if i == p {
                    continue;
                }
                let factor = row[p];
                for (v, &b) in row[p..].iter_mut().zip(&basis[p..]) {
                    *v -= factor * b;
                }
            }
        }
        for (val, &p) in out.iter_mut().zip(positions) {
            let i = p as usize;
            *val = (m[0][3]
                + m[1][3] * (i % w) as f64 / w as f64
                + m[2][3] * (i / w) as f64 / w as f64) as f32;
        }
    }
}

pub(crate) fn interior(w: usize, n: usize, active: &[i32]) -> bool {
    w >= 3
        && n >= 3 * w
        && n.is_multiple_of(w)
        && !active.is_empty()
        && active.len() <= 48_000
        && active.iter().all(|&p| {
            let i = p as usize;
            i > w && i < n - w && !i.is_multiple_of(w) && i % w + 1 < w
        })
}

pub(crate) fn prepare<const C: usize>(
    w: usize,
    n: usize,
    positions: &[i32],
    data: &mut [f32],
    mut boundary: impl FnMut(usize, usize) -> Option<[f64; C]>,
) -> Option<()> {
    let area = positions.len();
    if !interior(w, n, positions) || data.len() != area * 2 * C {
        return None;
    }
    let mut planes = [Plane::default(); C];
    for (j, &p) in positions.iter().enumerate() {
        let i = p as usize;
        let mut sum = [0.; C];
        for (slot, k) in [i - 1, i + 1, i - w, i + w].into_iter().enumerate() {
            let Some(samples) = boundary(j * 4 + slot, k) else {
                continue;
            };
            for c in 0..C {
                let v = samples[c];
                sum[c] += v;
                planes[c].add(k, w, v);
            }
        }
        for c in 0..C {
            data[c * area * 2 + j] = sum[c] as f32;
        }
    }
    for (plane, part) in planes.into_iter().zip(data.chunks_exact_mut(2 * area)) {
        plane.initialize(positions, w, &mut part[area..]);
    }
    Some(())
}
