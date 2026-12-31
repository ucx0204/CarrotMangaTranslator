//! Page masks use a different distance convention from lettering. Nonzero
//! pixels are seeds right up to the edge, including single-row images.

const DIAGONAL: f64 = std::f64::consts::SQRT_2;

// The original stores a binary64 minimum in a Float32Array after *each*
// pixel. Using 1.4142135f32 here changes the halo on long diagonals.
#[inline]
fn distance(here: f32, side: f32, diagonal: f32) -> f32 {
    here.min(side + 1.0)
        .min((f64::from(diagonal) + DIAGONAL) as f32)
}

pub(crate) fn distances(mask: &[u8], width: usize) -> Option<Vec<f32>> {
    let mut out = Vec::new();
    out.try_reserve_exact(mask.len()).ok()?;
    out.resize(mask.len(), 0.);
    mask_distances(mask, width, &mut out).then_some(out)
}

fn first_row(row: &mut [f32], reverse: bool) {
    if reverse {
        for x in (0..row.len() - 1).rev() {
            row[x] = row[x].min(row[x + 1] + 1.0);
        }
    } else {
        for x in 1..row.len() {
            row[x] = row[x].min(row[x - 1] + 1.0);
        }
    }
}

fn sweep(row: &mut [f32], edge: &[f32], reverse: bool) {
    let end = row.len() - 1;
    if end == 0 {
        row[0] = row[0].min(edge[0] + 1.0);
    } else if reverse {
        let mut right = distance(row[end], edge[end], edge[end - 1]);
        row[end] = right;
        for (value, neighbors) in row[1..end].iter_mut().zip(edge.windows(3)).rev() {
            right = distance(
                *value,
                right.min(neighbors[1]),
                neighbors[0].min(neighbors[2]),
            );
            *value = right;
        }
        row[0] = distance(row[0], right.min(edge[0]), edge[1]);
    } else {
        let mut left = distance(row[0], edge[0], edge[1]);
        row[0] = left;
        for (value, neighbors) in row[1..end].iter_mut().zip(edge.windows(3)) {
            left = distance(
                *value,
                left.min(neighbors[1]),
                neighbors[0].min(neighbors[2]),
            );
            *value = left;
        }
        row[end] = distance(row[end], left.min(edge[end]), edge[end - 1]);
    }
}

/// Two-pass chamfer transform used for composing erased paper and outlines.
pub fn mask_distances(mask: &[u8], width: usize, out: &mut [f32]) -> bool {
    if width == 0 || mask.is_empty() || mask.len() != out.len() || !mask.len().is_multiple_of(width)
    {
        return false;
    }
    let height = mask.len() / width;
    let far = (width + height + 1) as f32;
    for (&bit, value) in mask.iter().zip(out.iter_mut()) {
        *value = if bit == 0 { far } else { 0.0 };
    }
    first_row(&mut out[..width], false);
    for y in 1..height {
        let (prefix, suffix) = out.split_at_mut(y * width);
        sweep(&mut suffix[..width], &prefix[prefix.len() - width..], false);
    }
    first_row(&mut out[(height - 1) * width..], true);
    for y in (1..height).rev() {
        let (prefix, suffix) = out.split_at_mut(y * width);
        sweep(&mut prefix[(y - 1) * width..], &suffix[..width], true);
    }
    true
}

/// Balloon fitting measures clearance *inside* the ink. Every pixel of
/// the outer ring counts as boundary, even if the mask covers the page.
pub fn boundary_distances(mask: &[u8], width: usize, out: &mut [f32]) -> bool {
    if width == 0 || mask.is_empty() || out.len() != mask.len() || !mask.len().is_multiple_of(width)
    {
        return false;
    }
    let height = mask.len() / width;
    if width < 3 || height < 3 {
        out.fill(0.);
        return true;
    }
    let far = (width + height) as f32;
    out[..width].fill(0.);
    out[(height - 1) * width..].fill(0.);
    for y in 1..height - 1 {
        let (prefix, tail) = out.split_at_mut(y * width);
        let row = &mut tail[..width];
        for (d, &v) in row.iter_mut().zip(&mask[y * width..]) {
            *d = if v == 0 { 0. } else { far };
        }
        row[0] = 0.;
        row[width - 1] = 0.;
        sweep(row, &prefix[prefix.len() - width..], false);
    }
    for y in (1..height - 1).rev() {
        let (prefix, tail) = out.split_at_mut((y + 1) * width);
        sweep(&mut prefix[y * width..], &tail[..width], true);
    }
    true
}

