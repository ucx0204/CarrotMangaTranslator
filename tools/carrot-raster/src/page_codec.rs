//! Lossless rows for untagged, opaque editor bitmaps. Choose a representation
//! over the entire page before allocating scanlines. A single coloured dot is
//! significant, even when the rest of the scan is neutral paper.
use crate::{rgba::Pixel, scanlines::paeth};

pub fn channels(width: usize, bgra: &[u8]) -> Option<usize> {
    let (pixels, tail) = bgra.as_chunks::<4>();
    if width == 0 || pixels.is_empty() || !tail.is_empty() || !pixels.len().is_multiple_of(width) {
        return None;
    }
    // Accumulate rather than exit on the first colour. This allows auto-vectorisation
    // and keeps the opacity proof valid for a page with a transparent last pixel.
    let mut chroma = 0;
    let mut alpha = 255;
    for &[b, g, r, a] in pixels {
        chroma |= (r ^ g) | (b ^ g);
        alpha &= a;
    }
    Some(if alpha != 255 {
        0
    } else if chroma == 0 {
        1
    } else {
        3
    })
}

#[inline]
fn cost(v: u8, predictor: u8) -> u32 {
    let d = v.wrapping_sub(predictor) as i8;
    // A zero produces a run. A small signed residual is cheap even where
    // the direction flips repeatedly at a screentone boundary.
    if d == 0 {
        0
    } else {
        10 - d.unsigned_abs().leading_zeros()
    }
}

// Sample only the filter decision. Every output pixel uses the original
// 8-bit channels. Rotate the sampling phase to avoid locking to a dot grid.
fn predict(row: &[Pixel], prev: &[Pixel], y: usize, rgb: bool) -> u8 {
    if prev.is_empty() || row.len() < 24 {
        return 1;
    }
    let mut scores = [0u32; 5];
    let step = 1 + row.len() / 83;
    for i in (1 + y % step..row.len()).step_by(step) {
        let v = row[i][1];
        let l = row[i - 1][1];
        let t = prev[i][1];
        scores[0] += cost(v, 0);
        scores[1] += cost(v, l);
        scores[2] += cost(v, t);
        if rgb {
            scores[3] += cost(v, ((u16::from(l) + u16::from(t)) >> 1) as u8);
            scores[4] += cost(v, paeth(l, t, prev[i - 1][1]));
        }
    }
    let mut kind = 0;
    for k in 1..if rgb { 5 } else { 3 } {
        if scores[k] < scores[kind] {
            kind = k;
        }
    }
    kind as u8
}

fn gray(row: &[Pixel], prev: &[Pixel], dst: &mut [u8]) {
    match dst[0] {
        1 => {
            dst[1] = row[0][0];
            for ((v, pixel), left) in dst[2..].iter_mut().zip(&row[1..]).zip(row) {
                *v = pixel[0].wrapping_sub(left[0]);
            }
        }
        2 => {
            for ((v, pixel), up) in dst[1..].iter_mut().zip(row).zip(prev) {
                *v = pixel[0].wrapping_sub(up[0]);
            }
        }
        _ => {
            for (v, pixel) in dst[1..].iter_mut().zip(row) {
                *v = pixel[0];
            }
        }
    }
}

fn color<const FILTER: u8>(row: &[Pixel], prev: &[Pixel], dst: &mut [u8]) {
    let mut left = [0; 4];
    let mut corner = [0; 4];
    for (i, (pixel, rgb)) in row.iter().zip(dst[1..].as_chunks_mut::<3>().0).enumerate() {
        // The first row always uses Sub.
        let up = if FILTER >= 2 { prev[i] } else { [0; 4] };
        for c in 0..3 {
            let predictor = match FILTER {
                1 => left[c],
                2 => up[c],
                3 => ((u16::from(left[c]) + u16::from(up[c])) >> 1) as u8,
                4 => paeth(left[c], up[c], corner[c]),
                _ => 0,
            };
            rgb[2 - c] = pixel[c].wrapping_sub(predictor);
        }
        corner = up;
        left = *pixel;
    }
}

/// The output length selects grayscale or RGB. Recheck the input here
/// as this function is also callable independently of the allocation pass.
pub fn rows(width: usize, bgra: &[u8], out: &mut [u8]) -> Option<usize> {
    let channels = channels(width, bgra)?;
    if channels == 0 {
        return None;
    }
    let pixels = bgra.as_chunks::<4>().0;
    let stride = width * channels + 1;
    if out.len() != stride * (pixels.len() / width) {
        return None;
    }
    let mut previous: &[Pixel] = &[];
    for (y, (row, line)) in pixels
        .chunks_exact(width)
        .zip(out.chunks_exact_mut(stride))
        .enumerate()
    {
        line[0] = predict(row, previous, y, channels == 3);
        if channels == 1 {
            gray(row, previous, line);
        } else {
            match line[0] {
                1 => color::<1>(row, previous, line),
                2 => color::<2>(row, previous, line),
                3 => color::<3>(row, previous, line),
                4 => color::<4>(row, previous, line),
                _ => color::<0>(row, previous, line),
            }
        }
        previous = row;
    }
    Some(channels)
}
