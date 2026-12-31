//! Intersections in page coordinates, with storage local to each window.
//! All edges are half open. Never flatten two rows into a single run.
use std::ops::Range;

mod solid;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Rect {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}

impl Rect {
    pub(crate) fn read(words: &[u32]) -> Option<Self> {
        let &[x, y, w, h] = words.get(..4)? else {
            return None;
        };
        let rect = Self {
            x: x as usize,
            y: y as usize,
            w: w as usize,
            h: h as usize,
        };
        rect.pixels()?;
        Some(rect)
    }
    pub(crate) fn pixels(self) -> Option<usize> {
        if self.w == 0 || self.h == 0 {
            return None;
        }
        self.x.checked_add(self.w)?;
        self.y.checked_add(self.h)?;
        self.w.checked_mul(self.h)
    }
    pub(crate) fn inside(self, width: usize, height: usize) -> bool {
        self.pixels().is_some() && self.x + self.w <= width && self.y + self.h <= height
    }
    pub(crate) fn rows(self) -> Range<usize> {
        self.y..self.y + self.h
    }

    pub(crate) fn row(self, y: usize, section: Self) -> Range<usize> {
        let start = (y - self.y) * self.w + (section.x - self.x);
        start..start + section.w
    }

    pub(crate) fn intersection(self, b: Self) -> Option<Self> {
        let x = self.x.max(b.x);
        let y = self.y.max(b.y);
        let right = (self.x + self.w).min(b.x + b.w);
        let bottom = (self.y + self.h).min(b.y + b.h);
        if right <= x || bottom <= y {
            return None;
        }
        Some(Self {
            x,
            y,
            w: right - x,
            h: bottom - y,
        })
    }
}

/// Project source ink onto an existing mask. Ink is normalized to one.
/// A zero in the source never clears another instance in the destination.
pub fn project_mask(source: &[u8], bounds: Rect, target: Rect, dest: &mut [u8]) -> bool {
    if bounds.pixels() != Some(source.len()) || target.pixels() != Some(dest.len()) {
        return false;
    }
    let Some(crop) = bounds.intersection(target) else {
        return true;
    };
    for y in crop.rows() {
        let input = &source[bounds.row(y, crop)];
        let output = &mut dest[target.row(y, crop)];
        // Express this as a byte selection. Branching around the store
        // prevents packed comparisons when a mask mixes paper and ink.
        for (&b, v) in input.iter().zip(output) {
            *v = if b != 0 { 1 } else { *v };
        }
    }
    true
}

/// Find the tight extent of all non-zero bytes within a page crop.
/// None indicates malformed input. Some(None) is an empty crop.
pub fn mask_bounds(source: &[u8], width: usize, crop: Rect) -> Option<Option<Rect>> {
    // Reverse the byte order for a right-edge search so the first nonzero byte
    // in either direction is counted from the low bits. Never read across a row.
    #[inline]
    fn blank_span<const BACK: bool>(row: &[u8]) -> usize {
        let mut n = 0;
        while n + 8 <= row.len() {
            let value = if BACK {
                let end = row.len() - n;
                u64::from_be_bytes(row[end - 8..end].try_into().unwrap())
            } else {
                u64::from_le_bytes(row[n..n + 8].try_into().unwrap())
            };
            if value != 0 {
                return n + value.trailing_zeros() as usize / 8;
            }
            n += 8;
        }
        while n < row.len() && row[if BACK { row.len() - n - 1 } else { n }] == 0 {
            n += 1;
        }
        n
    }
    if width == 0
        || !source.len().is_multiple_of(width)
        || !crop.inside(width, source.len() / width)
    {
        return None;
    }
    let w = crop.w;
    let line = |y: usize| {
        let start = y * width + crop.x;
        &source[start..start + w]
    };
    // Locate the end rows once. Interior rows need inspection only
    // where they could still move the left or right edge.
    let active = |&y: &usize| line(y).iter().fold(0u8, |a, &v| a | v) != 0;
    let Some(top) = crop.rows().find(active) else {
        return Some(None);
    };
    let bottom = (top..crop.y + crop.h).rfind(active)? + 1;
    let mut left = w;
    let mut right = 0;
    for y in top..bottom {
        let row = line(y);
        left = blank_span::<false>(&row[..left]);
        right = row.len() - blank_span::<true>(&row[right..]);
        if left == 0 && right == w {
            break;
        }
    }
    Some(Some(Rect {
        x: crop.x + left,
        y: top,
        w: right - left,
        h: bottom - top,
    }))
}

