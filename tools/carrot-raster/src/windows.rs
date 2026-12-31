//! Intersections in page coordinates, with storage local to each window.
//! All edges are half open. Never flatten two rows into a single run.
use std::ops::Range;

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
        for (&b, v) in input.iter().zip(output) {
            if b != 0 {
                *v = 1;
            }
        }
    }
    true
}

/// Find the tight extent of all non-zero bytes within a page crop.
/// None indicates malformed input. Some(None) is an empty crop.
pub fn mask_bounds(source: &[u8], width: usize, crop: Rect) -> Option<Option<Rect>> {
    selected_bounds(source, width, crop, |&v| v != 0)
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
struct InstanceRows {
    tags: [usize; 2],
    values: Vec<f64>,
}

impl InstanceRows {
    fn new(width: usize) -> Option<Self> {
        let mut values = Vec::new();
        values.try_reserve_exact(2 * width).ok()?;
        values.resize(2 * width, 0.);
        Some(Self {
            tags: [usize::MAX; 2],
            values,
        })
    }

    fn paint(
        &mut self,
        logits: &[f32],
        stride: usize,
        row: Interpolation,
        columns: &[Interpolation],
        target: &mut [u8],
    ) -> bool {
        let w = columns.len();
        let offset = |i: usize| (i % 2) * w;
        for i in [row.before, row.after] {
            if self.tags[i % 2] == i {
                continue;
            }
            self.tags[i % 2] = i;
            let source = &logits[i * stride..][..stride];
            for (v, &col) in self.values[offset(i)..][..w].iter_mut().zip(columns) {
                *v = col.sample(source);
            }
        }
        let above = &self.values[offset(row.before)..][..w];
        let below = &self.values[offset(row.after)..][..w];
        let t = row.fraction;
        let mut found = false;
        for ((dst, &x), &y) in target.iter_mut().zip(above).zip(below) {
            let hit = x * (1. - t) + y * t > 0.;
            found |= hit;
            // Reprojection adds pixels to a possibly occupied output.
            *dst = if hit { 1 } else { *dst };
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
    let mut columns = Vec::new();
    columns.try_reserve_exact(region.w).ok()?;
    columns.extend((region.x..region.x + region.w).map(|x| grid.column(x)));
    let mut cache = if region.w >= 16 && region.h >= 8 && grid.strip_height >= grid.rows {
        InstanceRows::new(region.w)
    } else {
        None
    };
    let mut found = false;
    for y in region.rows() {
        let Some(row) = grid.row(y, height) else {
            continue;
        };
        let target = &mut output[bounds.row(y, region)];
        if let Some(rows) = &mut cache {
            found |= rows.paint(logits, grid.columns, row, &columns, target);
            continue;
        }
        let above = &logits[row.before * grid.columns..];
        let below = &logits[row.after * grid.columns..];
        for (dst, &col) in target.iter_mut().zip(&columns) {
            let value = col.sample(above) * (1. - row.fraction) + col.sample(below) * row.fraction;
            if value > 0. {
                found = true;
                *dst = 1;
            }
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
