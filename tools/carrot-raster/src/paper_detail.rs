//! Paper measurements which can read a borrowed BGRA page directly.
use crate::{
    Rect,
    dialogue::{Flat, flat_mask},
    paper::PaperField,
    paper_patch::recover_ink,
    pattern::Frame,
    white_paper::Region,
};

pub mod crossing;
pub mod decorated;
pub mod detached;
pub mod dots;
pub mod gradient;
pub mod lettering;
#[cfg(test)]
mod tests;
pub mod workflow;

// The registration test weights each original detector sample. Ownership
// and distance tests, in contrast, only distinguish zero from nonzero.
fn printed(text: Region<'_>, x: usize, y: usize) -> usize {
    let r = text.bounds;
    if r.contains(x, y, 0) {
        usize::from(text.data[(y - r.y) * r.w + x - r.x])
    } else {
        0
    }
}

// Bound the final row to the crop, retaining the original stride between
// rows. There is no allocation for the cropped page or aligned owner.
pub(crate) fn crop(bitmap: &[u8], stride: usize, bounds: Rect) -> Option<&[u8]> {
    let page = Frame::page(bitmap, stride)?;
    if !bounds.inside(page.w, page.h) {
        return None;
    }
    let start = bounds.y * stride + bounds.x;
    let end = start + (bounds.h - 1) * stride + bounds.w;
    Some(&bitmap[4 * start..4 * end])
}

pub fn glyph_candidates(
    stride: usize,
    bitmap: &[u8],
    mask: &[u8],
    layout: &[u32],
    output: &mut [u32],
) -> Option<usize> {
    let bounds = Rect::read(layout)?;
    let view = crop(bitmap, stride, bounds)?;
    let instance = Region::read(stride, bitmap.len() / 4 / stride, mask, layout.get(4..)?)?;
    let selection = match layout.len() {
        8 => None,
        12 => Some(Rect::read(&layout[8..])?),
        _ => return None,
    };
    crate::glyphs::candidates(view, stride, bounds, instance, selection, output)
}

/// Return only eligible positions. The caller still runs ownership,
/// review and detector policy before adding each pixel to the mask.
pub fn ringing_sites(
    stride: usize,
    bitmap: &[u8],
    ink: &[u8],
    pixels: &[u8],
    data: &[u8],
    layout: &[u32],
    sites: &mut [u32],
) -> Option<usize> {
    let view = crop(bitmap, stride, Rect::read(layout)?)?;
    let test =
        crate::dialogue::fringe::Fringe::read(stride, view, ink, pixels, layout, data.len())?;
    let mut count = 0;
    test.visit(|i, x, y| {
        if data[i] == 0 && test.faint(i, x, y) {
            *sites.get_mut(count)? = i as u32;
            count += 1;
        }
        Some(())
    })?;
    Some(count)
}

// In the gradient model the word is local to the sampling window. Keep
// that same local rectangle when selecting connected components.
fn field<'a>(stride: usize, bitmap: &'a [u8], layout: &[u32]) -> Option<PaperField<'a>> {
    if layout.len() != 8 {
        return None;
    }
    let bounds = Rect::read(layout)?;
    let Rect { x, y, w, h } = Rect::read(&layout[4..])?;
    PaperField::new(
        crop(bitmap, stride, bounds)?,
        stride,
        bounds.w,
        bounds.pixels()?,
        [x, y, w, h],
    )
}

/// Measure both axes before requesting the image-sized output planes.
pub fn gradient_banks(
    stride: usize,
    bitmap: &[u8],
    layout: &[u32],
    banks: &mut [u8],
) -> Option<usize> {
    field(stride, bitmap, layout)?
        .measure(banks)
        .map(usize::from)
}

pub struct GradientReview<'a> {
    pub pixels: &'a mut [u8],
    pub residual: &'a mut [u8],
    pub ink: &'a mut [u8],
    pub data: &'a mut [u8],
    pub stats: &'a mut [f64],
}

/// Materialize and review the winning surface without making an extra
/// residual, stroke image or dense protection plane. 2 means the ink
/// buffer also labels repeated marks which the host review must preserve.
pub fn gradient_reading(
    stride: usize,
    bitmap: &[u8],
    layout: &[u32],
    banks: &[u8],
    out: GradientReview<'_>,
) -> Option<usize> {
    let field = field(stride, bitmap, layout)?;
    if out.ink.len() != out.residual.len() || out.data.len() != out.residual.len() {
        return None;
    }
    if !field.fit(banks, out.pixels, out.residual, out.stats.try_into().ok()?)? {
        return Some(0);
    }
    recover_ink(
        layout[2] as usize,
        out.residual,
        &layout[4..],
        out.ink,
        out.data,
        None,
    )
}

/// For an all-selected page there is no unselected text to protect.
/// A uniform fill can be clipped while its contrast is still available.
pub fn flat_reading(
    stride: usize,
    bitmap: &[u8],
    owner: &[u8],
    layout: &[u32],
    data: &mut [u8],
    pixels: &mut [u8],
) -> Option<usize> {
    let bounds = Rect::read(layout)?;
    let word = Rect::read(layout.get(4..)?)?;
    let view = crop(bitmap, stride, bounds)?;
    if pixels.len() != 3 {
        return None;
    }
    let owner = match layout.len() {
        8 if owner.len() == 1 => None,
        12 => Some(Region::read(
            stride,
            bitmap.len() / 4 / stride,
            owner,
            &layout[8..],
        )?),
        _ => return None,
    };
    match flat_mask(view, stride, bounds, word, 8, data, owner)? {
        Flat::Textured => Some(0),
        Flat::Blocked => Some(2),
        Flat::Measured(bgr) => {
            pixels.copy_from_slice(&bgr);
            Some(1)
        }
    }
}