pub(crate) fn selected_bounds(
    source: &[u8],
    width: usize,
    crop: Rect,
    include: impl Fn(&u8) -> bool,
) -> Option<Option<Rect>> {
    if width == 0
        || !source.len().is_multiple_of(width)
        || !crop.inside(width, source.len() / width)
    {
        return None;
    }
    let mut left = crop.w;
    let mut right = 0;
    let mut top = crop.y + crop.h;
    let mut bottom = 0;
    for y in crop.rows() {
        let start = y * width + crop.x;
        let row = &source[start..start + crop.w];
        let Some(x) = row.iter().position(&include) else {
            continue;
        };
        left = left.min(x);
        if let Some(end) = row[right..].iter().rposition(&include) {
            right += end + 1;
        }
        top = top.min(y);
        bottom = y + 1;
    }
    if right == 0 {
        return Some(None);
    }
    Some(Some(Rect {
        x: crop.x + left,
        y: top,
        w: right - left,
        h: bottom - top,
    }))
}

#[derive(Clone, Copy)]
pub(crate) struct Interpolation {
    pub(crate) before: usize,
    pub(crate) after: usize,
    pub(crate) fraction: f64,
}

impl Interpolation {
    // Match the reference at -0.5: clamp the integer index, keep the
    // fraction relative to the original floor, then choose its neighbour.
    pub(crate) fn at(value: f64, size: usize) -> Self {
        let floor = value.floor();
        let before = (floor as usize).min(size - 1);
        let after = (before + 1).min(size - 1);
        Self {
            before,
            after,
            fraction: (value - floor).clamp(0., 1.),
        }
    }
    pub(crate) fn sample(self, row: &[f32]) -> f64 {
        f64::from(row[self.before]) * (1. - self.fraction)
            + f64::from(row[self.after]) * self.fraction
    }

    fn positive_at(self, above: &[f32], below: &[f32], fraction: f64) -> bool {
        self.sample(above) * (1. - fraction) + self.sample(below) * fraction > 0.
    }
}

/// Coordinates for foreground rows retained from a larger detector grid.
/// The grid may cover the full page or just a vertical strip of a webtoon.
#[derive(Clone, Copy)]
pub struct InstanceGrid {
    pub page_width: usize,
    pub page_height: usize,
    pub columns: usize,
    pub rows: usize,
    pub first: usize,
    pub strip_y: usize,
    pub strip_height: usize,
}

impl InstanceGrid {
    pub(crate) fn read(words: &[u32]) -> Option<Self> {
        let &[width, height, columns, rows, first, y, h] = words else {
            return None;
        };
        Some(Self {
            page_width: width as usize,
            page_height: height as usize,
            columns: columns as usize,
            rows: rows as usize,
            first: first as usize,
            strip_y: y as usize,
            strip_height: h as usize,
        })
    }

    fn height(self, logits: &[f32]) -> Option<usize> {
        if self.columns == 0
            || logits.is_empty()
            || !logits.len().is_multiple_of(self.columns)
            || self.strip_height == 0
            || self.strip_y.checked_add(self.strip_height)? > self.page_height
        {
            return None;
        }
        let height = logits.len() / self.columns;
        (self.first.checked_add(height)? <= self.rows).then_some(height)
    }

    fn column(self, x: usize) -> Interpolation {
        let pos = (x as f64 + 0.5) / self.page_width as f64 * self.columns as f64 - 0.5;
        Interpolation::at(pos, self.columns)
    }
    fn row(self, y: usize, height: usize) -> Option<Interpolation> {
        let pos = (y as f64 + 0.5 - self.strip_y as f64) / self.strip_height as f64
            * self.rows as f64
            - 0.5
            - self.first as f64;
        (pos >= -0.5 && pos < height as f64 - 0.5).then(|| Interpolation::at(pos, height))
    }
}

// Upsampling repeats each horizontally interpolated detector row in
// several adjacent output rows. The two source indices either coincide
// at an edge or differ by exactly one, so two alternating slots suffice.
pub(crate) struct InstanceRows {
    tags: [usize; 2],
    values: Vec<f64>,
}

impl InstanceRows {
    pub(crate) fn new(width: usize) -> Option<Self> {
        let mut values = Vec::new();
        values.try_reserve_exact(2 * width).ok()?;
        values.resize(2 * width, 0.);
        Some(Self {
            tags: [usize::MAX; 2],
            values,
        })
    }

