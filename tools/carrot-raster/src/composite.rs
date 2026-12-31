//! Restore edited windows onto premultiplied BGRA pages. A row of the
//! weight plane is stored only between the first and last participating
//! column. A tall strip with a few dialogue lines never needs a full-page
//! second bitmap just to represent transparent paper.
use crate::{Rect, components::plane, mask_distances, project_mask};
use std::ops::Range;

#[derive(Clone, Copy)]
struct Span {
    left: usize,
    right: usize,
    offset: usize,
}

impl Span {
    fn read(words: &[u32; 3], width: usize, capacity: usize) -> Option<Self> {
        let [left, right, offset] = words.map(|v| v as usize);
        if left > right || right > width || offset.checked_add(right - left)? > capacity {
            return None;
        }
        Some(Self {
            left,
            right,
            offset,
        })
    }

    fn slice(self, frame: Rect) -> Option<Range<usize>> {
        if frame.x < self.left || frame.x + frame.w > self.right {
            return None;
        }
        let start = self.offset + (frame.x - self.left);
        Some(start..start + frame.w)
    }
}

fn valid_size(width: usize, height: usize) -> bool {
    width > 0 && height > 0 && width <= 65535 && height <= 65535 && width * height <= 120_000_000
}

/// Each row stores the first column, exclusive end and weight offset. The
/// returned count is the number of f32 weights needed to cover all frames.
pub fn plan_alpha(width: usize, height: usize, frames: &[u32], rows: &mut [u32]) -> Option<usize> {
    if !valid_size(width, height)
        || rows.len() != 3 * height
        || frames.is_empty()
        || !frames.len().is_multiple_of(4)
    {
        return None;
    }
    let (lines, _) = rows.as_chunks_mut::<3>();
    lines.fill([width as u32, 0, 0]);
    for f in frames.as_chunks::<4>().0 {
        let rect = Rect::read(f)?;
        if !rect.inside(width, height) {
            return None;
        }
        for [left, right, _] in &mut lines[rect.rows()] {
            *left = (*left).min(rect.x as u32);
            *right = (*right).max((rect.x + rect.w) as u32);
        }
    }
    let mut count = 0u32;
    for [left, right, offset] in lines {
        if *right == 0 {
            *left = 0;
        }
        *offset = count;
        count += *right - *left;
    }
    Some(count as usize)
}

// Window ownership follows the same row plan as alpha compositing. The
// caller discards both scratch and projections if a later row is invalid.
fn owner_rows(
    width: usize,
    plan: &[u32],
    request: &[u32],
    pixels: usize,
    capacity: usize,
    mut visit: impl FnMut(u16, Range<usize>, Range<usize>),
) -> Option<usize> {
    let rect = Rect::read(request)?;
    let owner = u16::try_from(*request.get(4)?).ok()?;
    let (rows, tail) = plan.as_chunks::<3>();
    if request.len() != 5
        || owner == 0
        || !tail.is_empty()
        || !valid_size(width, rows.len())
        || !rect.inside(width, rows.len())
        || rect.pixels()? != pixels
    {
        return None;
    }
    for (y, row) in rows[rect.rows()].iter().enumerate() {
        let span = Span::read(row, width, capacity)?.slice(rect)?;
        let start = y * rect.w;
        visit(owner, start..start + rect.w, span);
    }
    Some(1)
}

/// Earlier claims win. A containing title may reserve pixels for another window.
pub(crate) fn claim_window(
    width: usize,
    plan: &[u32],
    request: &[u32],
    mask: &[u8],
    owners: &mut [u16],
) -> Option<usize> {
    owner_rows(
        width,
        plan,
        request,
        mask.len(),
        owners.len(),
        |id, local, span| {
            for (&v, dst) in mask[local].iter().zip(&mut owners[span]) {
                if v != 0 && *dst == 0 {
                    *dst = id;
                }
            }
        },
    )
}

