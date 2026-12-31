//! Shared balloon fields are sampled for only two gaps on a rendered page:
//! the configured gutter and the zero-gap column check. Keep both answers in
//! one byte, minimizing native scratch space as well as the retained JS views.
//! The full f64 distance API still serves other gaps and diagnostic callers.
use crate::{
    Rect,
    ownership::{partition_claims, prepare_costs},
    reading_layout::{owner_paths::Frontier, owner_window::local_mask},
};

pub(crate) const UNREACHABLE: u8 = 255;

// The low nibble is the unique nearest prompt (one-based). The high
// nibble requires the same strict comparison with a clearance gutter.
// Zero means no owner, including ties. Disconnected cells remain distinct:
// they still use geometric comparison in absolute page coordinates.
fn encode(owner: u8, first: f64, second: f64, gutter: f64) -> u8 {
    if !first.is_finite() {
        UNREACHABLE
    } else if first >= second {
        0
    } else if first + gutter < second {
        owner | (owner << 4)
    } else {
        owner
    }
}

fn assign(crop: Rect, mask: &[u8], gap: f64, plan: &[f64], out: &mut [u8]) -> Option<usize> {
    let n = mask.len();
    if out.len() != n || !(0.0..=1e8).contains(&gap) {
        return None;
    }
    let mut costs = vec![0.; n];
    let seeds = prepare_costs(mask, crop.w, [crop.x, crop.y], plan, &mut costs)?;
    if seeds.is_empty() {
        return Some(0);
    }
    let gutter = gap * plan[0].max(plan[1]);
    let mut first = vec![0.; n];
    let mut frontier = Frontier::new();
    // One complete traversal proves connectivity for every seed, since
    // each edge is undirected. Only competitive routes matter thereafter.
    frontier.solve(mask, crop.w, &costs, seeds[0], &mut first);
    if seeds.iter().any(|&p| !first[p].is_finite()) {
        return Some(0);
    }

    // A previous winner can follow any suffix of a challenger's path.
    // Once the deficit exceeds every possible gutter, neither a tie nor
    // a change in the clearance decision can occur along that suffix.
    // Each path has <1M edges of weight <37. Even concatenating two paths
    // stays below 74M, where each f64 addition rounds by <1.5e-8. A spare
    // unit covers the accumulated error of both extensions (<0.03).
    let allowance = 26. * gutter + 1.;
    let mut challenge = |seed, best: &[f64], values: &mut [f64]| {
        frontier.solve_until(mask, crop.w, &costs, seed, values, Some((best, allowance)));
    };
    let mut second = vec![0.; n];
    challenge(seeds[1], &first, &mut second);
    if seeds.len() == 2 {
        for (i, dst) in out.iter_mut().enumerate() {
            let (a, b) = (first[i], second[i]);
            let g = gutter * f64::from(costs[i]);
            *dst = if a <= b {
                encode(1, a, b, g)
            } else {
                encode(2, b, a, g)
            };
        }
        return Some(1);
    }

    // Closest and next-closest distances suffice: a nonnegative gutter
    // cannot let any other prompt win. Preserve f64 addition before '<',
    // including equal routes and exact gutter boundaries.
    for (i, winner) in out.iter_mut().enumerate() {
        *winner = if second[i] < first[i] {
            std::mem::swap(&mut first[i], &mut second[i]);
            2
        } else {
            1
        };
    }
    let mut next = vec![0.; n];
    for (owner, &seed) in seeds.iter().enumerate().skip(2) {
        challenge(seed, &first, &mut next);
        for (i, &distance) in next.iter().enumerate() {
            if distance < first[i] {
                second[i] = first[i];
                first[i] = distance;
                out[i] = (owner + 1) as u8;
            } else if distance < second[i] {
                second[i] = distance;
            }
        }
    }
    for (i, winner) in out.iter_mut().enumerate() {
        *winner = encode(*winner, first[i], second[i], gutter * f64::from(costs[i]));
    }
    Some(1)
}

/// Same one-cell halo as readingOwnerField. The requested gap precedes
/// the original grid scales, strip origin and sorted owner rectangles.
pub fn bubble_claims(
    width: usize,
    packed: &[u8],
    frame: &[u32],
    stats: &[f64],
    plan: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let (&gap, plan) = plan.split_first()?;
    let (crop, mask) = local_mask(width, packed, frame, stats)?;
    assign(crop, &mask, gap, plan, out)
}