    pub(crate) fn sample(
        &mut self,
        row: Interpolation,
        fill: impl Fn(usize, &mut [f64]),
    ) -> (&[f64], &[f64]) {
        let w = self.values.len() / 2;
        let offset = |i: usize| (i % 2) * w;
        for i in [row.before, row.after] {
            if self.tags[i % 2] != i {
                self.tags[i % 2] = i;
                fill(i, &mut self.values[offset(i)..][..w]);
            }
        }
        (
            &self.values[offset(row.before)..][..w],
            &self.values[offset(row.after)..][..w],
        )
    }

    fn paint<const ADD: bool>(
        &mut self,
        logits: &[f32],
        stride: usize,
        row: Interpolation,
        columns: &[Interpolation],
        target: &mut [u8],
    ) -> bool {
        let (above, below) = self.sample(row, |i, line| {
            let source = &logits[i * stride..][..stride];
            for (v, &col) in line.iter_mut().zip(columns) {
                *v = col.sample(source);
            }
        });
        let t = row.fraction;
        let mut found = false;
        for ((dst, &x), &y) in target.iter_mut().zip(above).zip(below) {
            let hit = x * (1. - t) + y * t > 0.;
            found |= hit;
            // Reprojection adds pixels to a possibly occupied output.
            *dst = if ADD && !hit { *dst } else { u8::from(hit) };
        }
        found
    }
}

/// Bilinear threshold on the detector grid at native pixel centres. The
/// selected source rectangle clips the mask even when the instance spans
/// multiple balloons. An empty match is a successful, unchanged output.
pub fn rasterize_instance(
    logits: &[f32],
    grid: InstanceGrid,
    bounds: Rect,
    clip: Rect,
    output: &mut [u8],
) -> Option<bool> {
    project_instance::<true>(logits, grid, bounds, clip, &[], output)
}

/// A layout mask replaces a complete private crop. The other callers
/// union their selection into an existing window and retain every old hit.
pub(crate) fn threshold_instance(
    logits: &[f32],
    grid: InstanceGrid,
    crop: Rect,
    output: &mut [u8],
) -> Option<bool> {
    project_instance::<false>(logits, grid, crop, crop, &[], output)
}

// Extra words describe the full grid width and the retained tile's first
// column. Derive both neighbours before shifting them to tile coordinates.
// This preserves JS's unusual left edge (the first two samples, not 0,0).
fn sample_columns(grid: InstanceGrid, region: Rect, tile: &[u32]) -> Option<Vec<Interpolation>> {
    let mut columns = Vec::new();
    columns.try_reserve_exact(region.w).ok()?;
    let xs = region.x..region.x + region.w;
    if tile.is_empty() {
        columns.extend(xs.map(|x| grid.column(x)));
        return Some(columns);
    }
    let &[width, first] = tile else { return None };
    let first = first as usize;
    let full = InstanceGrid {
        columns: width as usize,
        ..grid
    };
    if first.checked_add(grid.columns)? > full.columns {
        return None;
    }
    for x in xs {
        let mut column = full.column(x);
        column.before = column.before.checked_sub(first)?;
        column.after = column.after.checked_sub(first)?;
        if column.after >= grid.columns {
            return None;
        }
        columns.push(column);
    }
    Some(columns)
}

