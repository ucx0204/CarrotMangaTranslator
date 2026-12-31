//! Keep only the active area of a shared balloon and one background
//! pixel around it. The one-cell rim gives the chamfer sweeps the same
//! zero-valued neighbours as the original full grid. At true page edges
//! the original zero-distance boundary condition still applies.
use super::grid::{Grid, Mask};
use crate::{
    Partition, Rect,
    components::plane,
    ownership::{ownership_values, partition_window},
};

pub(crate) fn local_mask(
    width: usize,
    packed: &[u8],
    frame: &[u32],
    stats: &[f64],
) -> Option<(Rect, Vec<u8>)> {
    let (&[height, first, rows], crop) = frame.split_first_chunk()?;
    if crop.len() != 4 || stats.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let (height, first, rows) = (height as usize, first as usize, rows as usize);
    if first.checked_add(height)? > rows || width.checked_mul(rows)? > 1_000_000 {
        return None;
    }
    let grid = Grid::new(width, height)?;
    let mask = Mask::read(grid, packed, stats)?;
    let window = Rect::read(crop)?;
    let left = mask.rect.x.saturating_sub(1);
    let top = (first + mask.rect.y).saturating_sub(1);
    if mask.area == 0
        || window.x != left
        || window.y != top
        || window.w != width.min(mask.rect.x + mask.rect.w + 1) - left
        || window.h != rows.min(first + mask.rect.y + mask.rect.h + 1) - top
    {
        return None;
    }
    let mut binary = plane(window.pixels()?)?;
    mask.points(|x, y| binary[(first + y - top) * window.w + (x - left)] = 1);
    Some((window, binary))
}

pub fn owner_field(
    width: usize,
    packed: &[u8],
    frame: &[u32],
    stats: &[f64],
    plan: &[f64],
    costs: &mut [f32],
    distances: &mut [f64],
) -> Option<usize> {
    let (crop, binary) = local_mask(width, packed, frame, stats)?;
    ownership_values(&binary, crop.w, [crop.x, crop.y], plan, costs, distances).map(usize::from)
}

pub fn owner_clip(
    width: usize,
    source: &[u8],
    origin: &[u32],
    parameters: &[f64],
    costs: &[f32],
    fields: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let &[x, y] = origin else { return None };
    if costs.is_empty() || fields.is_empty() || x > 1_000_000 || y > 1_000_000 {
        return None;
    }
    let part = Partition {
        source,
        width,
        parameters,
        costs,
        fields,
    };
    partition_window(part, [x as usize, y as usize], out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ownership_field, reading_layout::grid::reading_mask};

    #[test]
    fn compact_strip_and_full_grid_have_identical_costs_and_routes() {
        const WIDTH: usize = 113;
        const KEPT: usize = 74;
        const ROWS: usize = 178;
        let n = WIDTH * ROWS;
        for first in [0, 39, ROWS - KEPT] {
            let mut logits = vec![-1.; n];
            for y in first..first + KEPT {
                let index = y * WIDTH;
                logits[index + 17..index + 86].fill(2.);
                if y % 3 == 2 {
                    logits[index + 58] = 0.;
                }
            }
            let mut packed = vec![0; WIDTH.div_ceil(8) * KEPT];
            let mut stats = [0.; 7];
            let part = &logits[first * WIDTH..(first + KEPT) * WIDTH];
            assert_eq!(
                reading_mask(WIDTH, part, &[0.], &mut [0], &mut packed, &mut stats),
                Some(1)
            );
            let sx = WIDTH as f64 / 593.;
            let sy = ROWS as f64 / 729.;
            let origin = 2167.5;
            let top = origin + (first as f64 + 18.25) / sy;
            let plan = [
                sx,
                sy,
                origin,
                125.,
                top,
                51.,
                85.,
                319.5,
                top + 3.,
                35.25,
                81.,
            ];
            let mut full_costs = vec![0.; n];
            let mut full_distances = vec![0.; 2 * n];
            assert_eq!(
                ownership_field(&logits, WIDTH, &plan, &mut full_costs, &mut full_distances),
                Some(true)
            );
            let y0 = first.saturating_sub(1);
            let height = ROWS.min(first + KEPT + 1) - y0;
            let frame = [
                KEPT as u32,
                first as u32,
                ROWS as u32,
                16,
                y0 as u32,
                71,
                height as u32,
            ];
            let cropped = 71 * height;
            let mut costs = vec![0.; cropped];
            let mut paths = vec![0.; 2 * cropped];
            assert_eq!(
                owner_field(
                    WIDTH, &packed, &frame, &stats, &plan, &mut costs, &mut paths
                ),
                Some(1)
            );
            for y in 0..height {
                let src = (y + y0) * WIDTH + 16;
                let dst = y * 71;
                assert_eq!(costs[dst..dst + 71], full_costs[src..src + 71]);
                for owner in 0..2 {
                    let a = owner * cropped + dst;
                    let b = owner * n + src;
                    assert_eq!(paths[a..a + 71], full_distances[b..b + 71]);
                }
            }
            for index in 0..7 {
                let mut bad = frame;
                bad[index] = u32::MAX;
                assert_eq!(local_mask(WIDTH, &packed, &bad, &stats), None);
            }
            assert_eq!(local_mask(WIDTH, &packed[..3], &frame, &stats), None);
        }
    }
}
