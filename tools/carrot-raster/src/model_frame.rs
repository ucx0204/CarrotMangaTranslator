//! Model input pixels only. Encoding and colour profiles stay with the host.
//! Optional resampling is in model_resize. These coordinates are integer pixels.
use crate::{
    Rect,
    rgba::{Image, Pixel},
    white_halo::range,
};

fn pixels(n: usize, src: &[u8]) -> Option<&[Pixel]> {
    let (p, tail) = src.as_chunks::<4>();
    (n > 0 && n == p.len() && tail.is_empty()).then_some(p)
}

const CHROMA: u32 = 0x0000_ffff;
const ALPHA: u32 = 0xff00_0000;

// In little-endian order, comparing [B,G,R,A] with [G,R,A,255] tests
// B == G and G == R in the low two bytes. The third byte is ignored.
// Accumulate differences in small groups so uniform pages vectorize and
// colored or transparent input can still return early.
fn differences<const CHECK: u32>(src: &[Pixel]) -> u32 {
    src.iter().fold(0, |bits, &pixel| {
        let word = u32::from_le_bytes(pixel);
        let expected = if CHECK == ALPHA {
            ALPHA
        } else {
            (word >> 8) | ALPHA
        };
        bits | (word ^ expected)
    }) & CHECK
}

fn channels_match<const CHECK: u32>(src: &[Pixel]) -> bool {
    src.chunks(1024)
        .all(|block| differences::<CHECK>(block) == 0)
}

pub(crate) fn opaque_channels(src: &[Pixel]) -> usize {
    let diff = differences::<{ ALPHA | CHROMA }>(src);
    if diff & ALPHA != 0 {
        0
    } else if diff & CHROMA == 0 {
        1
    } else {
        3
    }
}

pub(crate) fn opaque_pixels(src: &[Pixel]) -> bool {
    channels_match::<ALPHA>(src)
}

pub(crate) fn monochrome(src: &[Pixel]) -> bool {
    channels_match::<CHROMA>(src)
}

pub fn opaque(n: usize, src: &[u8]) -> Option<usize> {
    Some(usize::from(opaque_pixels(pixels(n, src)?)))
}

pub fn convert(n: usize, mode: &[u32], scratch: &mut [u8]) -> Option<usize> {
    let &[gray @ 0..=1] = mode else { return None };
    let src = pixels(n, scratch)?;
    let accepted = if gray == 1 {
        channels_match::<{ ALPHA | CHROMA }>(src)
    } else {
        channels_match::<ALPHA>(src)
    };
    if !accepted {
        return Some(0);
    }
    if gray == 0 {
        for p in scratch.as_chunks_mut::<4>().0 {
            // Rotate R and B into place while retaining G and alpha.
            let word = u32::from_le_bytes(*p);
            *p = ((word & 0xff00_ff00) | (word.rotate_left(16) & 0x00ff_00ff)).to_le_bytes();
        }
    }
    Some(1)
}

pub fn stencil(width: usize, src: &[u8], mask: &mut [u8]) -> Option<usize> {
    if width == 0 || !mask.len().is_multiple_of(width) {
        return None;
    }
    let src = pixels(mask.len(), src)?;
    for (pixel, bit) in src.iter().zip(mask) {
        *bit = if pixel[0] > 127 { 255 } else { 0 };
    }
    Some(1)
}

// No allocation is necessary for a plain opaque reference. Keep the
// original NativeImage including its colour profile in this case.
pub fn inspect(width: usize, src: &[u8], mask: &[u8]) -> Option<usize> {
    if width == 0 || !mask.len().is_multiple_of(width) {
        return None;
    }
    let input = pixels(mask.len(), src)?;
    // Most padded crops have a clean outer band. Its first 128
    // unselected samples already prove the full context requirement.
    // A transparent sample anywhere still needs the per-pixel rules.
    if mask.len() >= 128 && crate::psd_proof::all_zero(&mask[..128]) && opaque_pixels(input) {
        return Some(usize::from(!crate::psd_proof::all_zero(&mask[128..])));
    }
    let (mut selected, mut flatten, mut known) = (false, false, 0);
    for (p, &bit) in input.iter().zip(mask) {
        if bit != 0 {
            if p[3] != 255 {
                return Some(3);
            }
            selected = true;
        } else if p[3] != 255 {
            flatten = true;
        } else {
            known += 1;
        }
    }
    if !selected || known < 128 {
        return Some(0);
    }
    Some(1 + usize::from(flatten))
}

