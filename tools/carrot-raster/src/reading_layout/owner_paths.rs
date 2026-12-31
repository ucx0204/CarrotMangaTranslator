//! Weighted eight-neighbour shortest paths for balloon ownership. The
//! costs are in [1, 26] after clearance normalization. Each edge crosses
//! at least one integer boundary and at most 37. Only queue placement is
//! bucketed: the stored distances and all relaxations remain f64.
use std::f64::consts::SQRT_2;

const SLOTS: usize = 64;

pub(crate) struct Frontier {
    locations: [Vec<u32>; SLOTS],
}

impl Frontier {
    pub fn new() -> Self {
        Self {
            locations: std::array::from_fn(|_| Vec::new()),
        }
    }

    pub fn solve(
        &mut self,
        mask: &[u8],
        width: usize,
        costs: &[f32],
        seed: usize,
        distances: &mut [f64],
    ) {
        debug_assert!(mask.len() <= 1_000_000 && mask.len() == distances.len());
        debug_assert!(costs.iter().all(|&v| (1.0..=26.0).contains(&v)));
        distances.fill(f64::INFINITY);
        distances[seed] = 0.;
        let mut pending = 1;
        let mut bucket = 0;
        self.locations[0].push(seed as u32);
        while pending != 0 {
            let Some(id) = self.locations[bucket % SLOTS].pop() else {
                bucket += 1;
                continue;
            };
            pending -= 1;
            let i = id as usize;
            let distance = distances[i];
            if distance < bucket as f64 {
                // A shorter route scheduled this pixel in an earlier slot.
                continue;
            }
            let base = f64::from(costs[i]);
            let mut visit = |j: usize, length: f64| {
                let improved = distance + length * (base + f64::from(costs[j])) / 2.;
                if improved >= distances[j] || mask[j] == 0 {
                    return;
                }
                // A simple path has fewer than one million edges of
                // length <37, so the integer part fits exactly in u32.
                let next = improved as u32;
                // There is no edge within this bucket. A pending visit in
                // the destination bucket will see the latest exact value.
                if distances[j] >= f64::from(next + 1) {
                    self.locations[next as usize % SLOTS].push(j as u32);
                    pending += 1;
                }
                distances[j] = improved;
            };
            let x = i % width;
            if i >= width {
                if x > 0 {
                    visit(i - width - 1, SQRT_2);
                }
                visit(i - width, 1.);
                if x + 1 < width {
                    visit(i - width + 1, SQRT_2);
                }
            }
            if x > 0 {
                visit(i - 1, 1.);
            }
            if x + 1 < width {
                visit(i + 1, 1.);
            }
            if i + width < mask.len() {
                if x > 0 {
                    visit(i + width - 1, SQRT_2);
                }
                visit(i + width, 1.);
                if x + 1 < width {
                    visit(i + width + 1, SQRT_2);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cmp::Ordering, collections::BinaryHeap};

    // The previous minimum-heap solver is an independent exact reference.
    #[derive(Clone, Copy, PartialEq)]
    struct Entry {
        distance: f64,
        index: usize,
    }

    // Only finite path lengths enter the frontier. Reverse ordering makes
    // BinaryHeap a minimum queue. Indices make equal-cost visits deterministic.
    impl Eq for Entry {}
    impl PartialOrd for Entry {
        fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
            Some(self.cmp(other))
        }
    }
    impl Ord for Entry {
        fn cmp(&self, other: &Self) -> Ordering {
            other
                .distance
                .total_cmp(&self.distance)
                .then_with(|| other.index.cmp(&self.index))
        }
    }

    fn paths(
        mask: &[u8],
        w: usize,
        costs: &[f32],
        seed: usize,
        distances: &mut [f64],
        queue: &mut BinaryHeap<Entry>,
    ) {
        distances.fill(f64::INFINITY);
        distances[seed] = 0.;
        queue.clear();
        queue.push(Entry {
            index: seed,
            distance: 0.,
        });
        let h = mask.len() / w;
        while let Some(Entry { index, distance }) = queue.pop() {
            if distance > distances[index] {
                continue;
            }
            let x = index % w;
            let y = index / w;
            for v in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for u in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = v * w + u;
                    if mask[j] == 0 || j == index {
                        continue;
                    }
                    let d = if x == u || y == v { 1. } else { SQRT_2 };
                    let cost = distance + d * (f64::from(costs[index]) + f64::from(costs[j])) / 2.;
                    if cost >= distances[j] {
                        continue;
                    }
                    distances[j] = cost;
                    queue.push(Entry {
                        index: j,
                        distance: cost,
                    });
                }
            }
        }
    }

    #[test]
    fn bucketed_routes_are_bit_exact_after_many_wraparounds() {
        let mut seed = 421_u32;
        let mut next = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed
        };
        let mut queue = BinaryHeap::new();
        let mut frontier = Frontier::new();
        for (w, h) in [
            (1, 1),
            (1, 801),
            (512, 1),
            (2, 9),
            (13, 31),
            (63, 47),
            (129, 73),
        ] {
            let n = w * h;
            let mut expected = vec![0.; n];
            let mut actual = vec![0.; n];
            for holes in [0, 1, 2, 4] {
                let mut mask: Vec<_> = (0..n).map(|_| u8::from(next() % 8 >= holes)).collect();
                let costs: Vec<_> = (0..n)
                    .map(|_| match next() % 6 {
                        1 => 1.,
                        2 => 26.,
                        _ => 1. + 25. * (next() % 10000) as f32 / 10000.,
                    })
                    .collect();
                for i in [n / 2, 0, n - 1] {
                    mask[i] = 1;
                    paths(&mask, w, &costs, i, &mut expected, &mut queue);
                    frontier.solve(&mask, w, &costs, i, &mut actual);
                    assert_eq!(expected, actual);
                }
            }
        }
    }
}
