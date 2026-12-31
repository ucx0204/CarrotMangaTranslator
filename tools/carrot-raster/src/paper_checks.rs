//! Evidence for late paper repairs. All decisions use page coordinates,
//! including JPEG cells and masks stored as independent local windows.
use crate::{
    Rect,
    rgba::{Image, Pixel},
    white_paper::Region,
};

/// The detector's confidence test sums actual mask bytes. Do not normalize
/// them before the comparison (some sources store hard coverage as 255).
pub fn corroborated(
    width: usize,
    bitmap: &[u8],
    ink: &[u8],
    detected: &[u8],
    plan: &[u32],
) -> Option<usize> {
    let page = Image::new(width, bitmap)?;
    let [strict, words @ ..] = plan else {
        return None;
    };
    if *strict > 1 || words.len() != 12 {
        return None;
    }
    let frame = Rect::read(words)?;
    let word = Rect::read(&words[4..])?;
    let text = Region::read(width, page.height, detected, &words[8..])?;
    if !frame.inside(width, page.height)
        || frame.pixels()? != ink.len()
        || frame.intersection(word) != Some(word)
    {
        return None;
    }
    let (mut dark, mut hits) = (0usize, 0usize);
    for y in word.rows() {
        let start = y * width + word.x;
        let row = &ink[frame.row(y, word)];
        for (col, (&mark, pixel)) in row.iter().zip(&page.pixels[start..]).enumerate() {
            if mark == 0 || pixel[1] >= 150 {
                continue;
            }
            dark += 1;
            let x = word.x + col;
            let r = text.bounds;
            if r.contains(x, y, 0) {
                hits += usize::from(text.data[(y - r.y) * r.w + x - r.x]);
            }
        }
    }
    let ratio = if *strict == 1 { 0.93 } else { 0.8 };
    Some(usize::from(hits as f64 >= ratio * dark as f64))
}

/// An owner must cover the whole 8x8 transform cell plus a three-pixel
/// gutter. A peer can veto it with just one pixel, even in the gutter.
/// Never allocate the full-page union of all neighbouring detections.
pub fn cells(width: usize, mask: &[u8], plan: &[u32], allowed: &mut [u8]) -> Option<usize> {
    let [peer, words @ ..] = plan else {
        return None;
    };
    if *peer > 1 || words.len() != 8 || allowed.len() > 1_000_000 {
        return None;
    }
    let owner = Rect::read(words)?;
    let grid = Rect::read(&words[4..])?;
    if owner.pixels()? != mask.len() || !owner.inside(width, 65535) || !grid.inside(width, 65535) {
        return None;
    }
    let left = grid.x & !7;
    let top = grid.y & !7;
    let columns = (grid.x + grid.w - left).div_ceil(8);
    let rows = (grid.y + grid.h - top).div_ceil(8);
    if columns * rows != allowed.len() {
        return None;
    }
    for (v, row) in allowed.chunks_exact_mut(columns).enumerate() {
        let y = top + v * 8;
        if y < 3 {
            row.fill(0);
            continue;
        }
        for (u, hit) in row.iter_mut().enumerate() {
            if *peer == 1 && *hit == 0 {
                continue;
            }
            let x = left + u * 8;
            if x < 3 {
                *hit = 0;
                continue;
            }
            let cell = Rect {
                x: x - 3,
                y: y - 3,
                w: 14,
                h: 14,
            };
            if *peer == 0 {
                let full = owner.intersection(cell) == Some(cell)
                    && cell.rows().all(|r| !mask[owner.row(r, cell)].contains(&0));
                *hit = u8::from(full);
            } else if let Some(cross) = owner.intersection(cell)
                && cross
                    .rows()
                    .any(|r| mask[owner.row(r, cross)].iter().any(|&b| b != 0))
            {
                *hit = 0;
            }
        }
    }
    Some(1)
}

#[inline]
fn white([b, g, r, a]: Pixel) -> bool {
    a == 255 && b.min(g).min(r) >= 253
}

/// A second crop can be skipped only if both working copies are white
/// throughout its remaining mask, and the source actually held dark ink.
/// Read the original selection directly without a projected crop buffer.
pub fn restored(
    width: usize,
    source: &[u8],
    work: (&[u8], &[u8]),
    marks: (&[u8], &[u8]),
    original: &[u8],
    plan: &[u32],
) -> Option<usize> {
    let (edited, context) = work;
    let (local, validation) = marks;
    let page = Image::new(width, source)?;
    let overlay = Image::new(width, edited)?;
    let canvas = Image::new(width, context)?;
    if page.height != overlay.height || page.height != canvas.height {
        return None;
    }
    let crop = Rect::read(plan)?;
    if !crop.inside(width, page.height)
        || crop.pixels()? != local.len()
        || local.len() != validation.len()
    {
        return None;
    }
    let selection = match plan.len() {
        4 => None,
        8 => Some(Region::read(width, page.height, original, &plan[4..])?),
        _ => return None,
    };
    let mut erased = 0;
    for (y, (a, b)) in crop.rows().zip(
        local
            .chunks_exact(crop.w)
            .zip(validation.chunks_exact(crop.w)),
    ) {
        let base = y * width + crop.x;
        for (x, (&ink, &check)) in a.iter().zip(b).enumerate() {
            let remaining = ink != 0 || check != 0;
            if !remaining && (erased >= 6 || selection.is_none_or(|s| !s.contains(crop.x + x, y))) {
                continue;
            }
            let i = base + x;
            if !white(overlay.pixels[i]) || !white(canvas.pixels[i]) {
                if remaining {
                    return Some(0);
                }
                continue;
            }
            let [b, g, r, alpha] = page.pixels[i];
            erased += usize::from(alpha == 255 && b.max(g).max(r) < 172);
        }
    }
    Some(usize::from(erased >= 6))
}