pub fn guide(
    width: usize,
    src: &[u8],
    mask: &[u8],
    mode: &[u32],
    output: &mut [u8],
) -> Option<usize> {
    let &[mark @ 0..=1] = mode else { return None };
    if width == 0 || !mask.len().is_multiple_of(width) || output.len() != src.len() {
        return None;
    }
    let input = pixels(mask.len(), src)?;
    let dest = output.as_chunks_mut::<4>().0;
    for ((orig, &bit), out) in input.iter().zip(mask).zip(dest) {
        if mark == 1 && bit != 0 {
            *out = [0, 255, 0, 255];
        } else {
            // Electron delivers premultiplied BGRA. Flatten onto white without
            // re-multiplying the colour channels or dividing by a zero alpha.
            let white = 255 - orig[3];
            *out = orig.map(|v| v.saturating_add(white));
        }
    }
    Some(1)
}

pub fn pad(width: usize, src: &[u8], params: &[u32], dest: &mut [u8]) -> Option<usize> {
    let crop = Rect::read(params)?;
    let output = Image::new(width, dest)?;
    if params.len() != 4 || !crop.inside(width, output.height) {
        return None;
    }
    let input = pixels(crop.w * crop.h, src)?;
    let rows = dest.as_chunks_mut::<4>().0.chunks_exact_mut(width);
    for (y, row) in rows.enumerate() {
        let j = y.saturating_sub(crop.y).min(crop.h - 1) * crop.w;
        let (left, rest) = row.split_at_mut(crop.x);
        let (line, right) = rest.split_at_mut(crop.w);
        left.fill(input[j]);
        line.copy_from_slice(&input[j..j + crop.w]);
        right.fill(input[j + crop.w - 1]);
    }
    Some(1)
}

#[derive(Default)]
struct Span {
    first: usize,
    last: usize,
    n: usize,
}
impl Span {
    fn add(&mut self, y: usize) {
        if self.n == 0 {
            self.first = y;
        }
        self.last = y;
        self.n += 1;
    }
    fn matches(&self, min_count: f64, min_extent: f64) -> bool {
        self.n != 0 && self.n as f64 >= min_count && (self.last - self.first) as f64 >= min_extent
    }
}

/// Return four times the centre, including the pixel centre correction.
/// Zero means that the scan provides insufficient evidence for trimming.
pub fn glow(width: usize, src: &[u8], mask: &[u8], params: &[u32]) -> Option<usize> {
    let &[height] = params else { return None };
    let frame = Image::new(width, src)?;
    if mask.len() != frame.pixels.len() || height == 0 || height as usize > frame.height {
        return None;
    }
    let (mut light, mut color) = (Span::default(), Span::default());
    let mut area = 0;
    for (i, &bit) in mask.iter().enumerate() {
        if bit == 0 {
            continue;
        }
        area += 1;
        let (lo, hi) = range(&frame.pixels[i]);
        if lo >= 160 {
            light.add(i / width);
        }
        if lo < 92 && hi > 210 {
            color.add(i / width);
        }
    }
    let extent = 0.55 * f64::from(height);
    if !light.matches(0.04 * f64::from(area), extent)
        || !color.matches(0.1 * f64::from(area), extent)
    {
        return Some(0);
    }
    Some(light.first + light.last + color.first + color.last + 2)
}

// Nearest pixel at each destination centre, including noninteger scaling.
// Widths are bounded to 16 bits, so the exact integer fraction gives the
// same floor as the host's half-pixel calculation.
fn source_pixel(i: usize, from: usize, to: usize) -> usize {
    ((2 * i + 1) * from) / (2 * to)
}

pub fn render_mask(width: usize, bits: &[u8], params: &[u32], output: &mut [u8]) -> Option<usize> {
    resized_mask(width, bits, params, output, [0, 0, 0, 255])
}

pub fn condition_rgb(width: usize, bits: &[u8], params: &[u32], rgb: &mut [u8]) -> Option<usize> {
    resized_mask(width, bits, params, rgb, [0; 3])
}

pub fn condition_mono(width: usize, bits: &[u8], params: &[u32], gray: &mut [u8]) -> Option<usize> {
    resized_mask(width, bits, params, gray, [0; 1])
}

fn resized_mask<const N: usize>(
    width: usize,
    bits: &[u8],
    params: &[u32],
    output: &mut [u8],
    background: [u8; N],
) -> Option<usize> {
    let &[target_width, target_height] = params else {
        return None;
    };
    let (w, h) = (target_width as usize, target_height as usize);
    if width == 0
        || w == 0
        || h == 0
        || w.max(h).max(width) > 65535
        || bits.is_empty()
        || !bits.len().is_multiple_of(width)
        || bits.len() / width > 65535
        || output.len() != N * w * h
    {
        return None;
    }
    let height = bits.len() / width;
    let target = output.as_chunks_mut::<N>().0;
    let pixel = |v: u8| if v == 0 { background } else { [255; N] };
    if width == w && height == h {
        for (p, &bit) in target.iter_mut().zip(bits) {
            *p = pixel(bit)
        }
        return Some(1);
    }
    let columns: Vec<_> = (0..w).map(|x| source_pixel(x, width, w)).collect();
    for (y, row) in target.chunks_exact_mut(w).enumerate() {
        let start = source_pixel(y, height, h) * width;
        for (p, &x) in row.iter_mut().zip(&columns) {
            *p = pixel(bits[start + x]);
        }
    }
    Some(1)
}