/// Keep only active pixels still owned by this window, normalized to 0/1.
pub(crate) fn owned_window(
    width: usize,
    plan: &[u32],
    request: &[u32],
    mask: &[u8],
    owners: &[u16],
    dst: &mut [u8],
) -> Option<usize> {
    if mask.len() != dst.len() {
        return None;
    }
    owner_rows(
        width,
        plan,
        request,
        mask.len(),
        owners.len(),
        |id, local, span| {
            for ((&v, &owner), out) in mask[local.clone()]
                .iter()
                .zip(&owners[span])
                .zip(&mut dst[local])
            {
                *out = u8::from(v != 0 && owner == id);
            }
        },
    )
}

/// A local, possibly clipped instance. Only permitted core pixels can
/// seed a distance transform. Allowed pixels outside the source crop may
/// receive a feather from those seeds.
pub struct Layer<'a> {
    pub core: &'a [u8],
    pub bounds: Rect,
    pub frame: Rect,
    pub allowed: Option<&'a [u8]>,
    pub feather: usize,
}

impl Layer<'_> {
    fn clip(&self, width: usize, mask: Option<&[u8]>, core: &mut [u8]) -> bool {
        let mut found = false;
        for (row, line) in core.chunks_exact_mut(self.frame.w).enumerate() {
            let page = (self.frame.y + row) * width + self.frame.x;
            for (col, v) in line.iter_mut().enumerate() {
                if *v == 0 {
                    continue;
                }
                let local = row * self.frame.w + col;
                if self.allowed.is_some_and(|a| a[local] == 0)
                    || mask.is_some_and(|m| m[page + col] == 0)
                {
                    *v = 0;
                } else {
                    found = true;
                }
            }
        }
        found
    }

    fn feather_map(&self, core: &[u8]) -> Option<Vec<f32>> {
        let mut map = Vec::new();
        if self.feather != 0 {
            map.try_reserve_exact(core.len()).ok()?;
            map.resize(core.len(), 0.);
            if !mask_distances(core, self.frame.w, &mut map) {
                return None;
            }
        }
        Some(map)
    }

    fn weight(&self, index: usize, core: &[u8], map: &[f32]) -> f32 {
        if core[index] != 0 {
            return 1.;
        }
        if self.feather == 0 || self.allowed.is_some_and(|p| p[index] == 0) {
            return 0.;
        }
        (1. - f64::from(map[index]) / self.feather as f64).clamp(0., 1.) as f32
    }
}

/// Weights always combine by maximum. Overlapping windows therefore blend
/// a colour exactly once and the caller can process one layer at a time.
/// The scratch weights are discarded if any layer fails validation.
pub fn accumulate_alpha(
    width: usize,
    rows: &[u32],
    weights: &mut [f32],
    page_mask: Option<&[u8]>,
    layer: Layer<'_>,
) -> Option<()> {
    let (lines, tail) = rows.as_chunks::<3>();
    let height = lines.len();
    if !tail.is_empty()
        || !valid_size(width, height)
        || !layer.frame.inside(width, height)
        || !layer.bounds.inside(width, height)
        || layer.bounds.pixels() != Some(layer.core.len())
        || page_mask.is_some_and(|m| m.len() != width * height)
        || layer.feather > 65535
    {
        return None;
    }
    let n = layer.frame.pixels()?;
    if layer.allowed.is_some_and(|m| m.len() != n) {
        return None;
    }
    let mut core = plane(n)?;
    if !project_mask(layer.core, layer.bounds, layer.frame, &mut core) {
        return None;
    }
    if !layer.clip(width, page_mask, &mut core) {
        return Some(());
    }
    let map = layer.feather_map(&core)?;
    for (y, line) in lines[layer.frame.rows()].iter().enumerate() {
        let span = Span::read(line, width, weights.len())?;
        let dst = &mut weights[span.slice(layer.frame)?];
        for (x, alpha) in dst.iter_mut().enumerate() {
            *alpha = alpha.max(layer.weight(y * layer.frame.w + x, &core, &map));
        }
    }
    Some(())
}