pub(crate) fn project_instance<const ADD: bool>(
    logits: &[f32],
    grid: InstanceGrid,
    bounds: Rect,
    clip: Rect,
    tile: &[u32],
    output: &mut [u8],
) -> Option<bool> {
    let height = grid.height(logits)?;
    if bounds.pixels()? != output.len()
        || !bounds.inside(grid.page_width, grid.page_height)
        || !clip.inside(grid.page_width, grid.page_height)
        || clip.w > 65535
    {
        return None;
    }
    let Some(region) = bounds.intersection(clip) else {
        return Some(false);
    };
    let columns = sample_columns(grid, region, tile)?;
    let mut cache = if region.w >= 16 && region.h >= 8 && grid.strip_height >= grid.rows {
        InstanceRows::new(region.w)
    } else {
        None
    };
    let mut found = false;
    let mut bands = solid::SolidRows::new();
    for y in region.rows() {
        let target = &mut output[bounds.row(y, region)];
        let Some(row) = grid.row(y, height) else {
            if !ADD {
                target.fill(0);
            }
            continue;
        };
        if !ADD
            && region.w >= 48
            && let Some(hit) = bands.paint(logits, grid.columns, row, &columns, target)
        {
            found |= hit;
            continue;
        }
        if let Some(rows) = &mut cache {
            found |= rows.paint::<ADD>(logits, grid.columns, row, &columns, target);
            continue;
        }
        let above = &logits[row.before * grid.columns..];
        let below = &logits[row.after * grid.columns..];
        for (dst, &col) in target.iter_mut().zip(&columns) {
            let hit = col.positive_at(above, below, row.fraction);
            found |= hit;
            *dst = if ADD && !hit { *dst } else { u8::from(hit) };
        }
    }
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cached_interpolation_preserves_values_and_guards_on_clipped_strips() {
        let bounds = Rect {
            x: 8,
            y: 0,
            w: 91,
            h: 151,
        };
        let clip = Rect {
            x: 11,
            y: 9,
            w: 87,
            h: 140,
        };
        for (columns, rows, first, kept) in [(1, 1, 0, 1), (37, 61, 9, 40), (77, 103, 0, 103)] {
            let grid = InstanceGrid {
                page_width: 102,
                page_height: 151,
                columns,
                rows,
                first,
                strip_y: 11,
                strip_height: 131,
            };
            let logits: Vec<_> = (0..columns * kept)
                .map(|i| match i % 73 {
                    17 => f32::NAN,
                    12 => f32::INFINITY,
                    _ => (i % 13) as f32 - 6.,
                })
                .collect();
            let mut expected = vec![5; bounds.w * bounds.h];
            let mut actual = expected.clone();
            let mut any = false;
            for y in clip.rows() {
                if let Some(v) = grid.row(y, kept) {
                    for x in clip.x..clip.x + clip.w {
                        let u = grid.column(x);
                        let a = u.sample(&logits[v.before * columns..]);
                        let b = u.sample(&logits[v.after * columns..]);
                        if a * (1. - v.fraction) + b * v.fraction > 0. {
                            any = true;
                            expected[y * bounds.w + x - bounds.x] = 1;
                        }
                    }
                }
            }
            assert_eq!(
                rasterize_instance(&logits, grid, bounds, clip, &mut actual),
                Some(any)
            );
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn projection_adds_inside_the_intersection_only() {
        let source = Rect {
            x: 2,
            y: 1,
            w: 4,
            h: 2,
        };
        let target = Rect {
            x: 3,
            y: 0,
            w: 4,
            h: 3,
        };
        let mut data = [7; 12];
        let mask = [255, 0, 7, 0, 0, 1, 1, 0];
        assert!(project_mask(&mask, source, target, &mut data));
        assert_eq!(data, [7, 7, 7, 7, 7, 1, 7, 7, 1, 1, 7, 7]);
        assert!(project_mask(
            &mask,
            source,
            Rect { x: 6, ..target },
            &mut data
        ));
        assert!(!project_mask(
            &mask,
            source,
            Rect {
                x: usize::MAX,
                ..target
            },
            &mut data
        ));
        assert!(!project_mask(&mask, source, target, &mut data[..11]));
        assert_eq!(data, [7, 7, 7, 7, 7, 1, 7, 7, 1, 1, 7, 7]);
    }

    #[test]
    fn projection_respects_existing_intensity_and_clipped_odd_strides() {
        for width in [1, 7, 16, 31, 64, 65, 129, 255, 513] {
            let a = Rect {
                x: 1,
                y: 2,
                w: width + 2,
                h: 3,
            };
            let b = Rect {
                x: 2,
                y: 0,
                w: width,
                h: 6,
            };
            let src: Vec<_> = (0..a.w * a.h)
                .map(|k| if k % 3 == 0 { 0 } else { (k * 187) as u8 })
                .collect();
            let mut result: Vec<_> = (0..b.w * b.h).map(|k| (k * 37) as u8).collect();
            let mut expected = result.clone();
            for y in a.rows() {
                for x in 0..width {
                    if src[(y - 2) * a.w + x + 1] != 0 {
                        expected[y * width + x] = 1;
                    }
                }
            }
            assert!(project_mask(&src, a, b, &mut result));
            assert_eq!(result, expected);
        }
    }

    #[test]
    fn word_scans_match_scalar_extents_at_unaligned_crop_edges() {
        for w in [1, 2, 7, 8, 9, 15, 16, 17, 23, 24, 25, 33, 82, 205] {
            let stride = w + 11;
            let crop = Rect {
                x: 5,
                y: 2,
                w,
                h: 15,
            };
            for case in 0..25 {
                let mut mask = vec![255; stride * 19];
                for y in crop.rows() {
                    let start = y * stride + crop.x;
                    mask[start..start + w].fill(0);
                    if case == 0 || y < 2 + case % 4 || y > 16 - case % 5 {
                        continue;
                    }
                    let i = (y * case + case * 7) % w;
                    mask[start + i] = [1, 2, 16, 127, 128, 224, 255][case % 7];
                    if case % 3 == 0 {
                        mask[start + w - 1 - i] = 3;
                    }
                }
                assert_eq!(
                    mask_bounds(&mask, stride, crop),
                    selected_bounds(&mask, stride, crop, |&v| v != 0),
                    "width {w}, case {case}"
                );
            }
        }
    }

    #[test]
    fn extent_ignores_surrounding_ink_and_keeps_last_row() {
        let mut mask = [0; 48];
        let crop = Rect {
            x: 1,
            y: 2,
            w: 4,
            h: 4,
        };
        mask[0] = 1;
        mask[21] = 1;
        assert_eq!(mask_bounds(&mask, 8, crop), Some(None));
        mask[18] = 15;
        mask[44] = 8;
        assert_eq!(
            mask_bounds(&mask, 8, crop),
            Some(Some(Rect {
                x: 2,
                y: 2,
                w: 3,
                h: 4
            }))
        );
        assert_eq!(mask_bounds(&mask, 7, crop), None);
        assert_eq!(mask_bounds(&mask, 8, Rect { y: 3, ..crop }), None);
    }

    #[test]
    fn discarded_detector_columns_are_never_clamped_to_the_crop_edge() {
        let grid = InstanceGrid {
            page_width: 10,
            page_height: 2,
            columns: 2,
            rows: 1,
            first: 0,
            strip_y: 0,
            strip_height: 2,
        };
        let page = Rect {
            x: 0,
            y: 0,
            w: 10,
            h: 2,
        };
        let clip = Rect {
            x: 3,
            y: 0,
            w: 2,
            h: 2,
        };
        let mut out = [9; 20];
        for tile in [&[5][..], &[5, 2], &[5, 0], &[5, 4], &[0, 0], &[5, 1, 2]] {
            assert_eq!(
                project_instance::<true>(&[-1., 1.], grid, page, clip, tile, &mut out),
                None
            );
            assert_eq!(out, [9; 20]);
        }
        assert_eq!(
            project_instance::<true>(&[-1., 1.], grid, page, clip, &[5, 1], &mut out),
            Some(true)
        );
        let mut before = [9; 20];
        assert_eq!(
            rasterize_instance(
                &[-4., -1., 1., -3., 0.],
                InstanceGrid { columns: 5, ..grid },
                page,
                clip,
                &mut before
            ),
            Some(true)
        );
        assert_eq!(out, before);
    }

    #[test]
    fn sampling_keeps_strip_offsets_clipping_and_existing_ink() {
        let grid = InstanceGrid {
            page_width: 6,
            page_height: 12,
            columns: 3,
            rows: 4,
            first: 1,
            strip_y: 2,
            strip_height: 8,
        };
        let page = Rect {
            x: 0,
            y: 0,
            w: 6,
            h: 12,
        };
        let clip = Rect {
            x: 3,
            y: 0,
            w: 3,
            h: 12,
        };
        let mut output = [0; 72];
        output[0] = 6;
        let logits = [-1., 1., -1., -1., 1., -1.];
        assert_eq!(
            rasterize_instance(&logits, grid, page, clip, &mut output),
            Some(true)
        );
        assert_eq!(output[0], 6);
        assert_eq!(output.iter().filter(|&&v| v == 1).count(), 4);
        for y in 4..8 {
            assert_eq!(output[y * 6 + 3], 1);
        }
        assert_eq!(
            rasterize_instance(&[0.; 6], grid, page, clip, &mut output),
            Some(false)
        );
        assert_eq!(
            rasterize_instance(&logits[1..], grid, page, clip, &mut output),
            None
        );
        assert_eq!(
            rasterize_instance(
                &logits,
                InstanceGrid { first: 3, ..grid },
                page,
                clip,
                &mut output
            ),
            None
        );
    }
}
