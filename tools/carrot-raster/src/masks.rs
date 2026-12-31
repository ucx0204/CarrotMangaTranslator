//! Page masks use a different distance convention from lettering. Nonzero
//! pixels are seeds right up to the edge, including single-row images.

mod disk;
#[cfg(target_arch = "x86_64")]
mod lanes;

const DIAGONAL: f64 = std::f64::consts::SQRT_2;

// The original stores a binary64 minimum in a Float32Array after *each*
// pixel. Using 1.4142135f32 here changes the halo on long diagonals.
/// Seeds and the finite far sentinel are the only inputs. As all operands
/// stay finite and non-negative, ordered minima avoid per-pixel NaN handling.
#[inline]
pub(crate) fn nearer(a: f32, b: f32) -> f32 {
    if a < b { a } else { b }
}

#[inline]
fn distance(here: f32, side: f32, diag: f32) -> f32 {
    nearer(nearer(here, side + 1.), (f64::from(diag) + DIAGONAL) as f32)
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
            row[x] = nearer(row[x], row[x + 1] + 1.0);
        }
    } else {
        for x in 1..row.len() {
            row[x] = nearer(row[x], row[x - 1] + 1.0);
        }
    }
}

// For distances >=8 a run of at most eight unit steps can cross at
// most one exponent boundary. Below 2^22 the remaining integral shifts
// preserve the tie parity after that rounding. Every reachable smaller
// distance is exhaustively covered by the short-path test.
fn sweep(row: &mut [f32], edge: &[f32], reverse: bool, _far: f32) {
    #[cfg(target_arch = "x86_64")]
    if row.len() >= 26 && _far <= (1 << 22) as f32 && is_x86_feature_detected!("avx2") {
        // SAFETY: CPU checked above. Both slices cover one full row.
        unsafe {
            if reverse {
                lanes::sweep::<true>(row, edge);
            } else {
                lanes::sweep::<false>(row, edge);
            }
        }
        return;
    }
    sweep_scalar(row, edge, reverse)
}

fn sweep_scalar(row: &mut [f32], edge: &[f32], reverse: bool) {
    let end = row.len() - 1;
    if end == 0 {
        row[0] = nearer(row[0], edge[0] + 1.0);
    } else if reverse {
        let mut right = distance(row[end], edge[end], edge[end - 1]);
        row[end] = right;
        for (value, neighbors) in row[1..end].iter_mut().zip(edge.windows(3)).rev() {
            let projected = distance(*value, neighbors[1], nearer(neighbors[0], neighbors[2]));
            right = nearer(projected, right + 1.);
            *value = right;
        }
        row[0] = distance(row[0], nearer(right, edge[0]), edge[1]);
    } else {
        let mut left = distance(row[0], edge[0], edge[1]);
        row[0] = left;
        for (value, neighbors) in row[1..end].iter_mut().zip(edge.windows(3)) {
            let projected = distance(*value, neighbors[1], nearer(neighbors[0], neighbors[2]));
            left = nearer(projected, left + 1.);
            *value = left;
        }
        row[end] = distance(row[end], nearer(left, edge[end]), edge[end - 1]);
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
    sweep_field(out, width, far);
    true
}

fn sweep_field(out: &mut [f32], width: usize, far: f32) {
    let height = out.len() / width;
    first_row(&mut out[..width], false);
    for y in 1..height {
        let (prefix, suffix) = out.split_at_mut(y * width);
        sweep(
            &mut suffix[..width],
            &prefix[prefix.len() - width..],
            false,
            far,
        );
    }
    first_row(&mut out[(height - 1) * width..], true);
    for y in (1..height).rev() {
        let (prefix, suffix) = out.split_at_mut(y * width);
        sweep(&mut prefix[(y - 1) * width..], &suffix[..width], true, far);
    }
}

/// A print detector samples only a narrow ring around actual strokes.
/// A path leaving this window already costs at least pad + 1, since
/// every step costs at least one. Within the requested radius retain the
/// same two sweeps, original far value and per-step single precision.
pub(crate) struct DistanceWindow {
    pub bounds: crate::Rect,
    pub data: Vec<f32>,
}

impl DistanceWindow {
    pub(crate) fn around(mask: &[u8], width: usize, pad: usize) -> Option<Self> {
        if width == 0 {
            return None;
        }
        let height = mask.len() / width;
        let frame = crate::Rect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        let ink = crate::mask_bounds(mask, width, frame)??;
        let x = ink.x.saturating_sub(pad);
        let y = ink.y.saturating_sub(pad);
        let bounds = crate::Rect {
            x,
            y,
            w: (ink.x + ink.w).saturating_add(pad).min(width) - x,
            h: (ink.y + ink.h).saturating_add(pad).min(height) - y,
        };
        let far = (width + height + 1) as f32;
        let mut data = Vec::new();
        data.try_reserve_exact(bounds.pixels()?).ok()?;
        for y in bounds.rows() {
            let row = &mask[frame.row(y, bounds)];
            data.extend(row.iter().map(|&v| if v == 0 { far } else { 0. }));
        }
        sweep_field(&mut data, bounds.w, far);
        Some(Self { bounds, data })
    }

    pub(crate) fn row(&self, y: usize, x: usize, w: usize) -> &[f32] {
        let start = (y - self.bounds.y) * self.bounds.w + (x - self.bounds.x);
        &self.data[start..start + w]
    }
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
        sweep(row, &prefix[prefix.len() - width..], false, far);
    }
    for y in (1..height - 1).rev() {
        let (prefix, tail) = out.split_at_mut((y + 1) * width);
        sweep(&mut prefix[y * width..], &tail[..width], true, far);
    }
    true
}

