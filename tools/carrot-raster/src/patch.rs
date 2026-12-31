//! Restore a generated local patch to the original page. The region which
//! may be written can be smaller than the generated image. Pixels outside
//! both rectangles can seed the feather when the ownership mask permits.
use crate::{Rect, white_paper::Region};

pub struct Patch<'a, T = &'a [u8]> {
    pub width: usize,
    pub generated: &'a [u8],
    pub bounds: Rect,
    pub write: Rect,
    pub mask: T,
    pub allowed: Option<T>,
    pub feather: usize,
    pub generated_alpha: bool,
}

pub(crate) type LocalPatch<'a> = Patch<'a, Region<'a>>;

impl LocalPatch<'_> {
    fn valid(&self, bytes: usize) -> bool {
        let w = self.width;
        let n = bytes / 4;
        if w == 0
            || w > 65535
            || !n.is_multiple_of(w)
            || n / w > 65535
            || self.feather > 255
            || n.checked_mul(4) != Some(bytes)
            || !self.valid_plane(self.mask, n / w)
            || self
                .allowed
                .is_some_and(|limit| !self.valid_plane(limit, n / w))
        {
            return false;
        }
        let r = self.bounds;
        let b = self.write;
        r.inside(w, n / w)
            && b.inside(w, n / w)
            && b.x >= r.x
            && b.y >= r.y
            && b.x + b.w <= r.x + r.w
            && b.y + b.h <= r.y + r.h
            && r.pixels().and_then(|p| p.checked_mul(4)) == Some(self.generated.len())
    }

    fn valid_plane(&self, plane: Region<'_>, height: usize) -> bool {
        plane.bounds.inside(self.width, height) && plane.bounds.pixels() == Some(plane.data.len())
    }

    fn permits(&self, x: usize, y: usize) -> bool {
        self.allowed.is_none_or(|a| a.contains(x, y))
    }

    fn seed(&self, x: usize, y: usize) -> bool {
        self.mask.contains(x, y) && self.permits(x, y)
    }

    fn paint(&self, bitmap: &mut [u8], x: usize, y: usize, weight: f64) {
        let at = 4 * (y * self.width + x);
        let src = 4 * ((y - self.bounds.y) * self.bounds.w + x - self.bounds.x);
        let from = &self.generated[src..src + 4];
        let tile = &mut bitmap[at..at + 4];
        if weight >= 1. {
            tile.copy_from_slice(from);
            if !self.generated_alpha {
                tile[3] = 255;
            }
            return;
        }
        for (c, channel) in tile.iter_mut().enumerate() {
            let generated = if c == 3 && !self.generated_alpha {
                255
            } else {
                from[c]
            };
            *channel =
                (f64::from(*channel) * (1. - weight) + f64::from(generated) * weight).round() as u8;
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Column {
    above: i32,
    below: i32,
    square: i32,
}

#[derive(Clone, Copy)]
struct Segment {
    column: i32,
    start: i32,
}

// Every column contributes (x - col)^2 + vertical_distance^2. Keep the
// lower envelope from left to right. Integer division is exact even on
// the negative side of a crossing between two seed columns.
fn envelope(columns: &[Column], limit: i32, segments: &mut Vec<Segment>) {
    segments.clear();
    for (i, c) in columns.iter().enumerate() {
        if c.square >= limit {
            continue;
        }
        let x = i as i64;
        let mut start = 0;
        while let Some(last) = segments.last() {
            let q = i64::from(last.column);
            let numerator = (x - q) * (x + q) + i64::from(c.square - columns[q as usize].square);
            let denominator = 2 * (x - q);
            start = (-(-numerator).div_euclid(denominator)) as i32;
            if start > last.start {
                break;
            }
            segments.pop();
        }
        if segments.is_empty() {
            start = 0;
        }
        segments.push(Segment {
            column: i as i32,
            start,
        });
    }
}

struct Nearest {
    left: usize,
    bottom: usize,
    columns: Vec<Column>,
    segments: Vec<Segment>,
}

fn next_seed(patch: &LocalPatch<'_>, x: usize, from: usize, end: usize) -> i32 {
    let b = patch.mask.bounds;
    if x.wrapping_sub(b.x) < b.w {
        for y in from.max(b.y)..end.min(b.y + b.h) {
            if patch.seed(x, y) {
                return y as i32;
            }
        }
    }
    (end + patch.feather) as i32
}

impl Nearest {
    fn prepare(patch: &LocalPatch<'_>) -> Option<Self> {
        // Seeds exactly on the radius have zero weight.
        let halo = patch.feather - 1;
        let write = patch.write;
        let left = write.x.saturating_sub(halo);
        let right = (write.x + write.w + halo).min(patch.width);
        let top = write.y.saturating_sub(halo);
        let bottom = write.y + write.h + halo;
        let mut columns = Vec::new();
        columns.try_reserve_exact(right - left).ok()?;
        let mut segments = Vec::new();
        segments.try_reserve_exact(right - left).ok()?;
        for x in left..right {
            columns.push(Column {
                above: top as i32 - patch.feather as i32,
                below: next_seed(patch, x, top, bottom),
                ..Column::default()
            });
        }
        Some(Self {
            left,
            bottom,
            columns,
            segments,
        })
    }

    fn scan(&mut self, patch: &LocalPatch<'_>, y: usize) {
        let y = y as i32;
        let radius = patch.feather as i32;
        for (i, c) in self.columns.iter_mut().enumerate() {
            while c.below <= y {
                c.above = c.below;
                c.below = next_seed(patch, self.left + i, c.above as usize + 1, self.bottom);
            }
            let d = (y - c.above).min(c.below - y).min(radius);
            c.square = d * d;
        }
        envelope(&self.columns, radius * radius, &mut self.segments);
    }

    fn paint_row(&self, patch: &LocalPatch<'_>, bitmap: &mut [u8], y: usize) {
        if self.segments.is_empty() {
            return;
        }
        let limit = (patch.feather * patch.feather) as i64;
        let mut cursor = 0;
        for x in patch.write.x..patch.write.x + patch.write.w {
            if !patch.permits(x, y) {
                continue;
            }
            let u = (x - self.left) as i32;
            while cursor + 1 < self.segments.len() && self.segments[cursor + 1].start <= u {
                cursor += 1;
            }
            let col = self.segments[cursor].column;
            let square = i64::from(u - col).pow(2) + i64::from(self.columns[col as usize].square);
            if square < limit {
                let alpha = 1. - (square as f64).sqrt() / patch.feather as f64;
                patch.paint(bitmap, x, y, alpha);
            }
        }
    }
}

/// Original bytes are not touched until all bounds are checked and scratch
/// has been reserved. Rows are independent of output colour and alpha.
pub fn blend_patch(bitmap: &mut [u8], patch: Patch<'_>) -> bool {
    let width = patch.width;
    let Some(h) = (bitmap.len() / 4).checked_div(width) else {
        return false;
    };
    let bounds = Rect {
        x: 0,
        y: 0,
        w: width,
        h,
    };
    let plane = |data| Region { bounds, data };
    blend_local(
        bitmap,
        Patch {
            width,
            generated: patch.generated,
            bounds: patch.bounds,
            write: patch.write,
            mask: plane(patch.mask),
            allowed: patch.allowed.map(plane),
            feather: patch.feather,
            generated_alpha: patch.generated_alpha,
        },
    )
}

/// Seeds and the write constraint may both use local storage. Keep distances
/// in page coordinates so adjacent tiles can still influence one another.
pub(crate) fn blend_local(bitmap: &mut [u8], patch: LocalPatch<'_>) -> bool {
    if !patch.valid(bitmap.len()) {
        return false;
    }
    if patch.feather <= 1 {
        let Some(area) = patch.write.intersection(patch.mask.bounds) else {
            return true;
        };
        for y in area.rows() {
            let mask = &patch.mask.data[patch.mask.bounds.row(y, area)];
            for (dx, &on) in mask.iter().enumerate() {
                let x = area.x + dx;
                if on != 0 && patch.permits(x, y) {
                    patch.paint(bitmap, x, y, 1.);
                }
            }
        }
    } else {
        let Some(mut nearest) = Nearest::prepare(&patch) else {
            return false;
        };
        for y in patch.write.rows() {
            nearest.scan(&patch, y);
            nearest.paint_row(&patch, bitmap, y);
        }
    }
    true
}

fn update_vertical(counts: &mut [u32], row: &[u8], add: bool) {
    for (count, &bit) in counts.iter_mut().zip(row) {
        if bit != 0 {
            if add {
                *count += 1;
            } else {
                *count -= 1;
            }
        }
    }
}

/// Separable dilation. Vertical counts of the input slide through the
/// requested rows. Horizontal counts are consumed immediately, avoiding
/// an entire intermediate byte image and a strided pass over its columns.
pub fn dilate_square(mask: &[u8], width: usize, radius: usize, out: &mut [u8]) -> bool {
    if width == 0
        || width > 65535
        || mask.len() != out.len()
        || mask.is_empty()
        || !mask.len().is_multiple_of(width)
        || mask.len() / width > 65535
        || radius > 65535
    {
        return false;
    }
    let height = mask.len() / width;
    let mut counts = vec![0; width];
    let row = |y: usize| &mask[y * width..][..width];
    for y in 0..height.min(radius + 1) {
        update_vertical(&mut counts, row(y), true);
    }
    for (y, line) in out.chunks_exact_mut(width).enumerate() {
        let mut n = counts[..width.min(radius + 1)]
            .iter()
            .filter(|&&v| v != 0)
            .count();
        for (x, bit) in line.iter_mut().enumerate() {
            *bit = u8::from(n > 0);
            if x >= radius {
                n -= usize::from(counts[x - radius] != 0);
            }
            if x + radius + 1 < width {
                n += usize::from(counts[x + radius + 1] != 0);
            }
        }
        if y >= radius {
            update_vertical(&mut counts, row(y - radius), false);
        }
        if y + radius + 1 < height {
            update_vertical(&mut counts, row(y + radius + 1), true);
        }
    }
    true
}

/// Squared Euclidean distance to the closest selected pixel, capped at
/// radius². The truncated field can be kept at two bytes per pixel, and
/// comparisons at integer thresholds never require rounded square roots.
/// Used by the print inspector, where chamfer distance is not equivalent.
pub(crate) fn distance_field(mask: &[u8], width: usize, radius: u8) -> Option<Vec<u16>> {
    crate::ocr::shape(mask.len(), width)?;
    if radius == 0 {
        return None;
    }
    let cap = u16::from(radius);
    let limit = cap * cap;
    let mut field = Vec::new();
    field.try_reserve_exact(mask.len()).ok()?;
    let mut gaps = vec![cap; width];
    for row in mask.chunks_exact(width) {
        for (&bit, run) in row.iter().zip(&mut gaps) {
            *run = if bit != 0 { 0 } else { (*run + 1).min(cap) };
            field.push(*run);
        }
    }
    gaps.fill(cap);
    let mut sites = vec![Column::default(); width];
    let mut segments = Vec::with_capacity(width);
    for row in field.rchunks_exact_mut(width) {
        let mut found = false;
        for ((&above, below), col) in row.iter().zip(&mut gaps).zip(&mut sites) {
            *below = if above == 0 { 0 } else { (*below + 1).min(cap) };
            let d = above.min(*below);
            col.square = i32::from(d * d);
            found |= d < cap;
        }
        if !found {
            row.fill(limit);
            continue;
        }
        envelope(&sites, i32::from(limit), &mut segments);
        // Every active site owns a single contiguous slice of this row.
        // Clip at each end before squaring so a 65k-wide page stays safe.
        row.fill(limit);
        for (i, site) in segments.iter().enumerate() {
            let x = site.column as usize;
            let start = (site.start as usize).max(x.saturating_sub(radius as usize));
            let end = segments
                .get(i + 1)
                .map_or(width, |s| s.start as usize)
                .min(width)
                .min(x + radius as usize);
            if start >= end {
                continue;
            }
            let vertical = sites[x].square;
            for (offset, dest) in row[start..end].iter_mut().enumerate() {
                let d = (offset + start) as i32 - site.column;
                *dest = (d * d + vertical).min(i32::from(limit)) as u16;
            }
        }
    }
    Some(field)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capped_square_distance_agrees_with_nearest_seed() {
        for (w, h) in [(1_usize, 1_usize), (1, 35), (13, 23), (69, 4), (65535, 1)] {
            let mut mask = vec![0; w * h];
            let seeds = [w / 2, w * h / 2, w * h - 1];
            for radius in [7_u8, 21, 255] {
                let r = usize::from(radius);
                assert!(
                    distance_field(&mask, w, radius)
                        .unwrap()
                        .iter()
                        .all(|&d| usize::from(d) == r * r)
                );
                for &i in &seeds {
                    mask[i] = 1;
                }
                let field = distance_field(&mask, w, radius).unwrap();
                for (i, &d) in field.iter().enumerate() {
                    let expected = seeds
                        .iter()
                        .map(|&j| (i % w).abs_diff(j % w).pow(2) + (i / w).abs_diff(j / w).pow(2))
                        .min()
                        .unwrap();
                    assert_eq!(usize::from(d), expected.min(r * r));
                }
                mask.fill(0);
            }
        }
    }
    #[test]
    fn feather_distance_matches_brute_force_on_nonzero_page_origin() {
        let (width, height) = (33, 24);
        let mut mask = vec![0; width * height];
        let mut allowed = vec![1; mask.len()];
        for i in 0..mask.len() {
            if (i * 7 + 31) % 53 < 2 {
                mask[i] = 255;
            }
            if (i * 13 + 11) % 19 < 5 {
                allowed[i] = 0;
            }
        }
        let rect = Rect {
            x: 4,
            y: 3,
            w: 24,
            h: 19,
        };
        let write = Rect {
            x: 6,
            y: 3,
            w: 20,
            h: 17,
        };
        let generated = vec![197; 4 * rect.w * rect.h];
        for radius in [0usize, 1, 2, 3, 5, 7, 48, 255] {
            let mut bitmap = vec![36; 4 * mask.len()];
            let patch: Patch<'_> = Patch {
                width,
                generated: &generated,
                bounds: rect,
                write,
                mask: &mask,
                allowed: Some(&allowed),
                feather: radius,
                generated_alpha: false,
            };
            assert!(blend_patch(&mut bitmap, patch));
            for (i, pixel) in bitmap.as_chunks::<4>().0.iter().enumerate() {
                let (x, y) = (i % width, i / width);
                if !write.rows().contains(&y)
                    || x < write.x
                    || x >= write.x + write.w
                    || allowed[i] == 0
                {
                    assert_eq!(*pixel, [36; 4]);
                    continue;
                }
                let d2 = (0..mask.len())
                    .filter(|&p| mask[p] != 0 && allowed[p] != 0)
                    .map(|p| (p % width).abs_diff(x).pow(2) + (p / width).abs_diff(y).pow(2))
                    .min()
                    .unwrap();
                let a = (1. - (d2 as f64).sqrt() / radius.max(1) as f64).max(0.);
                let f = |v: f64| (36. * (1. - a) + v * a).round() as u8;
                assert_eq!(*pixel, [f(197.), f(197.), f(197.), f(255.)]);
            }
        }
    }

    #[test]
    fn square_preserves_edges_and_works_on_one_column() {
        let input = [0, 0, 255, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        for width in [1, 2, 3, 4, 6, 12] {
            for r in [0, 1, 2, 9, 65] {
                let mut out = [19; 12];
                assert!(dilate_square(&input, width, r, &mut out));
                for (i, v) in out.iter().enumerate() {
                    let near = |p: usize| {
                        (i % width).abs_diff(p % width) <= r && (i / width).abs_diff(p / width) <= r
                    };
                    assert_eq!(*v, u8::from(near(2) || near(5)));
                }
            }
        }
    }
}
