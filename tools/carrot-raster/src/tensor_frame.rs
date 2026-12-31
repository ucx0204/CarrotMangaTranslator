//! Transfer between a private inpaint crop and the local image runtime.
//! Resizing and colour management stay with the host. The model sees RGB
//! in row-major order including the same repeated edge pixels as its PNG.
use crate::{
    Rect,
    rgba::{Image, Pixel, Rgb},
};

const MAX_PIXELS: usize = 1 << 20;

fn geometry(width: usize, n: usize, plan: &[u32]) -> Option<Rect> {
    if width == 0 || n == 0 || n > MAX_PIXELS || !n.is_multiple_of(width) || plan.len() != 4 {
        return None;
    }
    let frame = Rect::read(plan)?;
    frame.inside(width, n / width).then_some(frame)
}

fn rgb([b, g, r, _]: Pixel) -> Rgb {
    [r, g, b]
}

/// Operate on the host's opaque BGRA crop. Never premultiply a second time
/// or discard an alpha channel to get a fast transfer.
pub fn reference(width: usize, bgra: &[u8], plan: &[u32], output: &mut [u8]) -> Option<usize> {
    let (dest, tail) = output.as_chunks_mut::<3>();
    let crop = geometry(width, dest.len(), plan)?;
    let src = Image::new(crop.w, bgra)?;
    if !tail.is_empty() || src.height != crop.h {
        return None;
    }
    if src.pixels.iter().any(|p| p[3] != 255) {
        return Some(0);
    }
    let start = crop.y * width;
    let end = start + src.height * width;
    let (upper, other) = dest.split_at_mut(start);
    let (rows, lower) = other.split_at_mut(end - start);
    for (line, incoming) in rows
        .chunks_exact_mut(width)
        .zip(src.pixels.chunks_exact(crop.w))
    {
        let (left, body) = line.split_at_mut(crop.x);
        let (data, right) = body.split_at_mut(crop.w);
        left.fill(rgb(incoming[0]));
        for (&p, packed) in incoming.iter().zip(data) {
            *packed = rgb(p);
        }
        right.fill(rgb(incoming[crop.w - 1]));
    }
    for line in upper.chunks_exact_mut(width) {
        line.copy_from_slice(&rows[..width]);
    }
    for line in lower.chunks_exact_mut(width) {
        line.copy_from_slice(&rows[rows.len() - width..]);
    }
    Some(1)
}

/// Drop padding before allocating any native image. A frame at original
/// size needs no PNG decoder, intermediate surface, or repeated crop.
pub fn restore(width: usize, src: &[u8], plan: &[u32], pixels: &mut [u8]) -> Option<usize> {
    let (data, tail) = src.as_chunks::<3>();
    let crop = geometry(width, data.len(), plan)?;
    if !tail.is_empty() || pixels.len() != 4 * crop.pixels()? {
        return None;
    }
    let dest = pixels.as_chunks_mut::<4>().0;
    for (y, out) in crop.rows().zip(dest.chunks_exact_mut(crop.w)) {
        let start = y * width + crop.x;
        for (&[r, g, b], p) in data[start..start + crop.w].iter().zip(out) {
            *p = [b, g, r, 255];
        }
    }
    Some(1)
}

/// Native decoders can return four channels. A nonopaque result must fail
/// the same validation as an image received over the standard PNG route.
pub fn opaque_rgb(width: usize, src: &[u8], out: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, src)?;
    if image.pixels.len() > MAX_PIXELS || out.len() != image.pixels.len() * 3 {
        return None;
    }
    if image.pixels.iter().any(|p| p[3] != 255) {
        return Some(0);
    }
    for (&[r, g, b, _], target) in image.pixels.iter().zip(out.as_chunks_mut::<3>().0) {
        *target = [r, g, b];
    }
    Some(1)
}

/// Lettering remains straight RGBA all the way to the layer compositor.
/// This differs from the premultiplied BGRA decoder used for page crops.
pub fn lettering(width: usize, bytes: &[u8], dest: &mut [u8]) -> Option<usize> {
    let (src, tail) = bytes.as_chunks::<3>();
    if width == 0
        || !tail.is_empty()
        || src.is_empty()
        || !src.len().is_multiple_of(width)
        || src.len() > MAX_PIXELS
        || dest.len() != src.len() * 4
    {
        return None;
    }
    for (&[r, g, b], out) in src.iter().zip(dest.as_chunks_mut::<4>().0) {
        *out = [r, g, b, 255];
    }
    Some(1)
}

/// A second sound-effect pass sometimes needs the exact pen texture with
/// no readable original phrase. Retain the nine full-resolution patches
/// and the same uneven tile boundaries as the reference RGBA blits.
pub fn swatch(width: usize, bytes: &[u8], output: &mut [u8]) -> Option<usize> {
    let (src, tail) = bytes.as_chunks::<3>();
    if width < 3
        || !tail.is_empty()
        || !src.len().is_multiple_of(width)
        || src.len() > MAX_PIXELS
        || output.len() != bytes.len()
    {
        return None;
    }
    let height = src.len() / width;
    if height < 3 {
        return None;
    }
    let target = output.as_chunks_mut::<3>().0;
    let corner = |i: usize| ((i % 3 * width).div_ceil(3), (i / 3 * height).div_ceil(3));
    for (i, j) in [5, 6, 7, 8, 4, 0, 1, 2, 3].into_iter().enumerate() {
        let (x, y) = corner(i);
        let (a, b) = corner(j);
        let w = ((i % 3 + 1) * width).div_ceil(3) - x;
        let h = ((i / 3 + 1) * height).div_ceil(3) - y;
        let copied_width = w.min(width - a);
        let copied_height = h.min(height - b);
        for dy in 0..h {
            let start = (y + dy) * width + x;
            let dest = &mut target[start..start + w];
            if dy >= copied_height {
                dest.fill([255; 3]);
                continue;
            }
            let from = (b + dy) * width + a;
            let (ink, paper) = dest.split_at_mut(copied_width);
            ink.copy_from_slice(&src[from..from + copied_width]);
            paper.fill([255; 3]);
        }
    }
    Some(1)
}