const MAX_RADIUS: usize = 64;

/// A horizontal run sweeps one interval on every row of the disk. Use
/// integer square roots so the exact boundary is included on all hosts.
pub fn dilate_disk(mask: &[u8], width: usize, radius: usize, out: &mut [u8]) -> bool {
    if width == 0
        || mask.len() != out.len()
        || !mask.len().is_multiple_of(width)
        || !(1..=MAX_RADIUS).contains(&radius)
    {
        return false;
    }
    let height = mask.len() / width;
    let mut reach = [0; MAX_RADIUS + 1];
    for (dy, r) in reach[..=radius].iter_mut().enumerate() {
        *r = (radius * radius - dy * dy).isqrt();
    }
    out.fill(0);
    for (y, row) in mask.chunks_exact(width).enumerate() {
        let mut x = 0;
        while x < width {
            if row[x] == 0 {
                x += 1;
                continue;
            }
            let left = x;
            while x < width && row[x] != 0 {
                x += 1;
            }
            for dest in y.saturating_sub(radius)..height.min(y + radius + 1) {
                let sweep = reach[dest.abs_diff(y)];
                let start = dest * width;
                out[start + left.saturating_sub(sweep)..start + width.min(x + sweep)].fill(1);
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    // Independent reference with clipped neighbors and per-pixel rounding.
    fn reference(mask: &[u8], w: usize) -> Vec<f32> {
        let h = mask.len() / w;
        let mut dst: Vec<_> = mask
            .iter()
            .map(|&n| if n == 0 { (w + h + 1) as f32 } else { 0.0 })
            .collect();
        for step in [-1i32, 1] {
            for i in 0..mask.len() {
                let index = if step < 0 { i } else { mask.len() - 1 - i };
                let (x, y) = ((index % w) as i32, (index / w) as i32);
                let mut best = dst[index] as f64;
                for (dx, dy, cost) in [
                    (step, 0, 1.0),
                    (0, step, 1.0),
                    (-step, step, DIAGONAL),
                    (step, step, DIAGONAL),
                ] {
                    let (xx, yy) = ((x + dx) as usize, (y + dy) as usize);
                    if xx < w && yy < h {
                        best = best.min(f64::from(dst[yy * w + xx]) + cost);
                    }
                }
                dst[index] = best as f32;
            }
        }
        dst
    }

    #[test]
    fn diagonal_rounding_and_skinny_crops() {
        for (w, h) in [
            (1, 1),
            (1, 113),
            (47, 1),
            (2, 3),
            (3, 6),
            (11, 7),
            (81, 91),
            (513, 190),
        ] {
            let mut mask = vec![0; w * h];
            let mut dst = vec![17.0; mask.len()];
            for i in [w * h, 0, w * h - 1, w * h / 2, w - 1] {
                if i < mask.len() {
                    mask[i] = 199;
                }
                assert!(mask_distances(&mask, w, &mut dst));
                assert_eq!(dst, reference(&mask, w));
            }
        }
        let mut dst = [2.0; 5];
        assert!(!mask_distances(&[1, 2], 1, &mut dst));
        assert!(!mask_distances(&[0; 5], 2, &mut dst));
        assert!(!mask_distances(&[], 1, &mut []));
        assert_eq!(dst, [2.0; 5]);
    }

    #[test]
    fn exact_disk_on_nonbinary_ink() {
        let w = 25;
        let mut mask = [0; 325];
        for i in [0, 24, 33, 34, 35, 37, 76, 141, 142, 150, 280, 324] {
            mask[i] = 184;
        }
        let mut dst = [8; 325];
        for r in [1, 2, 3, 5, 13, 24, 64] {
            assert!(dilate_disk(&mask, w, r, &mut dst));
            for (i, &bit) in dst.iter().enumerate() {
                let touched = mask.iter().enumerate().any(|(j, &b)| {
                    b != 0
                        && (i % w).abs_diff(j % w).pow(2) + (i / w).abs_diff(j / w).pow(2) <= r * r
                });
                assert_eq!(bit, u8::from(touched));
            }
        }
        assert!(!dilate_disk(&mask, w, 0, &mut dst));
        assert!(!dilate_disk(&mask, w, 65, &mut dst));
        assert!(!dilate_disk(&mask, w - 1, 2, &mut dst));
    }
}