fn mix(dest: &mut [u8; 4], source: &[u8; 4], alpha: f32) {
    if alpha >= 1. {
        *dest = *source;
        return;
    }
    if alpha <= 0. {
        return;
    }
    let weight = f64::from(alpha);
    for (channel, &generated) in dest.iter_mut().zip(source) {
        *channel =
            (f64::from(*channel) * (1. - weight) + f64::from(generated) * weight).round() as u8;
    }
}

/// Validate the *complete* plan before the first write. There is no
/// partially composited bitmap to roll back when the host falls back.
pub fn blend_sparse(
    bitmap: &mut [u8],
    generated: &[u8],
    width: usize,
    rows: &[u32],
    weights: &[f32],
    page_mask: Option<&[u8]>,
) -> bool {
    let (lines, tail) = rows.as_chunks::<3>();
    let height = lines.len();
    if !tail.is_empty()
        || !valid_size(width, height)
        || bitmap.len() != 4 * width * height
        || generated.len() != bitmap.len()
        || page_mask.is_some_and(|m| m.len() != width * height)
    {
        return false;
    }
    let mut cursor = 0;
    for line in lines {
        let Some(span) = Span::read(line, width, weights.len()) else {
            return false;
        };
        if span.offset != cursor {
            return false;
        }
        cursor += span.right - span.left;
    }
    if cursor != weights.len() {
        return false;
    }
    let (input, _) = generated.as_chunks::<4>();
    let (output, _) = bitmap.as_chunks_mut::<4>();
    for (row, line) in lines.iter().enumerate() {
        let [left, right, offset] = line.map(|v| v as usize);
        let index = row * width + left;
        for (i, &alpha) in weights[offset..offset + (right - left)].iter().enumerate() {
            if alpha > 0. && page_mask.is_none_or(|m| m[index + i] != 0) {
                mix(&mut output[index + i], &input[index + i], alpha);
            }
        }
    }
    true
}

