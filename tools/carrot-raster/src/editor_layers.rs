//! Erased SFX layers use straight RGBA at page resolution. The mask
//! selects the preview area. Saving marks only changed, visible pixels.
use crate::{
    Rect, edit_coverage::checked_pixels, ocr::shape, psd_proof::all_zero, rgba::Pixel,
    scanlines::restore,
};

fn frame(width: usize, count: usize, plan: &[u32], bytes: usize) -> Option<Rect> {
    let area = Rect::read(plan)?;
    if !area.inside(width, shape(count, width)?) || area.pixels()?.checked_mul(4)? != bytes {
        return None;
    }
    Some(area)
}

fn overlay(original: &[Pixel], proposal: &[Pixel], owner: &[u8], out: &mut [Pixel]) -> bool {
    if all_zero(owner) {
        out.copy_from_slice(original);
        return false;
    }
    // Select whole RGBA words. The union of their selected XORs detects
    // an actual change, including a change to alpha alone.
    let mut changed = 0u32;
    for (((dst, &old), &new), &value) in out.iter_mut().zip(original).zip(proposal).zip(owner) {
        let source = u32::from_le_bytes(old);
        let candidate = u32::from_le_bytes(new);
        let visible = (value != 0) & (new[3] != 0);
        let delta = (source ^ candidate) & 0u32.wrapping_sub(u32::from(visible));
        *dst = (source ^ delta).to_le_bytes();
        changed |= delta;
    }
    changed != 0
}

fn preview_rows<const N: usize>(
    width: usize,
    original: &[Pixel],
    rows: &[u8],
    owner: &[u8],
    area: Rect,
    crop: &mut [Pixel],
) -> Option<usize> {
    let height = owner.len() / width;
    let stride = width * N + 1;
    // Reject invalid filter tags anywhere, including after the last pick.
    if stride.checked_mul(height)? != rows.len() || rows.chunks_exact(stride).any(|r| r[0] > 4) {
        return None;
    }
    // None and Sub do not reference the preceding row. No filter reads
    // to the right, so only two short prefixes are needed for this crop.
    let start = (0..=area.y)
        .rev()
        .find(|&y| rows[y * stride] <= 1)
        .unwrap_or(0);
    let right = area.x + area.w;
    let mut scratch = vec![0u8; right * 8];
    let (mut current, mut previous) = scratch.split_at_mut(right * 4);
    let mut changed = false;
    for y in start..area.y + area.h {
        let line = &rows[y * stride..];
        restore::<N, 4>(line[0], &line[1..1 + right * N], previous, current);
        if y >= area.y {
            let at = y * width + area.x;
            let span = at..at + area.w;
            let dst = &mut crop[area.row(y, area)];
            let candidate = &current.as_chunks::<4>().0[area.x..];
            changed |= overlay(&original[span.clone()], candidate, &owner[span], dst);
        }
        std::mem::swap(&mut current, &mut previous);
    }
    Some(usize::from(changed))
}

/// Four words select a crop in an already decoded RGBA page. The optional
/// fifth word gives the sample count per pixel for plain PNG scanlines.
/// A valid but unchanged crop returns zero.
pub fn preview(
    width: usize,
    before: &[u8],
    after: &[u8],
    owner: &[u8],
    plan: &[u32],
    crop: &mut [u8],
) -> Option<usize> {
    let area = frame(width, owner.len(), plan, crop.len())?;
    let original = checked_pixels(width, before, owner.len())?;
    let pixels = crop.as_chunks_mut::<4>().0;
    match &plan[4..] {
        [1] => return preview_rows::<1>(width, original, after, owner, area, pixels),
        [3] => return preview_rows::<3>(width, original, after, owner, area, pixels),
        [4] => return preview_rows::<4>(width, original, after, owner, area, pixels),
        [] => (),
        _ => return None,
    }
    let proposal = checked_pixels(width, after, owner.len())?;
    let mut changed = false;
    for (y, out) in area.rows().zip(pixels.chunks_exact_mut(area.w)) {
        let start = y * width + area.x;
        let span = start..start + area.w;
        changed |= overlay(
            &original[span.clone()],
            &proposal[span.clone()],
            &owner[span],
            out,
        );
    }
    Some(usize::from(changed))
}

