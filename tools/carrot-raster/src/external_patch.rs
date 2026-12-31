//! Review masks and pasted pixels. The MCP transport supplies straight PNG
//! alpha, while the page can use a different channel order. Inspect opacity
//! in the upload and copy the separate, already-converted page bytes.
use crate::{Rect, edit_coverage::checked_pixels, rgba::Pixel};

/// A mask is binary in all four channels. No tolerance or luminance rule
/// may turn a translucent, coloured or antialiased pixel into a selection.
/// Return zero for rejection and one plus the selected count otherwise.
pub fn binary_selection(width: usize, rgba: &[u8]) -> Option<usize> {
    let n = rgba.len() / 4;
    let values = checked_pixels(width, rgba, n)?;
    let mut count = 0;
    for &p in values {
        match p {
            [255, 255, 255, 255] => count += 1,
            [0, 0, 0, 255] => (),
            _ => return Some(0),
        }
    }
    Some(count + 1)
}

/// Convert RGB mask samples after strict verification by the upload gateway.
/// Selection subtraction takes place in the same pass as counting the
/// surviving pixels. Missing planes use explicit flags, not pixel sentinels.
pub fn selection_mask(
    width: usize,
    chosen: &[u8],
    protected: &[u8],
    flags: &[u8],
    mask: &mut [u8],
    counts: &mut [u32],
) -> Option<usize> {
    let &[selected @ 0..=1, exclude @ 0..=1] = flags else {
        return None;
    };
    let n = mask.len();
    if n == 0 || width == 0 || !n.is_multiple_of(width) || counts.len() != 2 || n > 16_000_000 {
        return None;
    }
    let view = |from| checked_pixels(width, from, n);
    let protected = if exclude == 1 {
        Some(view(protected)?)
    } else {
        None
    };
    let chosen = if selected == 1 {
        Some(view(chosen)?)
    } else {
        None
    };
    let mut zeros = 0u32;
    let mut kept = 0u32;
    match (chosen, protected) {
        (None, None) => {
            mask.fill(1);
            kept = n as u32;
        }
        (Some(pick), None) => {
            for (src, bit) in pick.iter().zip(mask) {
                *bit = u8::from(src[0] != 0);
                kept += *bit as u32;
            }
        }
        (None, Some(guard)) => {
            for (src, bit) in guard.iter().zip(mask) {
                *bit = u8::from(src[0] == 0);
                kept += *bit as u32;
            }
            zeros = n as u32 - kept;
        }
        (Some(pick), Some(guard)) => {
            for ((src, stop), bit) in pick.iter().zip(guard).zip(mask) {
                *bit = u8::from((src[0] != 0) & (stop[0] == 0));
                kept += *bit as u32;
                zeros += u32::from(stop[0] != 0);
            }
        }
    }
    counts.copy_from_slice(&[kept, zeros]);
    Some(1)
}

/// Inversion changes visible RGB only, including every partially opaque
/// edge. Clearing pixels outside a new lettering asset has different
/// semantics and must zero the hidden colours as well.
pub fn invert_letters(width: usize, rgba: &mut [u8]) -> Option<usize> {
    checked_pixels(width, rgba, rgba.len() / 4)?;
    for c in rgba.as_chunks_mut::<4>().0 {
        let mask = 0u8.wrapping_sub(u8::from(c[3] != 0));
        c[0] ^= mask;
        c[1] ^= mask;
        c[2] ^= mask;
    }
    Some(1)
}

pub fn clear_letters(width: usize, selected: &[u8], rgba: &mut [u8]) -> Option<usize> {
    checked_pixels(width, rgba, selected.len())?;
    for (&active, pixel) in selected.iter().zip(rgba.as_chunks_mut::<4>().0) {
        if active == 0 {
            *pixel = [0; 4]
        }
    }
    Some(1)
}

struct Patch<'a> {
    rect: Rect,
    stride: usize,
    source: &'a [Pixel],
    selected: &'a [u8],
}

impl<'a> Patch<'a> {
    fn checked(
        stride: usize,
        rect: &[u32],
        source: &'a [u8],
        selected: &'a [u8],
        size: usize,
        mask: usize,
    ) -> Option<Self> {
        if rect.len() != 4
            || stride == 0
            || !mask.is_multiple_of(stride)
            || mask.checked_mul(4)? != size
        {
            return None;
        }
        let rect = Rect::read(rect)?;
        if !rect.inside(stride, mask / stride) || rect.pixels()? != selected.len() {
            return None;
        }
        Some(Self {
            rect,
            stride,
            source: checked_pixels(rect.w, source, selected.len())?,
            selected,
        })
    }
    fn replace(&self, dest: &mut [u8], mask: &mut [u8]) -> usize {
        // The caller initializes dest to the source page and the mask to
        // zero. No write to an unselected pixel is permitted, even when a
        // row in the middle of the patch is wholly transparent.
        let pixels = dest.as_chunks_mut::<4>().0;
        let mut changes = 0usize;
        for (j, y) in self.rect.rows().enumerate() {
            let from = j * self.rect.w;
            let at = y * self.stride + self.rect.x;
            let bits = &self.selected[from..from + self.rect.w];
            let edit = &mut mask[at..at + self.rect.w];
            let target = &mut pixels[at..at + self.rect.w];
            let src = &self.source[from..from + self.rect.w];
            for (((&bit, v), p), q) in bits.iter().zip(edit).zip(target).zip(src) {
                if bit != 0 {
                    changes += usize::from(*p != *q);
                    *p = *q;
                    *v = 1;
                }
            }
        }
        changes
    }
}

pub fn paste_letters(
    width: usize,
    rect: &[u32],
    rgba: &[u8],
    selected: &[u8],
    dest: &mut [u8],
    mask: &mut [u8],
) -> Option<usize> {
    let patch = Patch::checked(width, rect, rgba, selected, dest.len(), mask.len())?;
    Some(patch.replace(dest, mask))
}

/// Status zero means the submitted selection contains transparency. Do
/// the full check before the first write so a rejection is atomic.
pub fn paste_background(
    width: usize,
    rect: &[u32],
    rgba: &[u8],
    pixels: &[u8],
    selected: &[u8],
    dest: &mut [u8],
    mask: &mut [u8],
) -> Option<usize> {
    let patch = Patch::checked(width, rect, pixels, selected, dest.len(), mask.len())?;
    let upload = checked_pixels(patch.rect.w, rgba, selected.len())?;
    if upload
        .iter()
        .zip(selected)
        .any(|(color, &active)| active != 0 && color[3] != 255)
    {
        return Some(0);
    }
    Some(1 + patch.replace(dest, mask))
}