/// The direct AOT route already has a binary write mask. Avoid a float
/// plane and skip entire groups of unchanged source pixels.
pub fn blend_binary(bitmap: &mut [u8], generated: &[u8], mask: &[u8]) -> bool {
    if mask.len().checked_mul(4) != Some(bitmap.len()) || generated.len() != bitmap.len() {
        return false;
    }
    let (output, _) = bitmap.as_chunks_mut::<4>();
    let (input, _) = generated.as_chunks::<4>();
    let (blocks, remainder) = mask.as_chunks::<16>();
    for (i, block) in blocks.iter().enumerate() {
        if *block == [0; 16] {
            continue;
        }
        let start = i * 16;
        for (j, &bit) in block.iter().enumerate() {
            if bit != 0 {
                output[start + j] = input[start + j];
            }
        }
    }
    let start = blocks.len() * 16;
    for (i, &bit) in remainder.iter().enumerate() {
        if bit != 0 {
            output[start + i] = input[start + i];
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claims_share_only_the_overlapping_columns_and_preserve_priority() {
        let mut plan = [0; 24];
        let mut owners = [0; 8];
        assert_eq!(
            plan_alpha(4096, 8, &[13, 1, 3, 2, 14, 2, 2, 1, 11, 7, 2, 1], &mut plan),
            Some(8)
        );
        assert_eq!(
            claim_window(4096, &plan, &[14, 2, 2, 1, 2], &[128, 0], &mut owners),
            Some(1)
        );
        let first = [13, 1, 3, 2, 1];
        let core = [1, 0, 255, 1, 1, 1];
        assert_eq!(
            claim_window(4096, &plan, &first, &core, &mut owners),
            Some(1)
        );
        assert_eq!(owners, [1, 0, 1, 1, 2, 1, 0, 0]);
        let mut out = [9; 6];
        assert_eq!(
            owned_window(4096, &plan, &first, &core, &owners, &mut out),
            Some(1)
        );
        assert_eq!(out, [1, 0, 1, 1, 0, 1]);
        for invalid in [
            [12, 1, 3, 2, 1],
            [13, 1, 4, 2, 1],
            [13, 7, 3, 2, 1],
            [13, 1, 3, 2, 0],
            [13, 1, 3, 2, 65536],
        ] {
            assert_eq!(
                claim_window(4096, &plan, &invalid, &core, &mut owners),
                None
            );
        }
        assert_eq!(
            owned_window(4096, &plan, &first, &core, &owners, &mut out[..5]),
            None
        );
        assert_eq!(
            claim_window(4096, &plan[1..], &first, &core, &mut owners),
            None
        );
        plan[5] = u32::MAX;
        assert_eq!(claim_window(4096, &plan, &first, &core, &mut owners), None);
    }

    #[test]
    fn disjoint_and_overlapping_coverage_use_only_active_row_extents() {
        let mut rows = [0; 18];
        assert_eq!(
            plan_alpha(10, 6, &[1, 1, 4, 2, 3, 2, 4, 2, 8, 5, 1, 1], &mut rows),
            Some(15)
        );
        assert_eq!(
            rows,
            [0, 0, 0, 1, 5, 0, 1, 7, 4, 3, 7, 10, 0, 0, 14, 8, 9, 14]
        );
        let mut bitmap = [17; 240];
        let generated = [208; 240];
        let mut alpha = [0.5; 15];
        alpha[1] = 1.;
        let mut mask = [1; 60];
        mask[25] = 0;
        let mut corrupt = rows;
        corrupt[17] = 15;
        assert!(!blend_sparse(
            &mut bitmap,
            &generated,
            10,
            &corrupt,
            &alpha,
            None
        ));
        assert_eq!(bitmap, [17; 240]);
        assert!(blend_sparse(
            &mut bitmap,
            &generated,
            10,
            &rows,
            &alpha,
            Some(&mask)
        ));
        for i in 0..60 {
            let expected = match i {
                12 => 208,
                25 => 17,
                11..=14 | 21..=26 | 33..=36 | 58 => 113,
                _ => 17,
            };
            assert_eq!(&bitmap[i * 4..i * 4 + 4], &[expected; 4]);
        }
    }

    #[test]
    fn a_forbidden_core_cannot_seed_nearby_feather() {
        let mut rows = [0; 12];
        assert_eq!(plan_alpha(5, 4, &[1, 1, 3, 2], &mut rows), Some(6));
        let mut weights = [0.; 6];
        let mut mask = [0; 20];
        let layer = |feather| Layer {
            bounds: Rect {
                x: 2,
                y: 1,
                w: 1,
                h: 1,
            },
            frame: Rect {
                x: 1,
                y: 1,
                w: 3,
                h: 2,
            },
            core: &[255],
            allowed: Some(&[1, 1, 0, 1, 1, 1]),
            feather,
        };
        accumulate_alpha(5, &rows, &mut weights, Some(&mask), layer(4)).unwrap();
        assert_eq!(weights, [0.; 6]);
        mask[7] = 1;
        accumulate_alpha(5, &rows, &mut weights, Some(&mask), layer(2)).unwrap();
        assert_eq!(weights[0], 0.5);
        assert_eq!(weights[1], 1.);
        assert_eq!(weights[2], 0.);
        assert!(weights[3] > 0. && weights[3] < 0.5);
        assert_eq!(weights[4], 0.5);
        let saved = weights;
        accumulate_alpha(5, &rows, &mut weights, None, layer(0)).unwrap();
        assert_eq!(weights, saved);
    }

    #[test]
    fn rejects_bad_sizes_and_leaves_binary_alpha_unchanged() {
        let mut rows = [0; 30];
        assert_eq!(plan_alpha(10, 10, &[9, 0, 2, 1], &mut rows), None);
        assert_eq!(plan_alpha(10, 10, &[], &mut rows), None);
        assert_eq!(plan_alpha(10, 10, &[1, 2, 3], &mut rows), None);
        let mut dest = [99; 132];
        let mut mask = [0; 33];
        mask[3] = 2;
        mask[32] = 255;
        assert!(!blend_binary(&mut dest, &[0; 131], &mask));
        assert_eq!(dest, [99; 132]);
        assert!(blend_binary(&mut dest, &[0; 132], &mask));
        assert_eq!(dest.iter().filter(|&&v| v == 0).count(), 8);
        assert_eq!(mask[3], 2);
    }
}