/// Unscaled crops use the exact local binary mask. Translate 1/127/255
/// and all other nonzero coverage to paper once without allocating and
/// decoding an opaque RGBA copy. Rectangle bounds are half open.
pub fn solid_mask(
    width: usize,
    input: &[u8],
    stencil: &mut [u8],
    bounds: &mut [u32],
) -> Option<usize> {
    if width == 0
        || width > 65535
        || input.is_empty()
        || input.len() > 16 << 20
        || input.len() != stencil.len()
        || !input.len().is_multiple_of(width)
        || bounds.len() != 4
    {
        return None;
    }
    let h = input.len() / width;
    let mut left = width;
    let mut right = 0;
    let mut top = h;
    let mut bottom = 0;
    for (y, (src, dst)) in input
        .chunks_exact(width)
        .zip(stencil.chunks_exact_mut(width))
        .enumerate()
    {
        // Most of a padded crop is empty. Overwrite caller scratch, including
        // the unselected prefix and suffix of each nonempty row.
        let Some(first) = src.iter().position(|&v| v != 0) else {
            dst.fill(0);
            continue;
        };
        let end = src.iter().rposition(|&v| v != 0)? + 1;
        dst[..first].fill(0);
        dst[end..].fill(0);
        for (d, &s) in dst[first..end].iter_mut().zip(&src[first..end]) {
            *d = if s == 0 { 0 } else { 255 };
        }
        left = left.min(first);
        right = right.max(end);
        top = top.min(y);
        bottom = y + 1;
    }
    if top == h {
        bounds.fill(0);
        return Some(0);
    }
    bounds.copy_from_slice(&[
        left as u32,
        top as u32,
        (right - left) as u32,
        (bottom - top) as u32,
    ]);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn color_and_alpha_are_independent_across_chunk_boundaries() {
        let mut pixels = vec![[23, 23, 23, 255]; 2049];
        assert!(monochrome(&pixels));
        let n = pixels.len();
        assert_eq!(convert(n, &[1], pixels.as_flattened_mut()), Some(1));
        for i in [0, 1023, 1024, 2048] {
            for channel in 0..4 {
                pixels[i][channel] ^= 1;
                assert_eq!(monochrome(&pixels), channel == 3);
                assert_eq!(
                    opaque(n, pixels.as_flattened()),
                    Some(usize::from(channel != 3))
                );
                let before = pixels.clone();
                assert_eq!(convert(n, &[1], pixels.as_flattened_mut()), Some(0));
                assert_eq!(pixels, before);
                let mut swapped = before;
                assert_eq!(
                    convert(n, &[0], pixels.as_flattened_mut()),
                    Some(usize::from(channel != 3))
                );
                swapped[i].swap(0, 2);
                assert_eq!(pixels, swapped);
                pixels[i] = [23, 23, 23, 255];
            }
        }
    }

    #[test]
    fn protected_input_has_precedence_over_a_small_surround() {
        let mut src = [255; 16];
        let mask = [0, 0, 1, 0];
        assert_eq!(inspect(2, &src, &mask), Some(0));
        src[11] = 254;
        assert_eq!(inspect(2, &src, &mask), Some(3));
    }
    #[test]
    fn preserves_bytes_on_invalid_layout_or_unverified_conversion() {
        let mut p = [44, 51, 23, 255, 10, 13, 7, 250];
        let original = p;
        assert_eq!(convert(2, &[0], &mut p), Some(0));
        assert_eq!(convert(2, &[1], &mut p), Some(0));
        assert_eq!(pad(2, &original, &[0, 0, 3, 1], &mut p), None);
        assert_eq!(p, original);
    }

    #[test]
    fn clean_band_keeps_context_threshold_and_transparency_precedence() {
        let mut pixels = vec![255; 4 * 257];
        let mut mask = vec![0; 257];
        assert_eq!(inspect(257, &pixels, &mask), Some(0));
        for start in [127, 128, 129, 256] {
            mask[start..].fill(1);
            let enough = usize::from(start >= 128);
            assert_eq!(inspect(257, &pixels, &mask), Some(enough));
            pixels[3] = 0;
            assert_eq!(
                inspect(257, &pixels, &mask),
                Some(if start >= 129 { 2 } else { 0 })
            );
            pixels[4 * 257 - 1] = 254;
            assert_eq!(inspect(257, &pixels, &mask), Some(3));
            pixels.fill(255);
            mask.fill(0);
        }
    }
}
