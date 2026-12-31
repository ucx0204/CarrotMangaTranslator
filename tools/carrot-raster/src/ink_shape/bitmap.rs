//! Only fresh untagged lettering layers and opaque single-scale reference
//! bitmaps enter these paths. The host keeps the resize and PNG fallback.
use crate::{
    Rect,
    rgba::{Channels, Image, transparent},
};

/// Prepare an untagged, straight-alpha lettering layer for Electron's resize.
/// Its bitmap stores premultiplied BGRA. Keep the source unmodified for
/// subsequent print checks and the original PNG fallback.
pub fn premultiply(width: usize, src: &[u8], dst: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, src)?;
    if src.len() != dst.len() {
        return None;
    }
    let target = dst.as_chunks_mut::<4>().0;
    for (source, output) in image.pixels.chunks(32).zip(target.chunks_mut(32)) {
        if transparent(source) {
            output.fill([0; 4]);
            continue;
        }
        for (&[r, g, b, a], pixel) in source.iter().zip(output) {
            let channel = |c: u8| ((u16::from(c) * u16::from(a) + 127) / 255) as u8;
            *pixel = [channel(b), channel(g), channel(r), a];
        }
    }
    Some(1)
}

/// Electron's PNG conversion has host-dependent half-step rounding.
/// The table contains the exact straight value for every valid pair.
pub fn straight(width: usize, table: &[u8], layer: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, layer)?;
    if table.len() != 65536 || image.pixels.iter().any(|&[b, g, r, a]| b.max(g).max(r) > a) {
        return None;
    }
    for pixel in layer.as_chunks_mut::<4>().0 {
        let [b, g, r, a] = *pixel;
        let base = usize::from(a) << 8;
        let channel = |v: u8| table[base + usize::from(v)];
        *pixel = [channel(r), channel(g), channel(b), a];
    }
    Some(1)
}

/// Estimate the original border in bitmap order, or reuse the original
/// paper on the corresponding erasure. The host gives us a private copy
/// of any shared pixel and retains ownership of the source bitmap.
pub fn pad(
    width: usize,
    src: &[u8],
    layout: &[u32],
    margin: &mut [u8],
    out: &mut [u8],
) -> Option<usize> {
    let frame = Rect::read(layout)?;
    let image = Image::new(frame.w, src)?;
    let dst = Image::new(width, out)?;
    let pixel: &mut [u8; 4] = margin.try_into().ok()?;
    if image.height != frame.h
        || !frame.inside(width, dst.height)
        || layout.len() != 5
        || image
            .pixels
            .chunks(1024)
            .any(|block| block.iter().fold(255, |alpha, p| alpha & p[3]) != 255)
    {
        return None;
    }
    match layout[4] {
        0 => {
            // Padding needs the median, without a second noise pass.
            let mut colors = Channels::default();
            image.for_border(|p| colors.add(p));
            let [b, g, r] = colors.median();
            *pixel = [r, g, b, 255];
        }
        1 if pixel[3] == 255 => {}
        _ => return None,
    }
    let (top, tail) = out.as_chunks_mut::<4>().0.split_at_mut(frame.y * width);
    let (inset, bottom) = tail.split_at_mut(frame.h * width);
    top.fill(*pixel);
    bottom.fill(*pixel);
    for (row, samples) in inset
        .chunks_exact_mut(width)
        .zip(image.pixels.chunks_exact(frame.w))
    {
        let (left, body) = row.split_at_mut(frame.x);
        let (span, right) = body.split_at_mut(frame.w);
        left.fill(*pixel);
        right.fill(*pixel);
        for (p, &[b, g, r, a]) in span.iter_mut().zip(samples) {
            *p = [r, g, b, a];
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_partial_rows_and_keeps_transparent_channels_zeroed() {
        let src = [157, 63, 249, 0, 1, 128, 255, 127];
        let mut out = [251; 8];
        assert_eq!(premultiply(3, &src, &mut out), None);
        assert_eq!(premultiply(2, &src, &mut out[..4]), None);
        assert_eq!(out, [251; 8]);
        assert_eq!(premultiply(2, &src, &mut out), Some(1));
        assert_eq!(out, [0, 0, 0, 0, 127, 64, 0, 127]);
    }

    #[test]
    fn transparent_strips_are_white_on_the_guide_and_clear_on_the_layer() {
        let mut pixels = [[175, 38, 99, 0]; 67];
        pixels[32] = [255, 0, 0, 255];
        pixels[64] = [0, 0, 255, 1];
        let mut dst = [[53; 4]; 67];
        let src = pixels.as_flattened();
        premultiply(67, src, dst.as_flattened_mut()).unwrap();
        assert_eq!(dst[..32], [[0; 4]; 32]);
        assert_eq!(dst[32], [0, 0, 255, 255]);
        assert_eq!(dst[64], [1, 0, 0, 1]);
        crate::sound_paper::proof(67, src, &[0], dst.as_flattened_mut()).unwrap();
        assert_eq!(dst[..32], [[255; 4]; 32]);
        assert_eq!(dst[32], [255, 0, 0, 255]);
        assert_eq!(dst[64], [254, 254, 255, 255]);
    }

    #[test]
    fn unsupported_alpha_and_incomplete_rows_leave_fallback_inputs_intact() {
        let input = [1, 2, 3, 255, 7, 8, 11, 6];
        let mut data = input;
        assert_eq!(straight(2, &[0; 65536], &mut data), None);
        assert_eq!(straight(2, &[0; 255], &mut data), None);
        assert_eq!(data, input);
        let mut paper = [3, 5, 7, 255];
        let mut out = [0; 24];
        assert_eq!(pad(3, &input, &[1, 1, 2, 1, 1], &mut paper, &mut out), None);
        assert_eq!(
            pad(3, &[255; 8], &[2, 1, 2, 1, 1], &mut paper, &mut out),
            None
        );
        assert_eq!(out, [0; 24]);
        assert_eq!(paper, [3, 5, 7, 255]);
    }
}
