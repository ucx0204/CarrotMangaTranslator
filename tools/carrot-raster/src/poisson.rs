//! Sparse red-black multigrid shared by the healing brush and the title
//! colour correction path. The host keeps the hierarchy between channels.
//! No native handles survive a call. A step performs at most one V-cycle.
use std::collections::HashMap;

const LIMIT: usize = 300_000;
const HEADER: usize = 3;

enum Index {
    Dense {
        left: i64,
        top: i64,
        width: i64,
        cells: Vec<i32>,
    },
    Sparse(HashMap<i64, i32>),
}

impl Index {
    fn make(positions: &[i32], stride: i64) -> Option<Self> {
        let (mut left, mut right, mut top, mut bottom) = (stride, 0, i64::MAX, 0);
        for &p in positions {
            if p < 0 {
                return None;
            }
            let x = i64::from(p) % stride;
            let y = i64::from(p) / stride;
            left = left.min(x);
            right = right.max(x);
            top = top.min(y);
            bottom = bottom.max(y);
        }
        let width = right - left + 1;
        let area = width * (bottom - top + 1);
        if area > 2 * positions.len() as i64 {
            let mut points = HashMap::with_capacity(positions.len());
            for (i, &p) in positions.iter().enumerate() {
                if points.insert(i64::from(p), i as i32).is_some() {
                    return None;
                }
            }
            return Some(Self::Sparse(points));
        }
        let mut cells = vec![-1; area as usize];
        for (i, &p) in positions.iter().enumerate() {
            let p = i64::from(p);
            let slot = ((p / stride - top) * width + (p % stride - left)) as usize;
            if cells[slot] != -1 {
                return None;
            }
            cells[slot] = i as i32;
        }
        Some(Self::Dense {
            left,
            top,
            width,
            cells,
        })
    }

    fn get(&self, p: i64, stride: i64) -> i32 {
        if p < 0 {
            return -1;
        }
        match self {
            Self::Sparse(map) => map.get(&p).copied().unwrap_or(-1),
            Self::Dense {
                left,
                top,
                width,
                cells,
            } => {
                let x = p % stride - left;
                let y = p / stride - top;
                if x < 0 || x >= *width || y < 0 {
                    return -1;
                }
                cells.get((y * width + x) as usize).copied().unwrap_or(-1)
            }
        }
    }
}

// [size, red count, coarse size], four neighbours and one order entry
// per cell, then four fine children per coarse cell. Only complete groups
// of 2x2 cells are coarsened. Missing neighbours are Dirichlet boundaries.
fn build(positions: &[i32], stride: i64, plan: &mut [i32]) -> Option<usize> {
    let n = positions.len();
    let index = Index::make(positions, stride)?;
    let start = HEADER + 5 * n;
    if plan.len() < start {
        return None;
    }
    let (level, children) = plan.split_at_mut(start);
    let (head, items) = level.split_at_mut(HEADER);
    let (neighbors, order) = items.split_at_mut(4 * n);
    let mut red = 0;
    let mut coarse = Vec::with_capacity(n / 4);
    for (i, &position) in positions.iter().enumerate() {
        let p = i64::from(position);
        let x = p % stride;
        let y = p / stride;
        let left = if x > 0 { index.get(p - 1, stride) } else { -1 };
        let right = if x + 1 < stride {
            index.get(p + 1, stride)
        } else {
            -1
        };
        let up = index.get(p - stride, stride);
        let down = index.get(p + stride, stride);
        neighbors[i * 4..i * 4 + 4].copy_from_slice(&[left, right, up, down]);
        if (x + y) & 1 == 0 {
            order[red] = i as i32;
            red += 1;
        }
        if n < 64 || stride < 4 || x & 1 != 0 || y & 1 != 0 || right < 0 || down < 0 {
            continue;
        }
        let diagonal = index.get(p + stride + 1, stride);
        if diagonal < 0 {
            continue;
        }
        let offset = 4 * coarse.len();
        children
            .get_mut(offset..offset + 4)?
            .copy_from_slice(&[i as i32, right, down, diagonal]);
        coarse.push(((y / 2) * ((stride + 1) / 2) + x / 2) as i32);
    }
    drop(index);
    let mut cursor = red;
    for (i, &p) in positions.iter().enumerate() {
        let p = i64::from(p);
        if (p % stride + p / stride) & 1 != 0 {
            order[cursor] = i as i32;
            cursor += 1;
        }
    }
    head.copy_from_slice(&[n as i32, red as i32, coarse.len() as i32]);
    if coarse.is_empty() {
        return Some(start);
    }
    let end = 4 * coarse.len();
    Some(start + end + build(&coarse, (stride + 1) / 2, &mut children[end..])?)
}

