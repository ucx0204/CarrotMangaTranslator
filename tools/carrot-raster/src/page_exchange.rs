//! Exact transport for model references and editor page buffers.

pub(crate) mod repair;
pub(crate) mod tone;

/// A resized colour source is allowed to become gray (e.g. a tinted dot
/// disappears under downsampling). Only the final pixels decide which
/// worker layout to use. Keep the host's normal gray packing in that case.
pub fn control_color(width: usize, src: &[u8], plan: &[u32], out: &mut [u8]) -> Option<usize> {
    if !matches!(plan, [_, _, _, _, _, 3]) {
        return None;
    }
    if crate::model_resize::resize_model_frame(width, src, plan, out)? != 1 {
        return Some(0);
    }
    Some(usize::from(
        out.as_chunks::<3>()
            .0
            .iter()
            .any(|[r, g, b]| r != g || g != b),
    ))
}

/// Straight RGBA, no alpha blending or luma conversion. A coloured or
/// translucent sample anywhere on the page requires the normal encoder.
pub fn preview_gray(width: usize, rgba: &[u8], rows: &mut [u8]) -> Option<usize> {
    let image = crate::rgba::Image::new(width, rgba)?;
    if rows.len() != image.height * (width + 1) {
        return None;
    }
    if crate::model_frame::opaque_channels(image.pixels) != 1 {
        return Some(0);
    }
    for (line, source) in rows
        .chunks_exact_mut(width + 1)
        .zip(image.pixels.chunks_exact(width))
    {
        line[0] = 0;
        for (dst, p) in line[1..].iter_mut().zip(source) {
            *dst = p[0];
        }
    }
    Some(1)
}
