//! Direct SigLIP windows. Read the same BGR bytes as the original RGB crop,
//! substituting white outside the glyph's color foreground selection.
use crate::{
    Rect,
    font_ink::MAX_CROP,
    font_view::{LANES, render_window},
};

struct Coverage<'a> {
    bits: &'a [u8],
    stride: usize,
    start: usize,
}

impl<'a> Coverage<'a> {
    fn read(rect: Rect, frame: &[u32], bits: &'a [u8]) -> Option<Self> {
        let mask = Rect::read(frame)?;
        if frame.len() != 4 || mask.pixels()? != bits.len() || mask.intersection(rect)? != rect {
            return None;
        }
        let start = (rect.y - mask.y) * mask.w + rect.x - mask.x;
        Some(Self {
            bits,
            stride: mask.w,
            start,
        })
    }
    fn row(&self, y: usize, width: usize) -> &[u8] {
        let start = self.start + y * self.stride;
        &self.bits[start..start + width]
    }
}

struct Window<'a> {
    original: &'a [[u8; 4]],
    stride: usize,
    rect: Rect,
    mask: Option<Coverage<'a>>,
}

impl Window<'_> {
    fn row(&self, y: usize) -> &[[u8; 4]] {
        let start = (self.rect.y + y) * self.stride + self.rect.x;
        &self.original[start..start + self.rect.w]
    }

    fn channels(&self) -> usize {
        // A colored pixel outside the glyph may cause all three planes to
        // be sampled. They remain equal wherever the mask means white.
        for y in 0..self.rect.h {
            if !crate::model_frame::monochrome(self.row(y)) {
                return 3;
            }
        }
        1
    }

    fn transpose(&self, first: usize, channel: usize, tile: &mut [[u8; LANES]]) {
        let offset = 2 - channel;
        // The vertical kernels never reference trailing lanes on a short
        // last stripe, so they need neither a border sample nor a refill.
        for (lane, y) in (first..(first + LANES).min(self.rect.h)).enumerate() {
            let row = self.row(y);
            if let Some(mask) = &self.mask {
                let active = mask.row(y, self.rect.w);
                for ((sample, pixel), &bit) in tile.iter_mut().zip(row).zip(active) {
                    sample[lane] = if bit == 0 { 255 } else { pixel[offset] };
                }
            } else {
                for (sample, pixel) in tile.iter_mut().zip(row) {
                    sample[lane] = pixel[offset];
                }
            }
        }
    }
}

/// The first four words locate the source window, followed by the two
/// scaled extents. Glyphs carry the raw mask rectangle in page coordinates.
/// Host-generated Lanczos coefficients keep V8 sine values on both OSes.
pub fn font_window(
    width: usize,
    page: &[u8],
    mask: &[u8],
    frame: &[u32],
    across: &[f64],
    down: &[f64],
    out: &mut [f32],
) -> Option<usize> {
    let line = width.checked_mul(4)?;
    let rect = Rect::read(frame)?;
    if line == 0
        || !page.len().is_multiple_of(line)
        || !rect.inside(width, page.len() / line)
        || rect.pixels()? > MAX_CROP
    {
        return None;
    }
    let tail = frame.get(6..)?;
    let coverage = if tail.is_empty() && mask == [0] {
        None
    } else {
        Some(Coverage::read(rect, tail, mask)?)
    };
    let source = Window {
        original: page.as_chunks::<4>().0,
        stride: width,
        rect,
        mask: coverage,
    };
    render_window(
        [rect.w, rect.h],
        [frame[4] as usize, frame[5] as usize],
        (across, down),
        source.channels(),
        out,
        |first, channel, tile| source.transpose(first, channel, tile),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_offsets_mask_offset_and_tail_stripe_match_frozen_rgb() {
        let page: Vec<_> = (0..4 * 25 * 37).map(|i| (i * 91 + i / 41) as u8).collect();
        let mask: Vec<_> = (0..19 * 29).map(|n| u8::from(n % 7 < 4)).collect();
        let x: Vec<_> = (0..7)
            .flat_map(|i| [i as f64, 3., -0.3, 1.1, 0.2])
            .collect();
        let y: Vec<_> = (0..23).flat_map(|i| [i as f64, 2., 0.25, 0.75]).collect();
        let mut source = vec![0; 3 * 19 * 29];
        crate::crops::bgra(25, &page, &[1, 4, 19, 29], &mut source).unwrap();
        for covered in [false, true] {
            let mut moved = vec![0; 3 * 12 * 25];
            let window = [6, 6, 12, 25, 7, 23, 1, 4, 19, 29];
            let (coverage, count) = if covered {
                crate::crops::glyph(19, &source, &mask, &[5, 2, 12, 25], &mut moved).unwrap();
                (mask.as_slice(), 10)
            } else {
                crate::crops::bgra(25, &page, &window[..4], &mut moved).unwrap();
                (&[0][..], 6)
            };
            let mut expected = vec![0.; 3 * 224 * 224];
            let mut result = vec![f32::NAN; expected.len()];
            assert_eq!(
                crate::font_view::font_planes(12, &moved, &[7, 23, 3], &x, &y, &mut expected),
                Some(1)
            );
            assert_eq!(
                font_window(25, &page, coverage, &window[..count], &x, &y, &mut result),
                Some(1)
            );
            assert_eq!(expected, result);
        }
    }

    #[test]
    fn grayscale_page_reuses_channels_and_rejects_outside_or_partial_frames() {
        let page = [120; 4 * 36];
        let mut out = vec![99.; 3 * 224 * 224];
        let frame = [1, 1, 4, 4, 1, 1];
        let axis = [1., 1., 1.];
        assert_eq!(
            font_window(6, &page, &[0], &frame, &axis, &axis, &mut out),
            Some(1)
        );
        for channel in out.as_chunks::<{ 224 * 224 }>().0 {
            assert_eq!(channel[111 * 224 + 111], (120. / 127.5 - 1.) as f32);
        }
        assert_eq!(
            font_window(6, &page, &[1], &frame, &axis, &axis, &mut out),
            None
        );
        assert_eq!(
            font_window(6, &page, &[0], &frame, &axis[..2], &axis, &mut out),
            None
        );
        assert_eq!(
            font_window(6, &page, &[0], &frame[..5], &axis, &axis, &mut out),
            None
        );
        assert_eq!(
            font_window(6, &page, &[0], &frame, &axis, &axis, &mut out[1..]),
            None
        );
        let clipped = [1, 1, 4, 4, 1, 1, 2, 2, 4, 4];
        assert_eq!(
            font_window(6, &page, &[0; 16], &clipped, &axis, &axis, &mut out),
            None
        );
    }
}
