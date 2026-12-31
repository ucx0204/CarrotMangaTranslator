//! Byte transport for the two inputs of the CPU artwork restorer.
//! Padded, planar floats are created inside the ONNX process. Only the
//! unpadded artwork and one coverage byte per pixel cross that boundary.

use crate::rgba::{Image, Pixel};
const SIDE: usize = 512;
const AREA: usize = SIDE * SIDE;
const MASK: u8 = 8;

/// The old input transformation ignored alpha. Reuse that lane of the
/// private resized copy for coverage, retaining all three premultiplied bytes.
pub fn pack(width: usize, mask: &[u8], image: &mut [u8]) -> Option<usize> {
    let ink = Image::new(width, mask)?;
    if width > SIDE || ink.height > SIDE || image.len() != mask.len() {
        return None;
    }
    for (out, src) in image.as_chunks_mut::<4>().0.iter_mut().zip(ink.pixels) {
        out[3] = src[0];
    }
    Some(1)
}

fn edge_copy(input: Image<'_>) -> bool {
    if input.width < 3 * input.height {
        return false;
    }
    let mut left = input.width;
    let mut right = 0;
    let mut top = input.height;
    let mut bottom = 0;
    for (y, row) in input.pixels.chunks_exact(input.width).enumerate() {
        let Some(first) = row.iter().position(|p| p[3] > MASK) else {
            continue;
        };
        top = top.min(y);
        bottom = y;
        left = left.min(first);
        right = right.max(row.iter().rposition(|p| p[3] > MASK).unwrap_or(first));
    }
    let h = input.height as f64;
    (right.saturating_sub(left) * 2 > input.width)
        && ((top * 2 > input.height && bottom as f64 >= 0.88 * h)
            || (top as f64 <= 0.12 * h && bottom * 2 < input.height))
}

// REFLECT_101 omits the outermost pixel on the way back. A long masthead
// touching one edge would repeat the lettering, so extend only that axis.
fn axis(length: usize, extend: bool) -> [usize; SIDE] {
    let center = (SIDE - length) / 2;
    if length == 1 {
        return [0; SIDE];
    }
    let period = 2 * (length - 1);
    std::array::from_fn(|i| {
        if extend {
            return i.saturating_sub(center).min(length - 1);
        }
        let v = i.abs_diff(center) % period;
        v.min(period - v)
    })
}

const UNIT: [f32; 256] = {
    let mut values = [0.; 256];
    let mut i = 0;
    while i < 256 {
        values[i] = (i as f64 / 255.) as f32;
        i += 1;
    }
    values
};

/// Build both tensors in one walk. The input order is B,G,R,coverage.
pub fn tensors(width: usize, packed: &[u8], rgb: &mut [f32], holes: &mut [f32]) -> Option<usize> {
    let source = Image::new(width, packed)?;
    if source.width > SIDE || source.height > SIDE || rgb.len() != 3 * AREA || holes.len() != AREA {
        return None;
    }
    let columns = axis(width, false);
    let rows = axis(source.height, edge_copy(source));
    let (red, rest) = rgb.split_at_mut(AREA);
    let (green, blue) = rest.split_at_mut(AREA);
    for (y, &sy) in rows.iter().enumerate() {
        let row = &source.pixels[sy * width..(sy + 1) * width];
        let start = y * SIDE;
        for (x, &sx) in columns.iter().enumerate() {
            let i = start + x;
            let [b, g, r, m] = row[sx];
            red[i] = UNIT[r as usize];
            green[i] = UNIT[g as usize];
            blue[i] = UNIT[b as usize];
            holes[i] = u8::from(m > MASK) as f32;
        }
    }
    Some(1)
}

#[inline]
fn value(v: f32) -> u8 {
    // Use the same widening as JS, including just below half levels.
    (f64::from(v) * 255. + 0.5) as u8
}

/// Validate the whole prediction even for a one-row crop, as a nonfinite
/// value anywhere in the padded input invalidates an inference result.
pub fn crop(width: usize, output: &[f32], bitmap: &mut [u8]) -> Option<usize> {
    if width == 0
        || width > SIDE
        || output.len() != AREA * 3
        || bitmap.is_empty()
        || !bitmap.len().is_multiple_of(width * 4)
    {
        return None;
    }
    let height = bitmap.len() / (width * 4);
    if height > SIDE {
        return None;
    }
    if output.iter().any(|x| !x.is_finite()) {
        return Some(0);
    }
    let left = (SIDE - width) / 2;
    let top = (SIDE - height) / 2;
    let pixels = &mut *bitmap.as_chunks_mut::<4>().0;
    for (y, row) in pixels.chunks_exact_mut(width).enumerate() {
        let src = (y + top) * SIDE + left;
        for (x, pixel) in row.iter_mut().enumerate() {
            let k = src + x;
            *pixel = [
                value(output[2 * AREA + k]),
                value(output[AREA + k]),
                value(output[k]),
                255,
            ];
        }
    }
    Some(1)
}

/// Write selected BGR only. The source owns alpha, including at antialiased edges.
pub fn stencil(width: usize, mask: &[u8], restored: &[u8], original: &mut [u8]) -> Option<usize> {
    let ink = Image::new(width, mask)?;
    if mask.len() != restored.len() || mask.len() != original.len() {
        return None;
    }
    let target: &mut [Pixel] = original.as_chunks_mut().0;
    for ((pixel, m), src) in target
        .iter_mut()
        .zip(ink.pixels)
        .zip(restored.as_chunks::<4>().0)
    {
        if m[0] > 127 {
            pixel[..3].copy_from_slice(&src[..3]);
        }
    }
    Some(1)
}
