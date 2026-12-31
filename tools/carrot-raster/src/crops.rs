//! Copy only the window used by the font model and the scanlines used by
//! a region. No full-page RGB conversion or scratch image is needed.
use crate::{Rect, components::MAX_PIXELS};

fn crop_shape(
    bytes: usize,
    stride: usize,
    channels: usize,
    frame: &[u32],
    size: usize,
) -> Option<Rect> {
    let line = stride.checked_mul(channels)?;
    if line == 0 || !bytes.is_multiple_of(line) || frame.len() != 4 {
        return None;
    }
    let rect = Rect::read(frame)?;
    (rect.inside(stride, bytes / line) && rect.pixels()?.checked_mul(3)? == size).then_some(rect)
}

/// Convert a strided page in Electron bitmap order. The model ignores
/// alpha and reads the original channel values without unpremultiplication.
/// Returns the number of distinct planes that need resampling (one or three).
pub fn bgra(width: usize, page: &[u8], frame: &[u32], output: &mut [u8]) -> Option<usize> {
    let rect = crop_shape(page.len(), width, 4, frame, output.len())?;
    let pixels = page.as_chunks::<4>().0;
    let mut colour = false;
    for (y, line) in rect.rows().zip(output.chunks_exact_mut(rect.w * 3)) {
        let start = y * width + rect.x;
        let source = &pixels[start..start + rect.w];
        for ([b, g, r, _], dst) in source.iter().copied().zip(line.as_chunks_mut::<3>().0) {
            colour |= r != g || g != b;
            *dst = [r, g, b];
        }
    }
    Some(if colour { 3 } else { 1 })
}

/// Tight glyph view on white. Its bounds are relative to the raw crop,
/// and a nonzero coverage byte selects the complete RGB triplet.
pub fn glyph(
    width: usize,
    rgb: &[u8],
    mask: &[u8],
    frame: &[u32],
    output: &mut [u8],
) -> Option<usize> {
    let rect = crop_shape(rgb.len(), width, 3, frame, output.len())?;
    let pixels = rgb.as_chunks::<3>().0;
    if mask.len() != pixels.len() {
        return None;
    }
    let mut colour = false;
    for (y, line) in rect.rows().zip(output.chunks_exact_mut(rect.w * 3)) {
        let start = y * width + rect.x;
        let source = &pixels[start..start + rect.w];
        let coverage = &mask[start..start + rect.w];
        for ((&pixel, &value), dst) in source.iter().zip(coverage).zip(line.as_chunks_mut::<3>().0)
        {
            if value == 0 {
                *dst = [255; 3]
            } else {
                colour |= pixel[0] != pixel[1] || pixel[1] != pixel[2];
                *dst = pixel;
            }
        }
    }
    Some(if colour { 3 } else { 1 })
}

/// Expand the run queue for one connected component into its local bitmap.
/// Offsets are absolute and the last pixel of each run is exclusive. Runs
/// need not be sorted: breadth-first traversal can revisit a previous row.
pub fn runs(width: usize, offsets: &[u32], frame: &[u32], output: &mut [u8]) -> Option<usize> {
    let rect = Rect::read(frame)?;
    let (spans, tail) = offsets.as_chunks::<2>();
    if width == 0
        || frame.len() != 4
        || rect.x + rect.w > width
        || output.len() != rect.pixels()?
        || output.len() > MAX_PIXELS
        || !tail.is_empty()
        || spans.len() > output.len()
    {
        return None;
    }
    let top = rect.y.checked_mul(width)?.checked_add(rect.x)?;
    output.fill(0);
    let mut used = 0;
    for &[start, end] in spans {
        let local = (start as usize).checked_sub(top)?;
        let row = local / width;
        let column = local % width;
        let n = (end as usize).checked_sub(start as usize)?;
        if n == 0 || row >= rect.h || column >= rect.w || n > rect.w - column {
            return None;
        }
        used += n;
        if used > output.len() {
            return None;
        }
        let from = row * rect.w + column;
        output[from..from + n].fill(1);
    }
    Some(used)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_preserve_bgra_and_white_background() {
        let page: Vec<u8> = (0..48).collect();
        let frame = [1, 1, 2, 2];
        let mut planes = [0; 12];
        assert_eq!(bgra(4, &page, &frame, &mut planes), Some(3));
        assert_eq!(planes, [22, 21, 20, 26, 25, 24, 38, 37, 36, 42, 41, 40]);
        let mut target = [0; 6];
        assert_eq!(
            glyph(2, &planes, &[0, 9, 1, 0], &[1, 0, 1, 2], &mut target),
            Some(3)
        );
        assert_eq!(target, [26, 25, 24, 255, 255, 255]);
        assert_eq!(bgra(4, &page, &[3, 2, 2, 1], &mut target), None);
        assert_eq!(bgra(0, &page, &frame, &mut planes), None);
        assert_eq!(
            glyph(2, &planes, &[1, 1, 0], &[1, 0, 1, 2], &mut target),
            None
        );
    }

    #[test]
    fn run_bounds_are_local_even_at_row_breaks() {
        let mut view = [11; 8];
        let frame = [2, 3, 4, 2];
        assert_eq!(runs(6, &[26, 29, 20, 24], &frame, &mut view), Some(7));
        assert_eq!(view, [1, 1, 1, 1, 1, 1, 1, 0]);
        for bad in [
            &[19, 20][..],
            &[20, 25],
            &[25, 26],
            &[28, 28],
            &[20],
            &[24, 23],
            &[30, 34],
        ] {
            assert_eq!(runs(6, bad, &frame, &mut view), None);
        }
    }
}
