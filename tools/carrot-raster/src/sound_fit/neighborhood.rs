//! Count core pixels farther from the opposite stroke than the permitted
//! chamfer distance. All distances here are integer twelfths of a pixel.
use crate::sound_contour::depth;

// When the two masks agree at a point, both opacity seeds are within
// tolerance. Query just the exceptions, bounding work by the cost of
// raster sweeps for a badly misregistered model.
fn nearby(src: &[u8], w: usize, i: usize, limit: usize, budget: &mut usize) -> Option<bool> {
    let y = i / w;
    let x = i % w;
    let h = src.len() / w;
    // The cost of a shortest chamfer path is 12 * max(dx,dy) +
    // 5 * min(dx,dy), plus the same opacity seed as ink_distances.
    for dy in 0..=limit / 12 {
        let reach = if dy * 17 <= limit {
            (limit - 5 * dy) / 12
        } else {
            (limit - 12 * dy) / 5
        };
        let start = x.saturating_sub(reach);
        let end = (x + reach + 1).min(w);
        *budget = budget.checked_sub((end - start) * 2)?;
        let check = |row: usize| {
            src[row * w + start..row * w + end]
                .iter()
                .enumerate()
                .any(|(k, &v)| {
                    if v < 48 {
                        return false;
                    }
                    let dx = (start + k).abs_diff(x);
                    12 * dx.max(dy) + 5 * dx.min(dy) + usize::from(crate::SEEDS[v as usize])
                        <= limit
                })
        };
        if (dy <= y && check(y - dy)) || (dy != 0 && y + dy < h && check(y + dy)) {
            return Some(true);
        }
    }
    Some(false)
}

fn sparse(mask: &[u8], model: &[u8], w: usize, limit: usize) -> Option<(i32, i32)> {
    // The swept field leaves the four borders unmodified, so only
    // interior seeds can use the unconstrained shortest-path formula.
    let clear = |src: &[u8]| {
        src[..w]
            .iter()
            .chain(&src[src.len() - w..])
            .all(|&v| v < 48)
            && src.chunks_exact(w).all(|r| r[0].max(r[w - 1]) < 48)
    };
    if limit >= usize::from(crate::OUTSIDE) || !clear(mask) || !clear(model) {
        return None;
    }
    let (mut missing, mut added) = (0, 0);
    // Cap candidate reads at the pixel visits of two complete maps
    // (seed, forward and reverse). Large residuals use the dense maps.
    let mut budget = mask.len() * 6;
    let mut check = |i: usize| {
        let a = mask[i];
        let b = model[i];
        if a >= 128 && b < 48 {
            missing += i32::from(!nearby(model, w, i, limit, &mut budget)?);
        }
        if b >= 128 && a < 48 {
            added += i32::from(!nearby(mask, w, i, limit, &mut budget)?);
        }
        Some(())
    };
    // Only pairs whose high bits differ can be unmatched.
    let (blocks, tail) = mask.as_chunks::<8>();
    for (j, (&a, &b)) in blocks.iter().zip(model.as_chunks::<8>().0).enumerate() {
        let mut bits = (u64::from_le_bytes(a) ^ u64::from_le_bytes(b)) & 0x8080_8080_8080_8080;
        while bits != 0 {
            check(8 * j + bits.trailing_zeros() as usize / 8)?;
            bits &= bits - 1;
        }
    }
    for i in mask.len() - tail.len()..mask.len() {
        check(i)?;
    }
    Some((missing, added))
}

fn dense(mask: &[u8], model: &[u8], w: usize, limit: usize) -> Option<(i32, i32)> {
    let mut d = depth(model, w, false)?;
    let count = |plane: &[u8], d: &[u16]| {
        plane
            .iter()
            .zip(d)
            .map(|(&a, &v)| i32::from(a >= 128 && usize::from(v) > limit))
            .sum::<i32>()
    };
    let missing = count(mask, &d);
    if !crate::ink_distances(mask, w, false, &mut d) {
        return None;
    }
    Some((missing, count(model, &d)))
}

pub(super) fn unmatched(mask: &[u8], model: &[u8], w: usize, limit: usize) -> Option<(i32, i32)> {
    sparse(mask, model, w, limit).or_else(|| dense(mask, model, w, limit))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weighted_neighbors_match_sweeps_through_the_cutoff() {
        let (w, h) = (47, 41);
        let mut mask = vec![0; w * h];
        for (i, v) in [
            (w + 2, 48),
            (w * 11 + 32, 159),
            (w * 31 + 21, 255),
            (w * (h - 1) - 2, 205),
        ] {
            mask[i] = v;
        }
        let depth = depth(&mask, w, false).unwrap();
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let i = y * w + x;
                if mask[i] >= 48 {
                    continue;
                }
                let d = usize::from(depth[i]);
                for limit in [22, d.saturating_sub(1), d, d + 1] {
                    let mut budget = usize::MAX;
                    assert_eq!(
                        nearby(&mask, w, i, limit, &mut budget),
                        Some(d <= limit),
                        "{i}, {limit}"
                    );
                }
            }
        }
    }

    #[test]
    fn packed_disagreements_and_dense_fallback_preserve_both_counts() {
        let (w, h) = (67, 61);
        let mut a = vec![0; w * h];
        let mut b = a.clone();
        for i in 1..=90 {
            let p = (1 + (i * 17) % (h - 2)) * w + 1 + (i * 19) % (w - 3);
            a[p] = [255, 127, 128, 48, 47][i % 5];
            b[p + 1] = [49, 129, 0, 46, 200][i % 5];
        }
        for l in [22, 33, 47, 89] {
            assert_eq!(sparse(&a, &b, w, l), dense(&a, &b, w, l));
            assert!(sparse(&a, &b, w, l).is_some());
        }
        a[0] = 48;
        assert!(sparse(&a, &b, w, 70).is_none());
        a[0] = 0;
        b.fill(0);
        for row in a[w..(h - 1) * w].chunks_exact_mut(w) {
            row[1..w - 1].fill(128);
        }
        assert!(sparse(&a, &b, w, 240).is_none());
        assert_eq!(
            unmatched(&a, &b, w, 240),
            Some((((w - 2) * (h - 2)) as i32, 0))
        );
    }
}