pub fn claimed_pixels(
    width: usize,
    mask: &[u8],
    origin: &[u32],
    plan: &[f64],
    claims: &[u8],
    out: &mut [u8],
) -> Option<usize> {
    let &[x, y] = origin else {
        return None;
    };
    if x > 1_000_000 || y > 1_000_000 {
        return None;
    }
    partition_claims(width, mask, [x as usize, y as usize], plan, claims, out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ownership::ownership_values;

    #[test]
    fn two_through_six_sources_agree_with_all_path_distances_and_gutters() {
        let crop = Rect {
            x: 13,
            y: 27,
            w: 85,
            h: 57,
        };
        let mut mask = vec![1; crop.w * crop.h];
        // Holes, a narrow bridge, an unreachable island and one reference
        // point on the actual boundary rather than the projected crop rim.
        for (i, value) in mask.iter_mut().enumerate() {
            let (x, y) = (i % crop.w, i / crop.w);
            if x == 80 || y % 15 == 1 && x % 7 != 2 || i % 103 == 5 {
                *value = 0;
            }
        }
        for count in 2..=6 {
            let mut plan = vec![0.25, 0.5, 100.75];
            for i in 0..count {
                plan.extend([57. + i as f64 * 48., 171. + (i % 2) as f64 * 31., 23., 18.]);
            }
            let n = mask.len();
            let mut costs = vec![0.; n];
            let mut paths = vec![0.; n * count];
            assert_eq!(
                ownership_values(
                    &mask,
                    crop.w,
                    [crop.x, crop.y],
                    &plan,
                    &mut costs,
                    &mut paths,
                ),
                Some(true)
            );
            let mut out = vec![0; n];
            for gap in [0., 0.0001, 2.5, 11., 5000.] {
                assert_eq!(assign(crop, &mask, gap, &plan, &mut out), Some(1));
                for i in 0..n {
                    if !paths[i].is_finite() {
                        assert_eq!(out[i], UNREACHABLE);
                        continue;
                    }
                    for owner in 0..count {
                        let own = paths[owner * n + i];
                        for (shift, width) in [(0, 0.), (4, gap)] {
                            let gutter = width * plan[1] * f64::from(costs[i]);
                            let expected =
                                (0..count).all(|p| p == owner || own + gutter < paths[p * n + i]);
                            assert_eq!(usize::from((out[i] >> shift) & 15) == owner + 1, expected);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn strict_comparison_preserves_ties_unreachable_cells_and_disconnected_plans() {
        assert_eq!(encode(2, 3., 3., 0.), 0);
        assert_eq!(encode(2, 3., 4., 1.), 2);
        assert_eq!(encode(2, 3., 4., 0.5), 34);
        assert_eq!(encode(2, f64::INFINITY, f64::INFINITY, 1.), UNREACHABLE);
        let crop = Rect {
            x: 0,
            y: 0,
            w: 7,
            h: 1,
        };
        let mut out = [0; 7];
        let mask = [1, 1, 1, 0, 1, 1, 1];
        let plan = [1., 1., 0., 0., 0., 2., 1., 4., 0., 2., 1.];
        assert_eq!(assign(crop, &mask, 1., &plan, &mut out), Some(0));
        assert_eq!(assign(crop, &mask, -1., &plan, &mut out), None);
        assert_eq!(assign(crop, &mask, 1., &plan[..10], &mut out), None);
        assert_eq!(assign(crop, &mask, 0., &plan, &mut out[1..]), None);
    }

    #[test]
    fn classification_rejects_invalid_records_before_touching_destination() {
        let plan = [
            0., 0., 2., 1., 1., 0.78, 0.55, 1.8, 1.5, 4., 1., 1., 1., 0., 0., 1., 1., 1., 1., 3.,
            1., 1., 1.,
        ];
        let mut out = [36; 4];
        for invalid in [3, 0x10, 0x12, 0x21, 0x90] {
            assert_eq!(
                claimed_pixels(4, &[1; 4], &[0, 0], &plan, &[invalid; 4], &mut out),
                None
            );
            assert_eq!(out, [36; 4]);
        }
        assert_eq!(
            claimed_pixels(4, &[1; 4], &[0, 0], &plan, &[0x11, 1, 0, 0x22], &mut out),
            Some(1)
        );
        assert_eq!(out, [1, 0, 0, 0]);
    }
}