/// Build an immutable plan without a page-sized lookup for sparse strokes.
/// The caller needs at most 8*n + 48 words (the hierarchy shrinks by 4).
pub fn poisson_plan(positions: &[i32], width: usize, plan: &mut [i32]) -> Option<usize> {
    if positions.is_empty() || positions.len() > LIMIT || width == 0 || width > i32::MAX as usize {
        return None;
    }
    build(positions, width as i64, plan)
}

struct Level<'a> {
    neighbors: &'a [[i32; 4]],
    order: &'a [i32],
    groups: &'a [[i32; 4]],
}

impl<'a> Level<'a> {
    fn read(plan: &'a [i32], n: usize) -> Option<(Self, &'a [i32])> {
        let (&[size, red, coarse], items) = plan.split_at_checked(HEADER)? else {
            return None;
        };
        if size as usize != n || red as usize > n || coarse as usize > n / 4 {
            return None;
        }
        let (neighbors, items) = items.split_at_checked(4 * n)?;
        let (order, items) = items.split_at_checked(n)?;
        let (groups, tail) = items.split_at_checked(coarse as usize * 4)?;
        // Dense valid plans dominate. Test independent tags together while
        // preserving the -1 neighbour sentinel and stricter order/group range.
        let valid = |items: &[i32], lower: i32| {
            items
                .iter()
                .fold(true, |ok, &i| ok & (i >= lower) & (i < size))
        };
        if !valid(neighbors, -1) || !valid(order, 0) || !valid(groups, 0) {
            return None;
        }
        Some((
            Self {
                neighbors: neighbors.as_chunks::<4>().0,
                order,
                groups: groups.as_chunks::<4>().0,
            },
            tail,
        ))
    }

    #[inline]
    fn add_neighbors(&self, i: usize, values: &[f32], base: f64) -> f64 {
        let mut total = base;
        for j in self.neighbors[i] {
            if j >= 0 {
                total += f64::from(values[j as usize]);
            }
        }
        total
    }

    fn smooth(&self, values: &mut [f32], rhs: &[f32], count: usize) {
        for _ in 0..count {
            // The two parities are already contiguous in order. Round after
            // every update, exactly like a Float32Array indexed assignment.
            for &index in self.order {
                let i = index as usize;
                let sum = self.add_neighbors(i, values, f64::from(rhs[i]));
                let old = f64::from(values[i]);
                values[i] = (old + 1.2 * (sum * 0.25 - old)) as f32;
            }
        }
    }

    fn residual(&self, i: usize, values: &[f32], rhs: &[f32]) -> f64 {
        self.add_neighbors(i, values, f64::from(rhs[i]) - 4. * f64::from(values[i]))
    }