const MAX_RADIUS: usize = 64;

/// Use packed strips for common small lettering disks. For other
/// radii a horizontal run sweeps one interval on every row of the disk.
/// Integer square roots include the exact boundary on all hosts.
pub fn dilate_disk(mask: &[u8], width: usize, radius: usize, out: &mut [u8]) -> bool {
    if width == 0
        || mask.len() != out.len()
        || !mask.len().is_multiple_of(width)
        || !(1..=MAX_RADIUS).contains(&radius)
    {
        return false;
    }
    if disk::paint(mask, width, radius, out) {
        return true;
    }
    let mut reach = [0; MAX_RADIUS + 1];
    for (dy, r) in reach[..=radius].iter_mut().enumerate() {
        *r = (radius * radius - dy * dy).isqrt();
    }
    paint_reach(mask, width, &reach[..=radius], out);
    true
}

// A disk is rounded in Euclidean distance. A print mask uses the eight
// neighbours of the chamfer sweep instead. Only share the scanline painting,
// retaining the separate definitions of each footprint.
fn paint_reach(mask: &[u8], width: usize, reach: &[usize], out: &mut [u8]) {
    let height = mask.len() / width;
    let radius = reach.len() - 1;
    out.fill(0);
    for (y, row) in mask.chunks_exact(width).enumerate() {
        let mut x = 0;
        while x < width {
            if row[x] == 0 {
                // Skip blank paper a word at a time. The final short
                // piece may contain the beginning of the next stroke.
                while x + 8 <= width && row[x..x + 8] == [0; 8] {
                    x += 8;
                }
                while x < width && row[x] == 0 {
                    x += 1;
                }
                if x == width {
                    break;
                }
            }
            let left = x;
            let ink = row[x];
            while x + 8 <= width && row[x..x + 8] == [ink; 8] {
                x += 8;
            }
            // Adjacent bytes with different nonzero values are still
            // part of one interval.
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
}

/// Threshold the chamfer distance without materializing four bytes per
/// pixel. For short paths the minimum cost is |dx-dy| + min(dx,dy)*sqrt(2).
/// If rounding after an individual step can affect inclusion, use the full
/// existing transform. At most 65 costs of magnitude <= 92 give a worst
/// accumulated float32 rounding error below 0.001. Pure axial paths are exact.
pub(crate) fn expand_chamfer(mask: &[u8], width: usize, radius: f64) -> Option<Vec<u8>> {
    let mut out = crate::components::plane(mask.len())?;
    if width == 0 || !mask.len().is_multiple_of(width) || !radius.is_finite() || radius < 0. {
        return None;
    }
    if radius < MAX_RADIUS as f64 + 1.
        && radius < (width + mask.len() / width + 1) as f64
        && let Some(reach) = chamfer_reach(radius)
    {
        paint_reach(mask, width, &reach, &mut out);
        return Some(out);
    }
    for (v, d) in out.iter_mut().zip(distances(mask, width)?) {
        *v = u8::from(f64::from(d) <= radius)
    }
    Some(out)
}

fn chamfer_reach(radius: f64) -> Option<Vec<usize>> {
    let side = radius.floor() as usize;
    let mut reach = Vec::with_capacity(side + 1);
    let mut x = side;
    for y in 0..=side {
        // The horizontal distance decreases monotonically as the row moves
        // away from the center. For each row check both sides of the cutoff.
        loop {
            let cost = x.abs_diff(y) as f64 + x.min(y) as f64 * DIAGONAL;
            if y != 0 && x != 0 && (cost - radius).abs() < 0.001 {
                return None;
            }
            if cost <= radius {
                break;
            }
            x -= 1;
        }
        reach.push(x);
    }
    Some(reach)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn threshold_footprints_match_rounded_diagonal_steps() {
        let w = 147;
        for every in [1, 5, 43, 211, 40000] {
            let mask: Vec<u8> = (0..w * 146)
                .map(|i| u8::from((i * 31 + 7) % every == 0 || i == 73 * w + 72))
                .collect();
            let d = distances(&mask, w).unwrap();
            for radius in [
                0., 1., 1.41, DIAGONAL, 1.5, 2., 4., 5., 9., 11.9, 13.45, 17.65, 24.06, 38., 64.,
                67.,
            ] {
                let got = expand_chamfer(&mask, w, radius).unwrap();
                assert!(
                    got.iter()
                        .zip(&d)
                        .all(|(&bit, &value)| bit == u8::from(f64::from(value) <= radius)),
                    "radius {radius}, {every}"
                );
            }
        }
    }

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
    fn print_windows_keep_the_original_chamfer_in_range() {
        for (w, h) in [(1, 1), (1, 117), (95, 2), (85, 91), (643, 249)] {
            let mut mask = vec![0; w * h];
            assert!(DistanceWindow::around(&mask, w, 18).is_none());
            for seed in [h / 2 * w + w / 2, w * h / 3, 0, w * h - 1] {
                mask[seed] = 194;
                let expected = reference(&mask, w);
                for pad in [1, 13, 14, 18] {
                    let field = DistanceWindow::around(&mask, w, pad).unwrap();
                    assert!(field.data.len() <= mask.len());
                    for (i, &d) in expected.iter().enumerate() {
                        if d <= pad as f32 {
                            let (x, y) = (i % w, i / w);
                            assert!(field.bounds.contains(x, y, 0));
                            assert_eq!(field.row(y, x, 1)[0].to_bits(), d.to_bits());
                        }
                    }
                }
            }
        }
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