/// Overlapping crops compare against a shared immutable snapshot. A pixel
/// matching the source must never undo a change from a previous pick.
/// The final two plan words indicate a snapshot and a change mask. Each
/// absent plane has its own single-byte placeholder at the ABI boundary.
pub fn stamp(
    width: usize,
    crop: &[u8],
    snapshot: &[u8],
    plan: &[u32],
    page: &mut [u8],
    changed: &mut [u8],
) -> Option<usize> {
    let (pixels, tail) = page.as_chunks_mut::<4>();
    if !tail.is_empty() || plan.len() != 6 {
        return None;
    }
    let area = frame(width, pixels.len(), plan, crop.len())?;
    let original = match plan[4] {
        0 if snapshot.len() == 1 => None,
        1 => Some(checked_pixels(width, snapshot, pixels.len())?),
        _ => return None,
    };
    let mark = match plan[5] {
        0 if changed.len() == 1 => false,
        1 if changed.len() == pixels.len() => true,
        _ => return None,
    };
    for (y, row) in area
        .rows()
        .zip(crop.as_chunks::<4>().0.chunks_exact(area.w))
    {
        let start = y * width + area.x;
        let span = start..start + area.w;
        let base = original.map(|image| &image[span.clone()]);
        let dst = &mut pixels[span];
        if base.unwrap_or(dst) == row {
            continue;
        }
        for (x, &color) in row.iter().enumerate() {
            if color[3] == 0 || color == base.unwrap_or(dst)[x] {
                continue;
            }
            dst[x] = color;
            if mark {
                changed[start + x] = 1;
            }
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_context_and_transparent_pixels_preserve_the_previous_choice() {
        let base = [23u8; 32];
        let mut next = base;
        next[4..8].copy_from_slice(&[90, 88, 75, 0]);
        next[8..12].copy_from_slice(&[255, 6, 17, 1]);
        next[20..24].fill(0);
        let mut crop = [0u8; 16];
        let area = [1, 0, 2, 2];
        let mut owner = [0u8; 8];
        owner[1] = 1;
        assert_eq!(preview(4, &base, &next, &owner, &area, &mut crop), Some(0));
        assert_eq!(crop, [23; 16]);
        owner[2] = 255;
        assert_eq!(preview(4, &base, &next, &owner, &area, &mut crop), Some(1));
        assert_eq!(&crop[4..8], &[255, 6, 17, 1]);
        let mut page = base;
        let mut mask = [0; 8];
        page[4..8].fill(9);
        mask[1] = 1;
        let plan = [1, 0, 2, 2, 1, 1];
        assert_eq!(stamp(4, &crop, &base, &plan, &mut page, &mut mask), Some(1));
        assert_eq!(&page[4..8], &[9; 4]);
        assert_eq!(&page[8..12], &[255, 6, 17, 1]);
        assert_eq!(mask, [0, 1, 1, 0, 0, 0, 0, 0]);
        crop[0..4].fill(0);
        let mut unused = [57];
        assert_eq!(
            stamp(4, &crop, &[0], &[1, 0, 2, 2, 0, 0], &mut page, &mut unused),
            Some(1)
        );
        assert_eq!(&page[4..8], &[9; 4]);
        assert_eq!(unused, [57]);
    }

    #[test]
    fn checks_all_frame_and_plane_sizes_before_a_single_write() {
        let base = [12; 32];
        let mut page = [23; 32];
        let mut mask = [14; 8];
        let mut crop = [67; 16];
        let plan = [1, 0, 2, 2, 1, 1];
        for area in [
            [u32::MAX, 0, 2, 2],
            [1, 1, 2, 2],
            [3, 0, 2, 2],
            [0, 0, 0, 1],
            [0, 0, 1, 2],
        ] {
            assert_eq!(preview(4, &base, &page, &mask, &area, &mut crop), None);
        }
        assert_eq!(
            preview(4, &base[..31], &page, &mask, &plan[..4], &mut crop),
            None
        );
        assert_eq!(preview(4, &base, &page, &mask, &plan, &mut crop), None);
        assert_eq!(crop, [67; 16]);
        for bad in [
            plan[..5].to_vec(),
            vec![1, 0, 2, 2, 0, 1],
            vec![1, 0, 2, 2, 1, 0],
            vec![1, 0, 2, 2, 1, 2],
        ] {
            assert_eq!(stamp(4, &crop, &base, &bad, &mut page, &mut mask), None);
        }
        assert_eq!(
            stamp(4, &crop, &base, &plan, &mut page, &mut mask[..7]),
            None
        );
        assert_eq!(
            stamp(4, &crop, &base, &plan, &mut page[..31], &mut mask),
            None
        );
        assert_eq!(page, [23; 32]);
        assert_eq!(mask, [14; 8]);
    }
}