    fn cycle(&self, coarser: &[Self], values: &mut [f32], rhs: &[f32]) {
        let Some((next, rest)) = coarser.split_first() else {
            self.smooth(values, rhs, 40);
            return;
        };
        self.smooth(values, rhs, 3);
        let coarse_rhs: Vec<f32> = self
            .groups
            .iter()
            .map(|children| {
                let sum: f64 = children
                    .iter()
                    .map(|&i| self.residual(i as usize, values, rhs))
                    .sum();
                sum as f32
            })
            .collect();
        let mut delta = vec![0.; self.groups.len()];
        next.cycle(rest, &mut delta, &coarse_rhs);
        for (children, shift) in self.groups.iter().zip(delta) {
            for &i in children {
                values[i as usize] += shift;
            }
        }
        self.smooth(values, rhs, 3);
    }
}

/// Some(true) means the input is already converged. Some(false) means
/// one iteration was applied. Reject malformed plans before any mutation.
pub fn poisson_step(plan: &[i32], values: &mut [f32], rhs: &[f32]) -> Option<bool> {
    if values.is_empty() || values.len() > LIMIT || values.len() != rhs.len() {
        return None;
    }
    let mut rest = plan;
    let mut n = values.len();
    let mut levels = Vec::new();
    while n > 0 {
        let (level, tail) = Level::read(rest, n)?;
        n = level.groups.len();
        levels.push(level);
        rest = tail;
    }
    if !rest.is_empty() {
        return None;
    }
    let (level, next) = levels.split_first()?;
    if (0..values.len()).all(|i| level.residual(i, values, rhs).abs() < 2e-5) {
        return Some(true);
    }
    level.cycle(next, values, rhs);
    Some(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn range_checks_distinguish_missing_neighbours_and_invalid_order_tags() {
        let mut plan = [0; 128];
        let end = poisson_plan(&[0, 1, 4, 5], 4, &mut plan).unwrap();
        let mut values = [1., 2., 3., 4.];
        for (index, tag) in [(3, -2), (18, i32::MAX), (19, -1), (22, 4)] {
            let mut changed = plan;
            changed[index] = tag;
            assert_eq!(poisson_step(&changed[..end], &mut values, &[0.; 4]), None);
            assert_eq!(values, [1., 2., 3., 4.]);
        }
    }

    #[test]
    fn solves_across_coarse_edges_and_checks_every_nested_level() {
        let positions: Vec<_> = (1..33)
            .flat_map(|y| (1..33).map(move |x| y * 36 + x))
            .collect();
        let n = positions.len();
        let mut plan = vec![0; 8 * n + 48];
        let size = poisson_plan(&positions, 36, &mut plan).unwrap();
        plan.truncate(size);
        assert_eq!(plan[2], 15 * 15);
        let mut values = vec![0.; n];
        let rhs: Vec<_> = plan[3..3 + 4 * n]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|row| row.iter().filter(|&&i| i < 0).count() as f32 * 0.25)
            .collect();
        assert!(poisson_step(&plan[..size - 1], &mut values, &rhs).is_none());
        assert!(values.iter().all(|&v| v == 0.));
        assert!((0..80).any(|_| poisson_step(&plan, &mut values, &rhs) == Some(true)));
        assert!(values.iter().all(|&v| (v - 0.25).abs() < 0.001));
        plan[3] = n as i32;
        assert!(poisson_step(&plan, &mut values, &rhs).is_none());
    }
    #[test]
    fn sparse_rows_do_not_wrap_at_the_page_edge() {
        let mut plan = [0; 128];
        let n = poisson_plan(&[100, 99, 101, 200, 5000000], 100, &mut plan).unwrap();
        assert_eq!(n, 28);
        assert_eq!(&plan[3..7], &[-1, 2, -1, 3]);
        assert_eq!(&plan[7..11], &[-1, -1, -1, -1]);
        assert!(poisson_plan(&[1, 1], 100, &mut plan).is_none());
        assert!(poisson_plan(&[-1, 4], 100, &mut plan).is_none());
        assert!(poisson_plan(&[5], 0, &mut plan).is_none());
        assert!(poisson_plan(&[1, 2], 10, &mut plan[..5]).is_none());
    }
}
