//! Identify connected strokes that actually disappeared in the erased
//! reference. Preserve closed counters even when a background line crossed
//! the source lettering.
use crate::{
    letter_grid::interiors,
    rgba::{Image, Pair},
    stroke::{enclosed, ink_pixels},
};

pub fn evidence(
    w: usize,
    src: &[u8],
    clean: &[u8],
    mask: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    if mask.len() != pair.art.pixels.len() || stats.len() != 3 {
        return None;
    }
    let (mut ink, mut changed, mut reverse) = (0, 0, 0);
    for ((p, q), pixel) in pair.art.pixels.iter().zip(pair.paper).zip(mask) {
        if Pair::chroma(p) > 40 {
            return Some(0);
        }
        let v = p[1];
        let delta = i16::from(q[1]) - i16::from(v);
        *pixel = if v < 122 {
            ink += 1;
            255
        } else {
            0
        };
        if v < 75 && delta > 50 {
            changed += 1;
        }
        if v > 193 && delta < -50 {
            reverse += 1;
        }
    }
    stats.copy_from_slice(&[ink, changed, reverse]);
    Some(1)
}

pub fn select(
    w: usize,
    src: &[u8],
    clean: &[u8],
    mask: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    if mask.len() != pair.art.pixels.len() || stats.len() != 2 {
        return None;
    }
    let min = 16.max((mask.len() as f64 * 0.0006).ceil() as usize);
    let mut pending: Vec<_> = mask.iter().map(|&b| u8::from(b >= 128)).collect();
    let (mut covered, mut votes) = (0, 0);
    let mut selected = vec![0; mask.len()];
    interiors(&mut pending, w, min, |part, runs| {
        let removed = ink_pixels(runs)
            .filter(|&i| {
                let before = pair.art.pixels[i][1];
                i16::from(pair.paper[i][1]) - i16::from(before) > 42
            })
            .count();
        if (removed as f64) < part.area as f64 * 0.31 {
            return;
        }
        covered += part.area;
        votes += removed;
        for run in runs {
            selected[run.range()].fill(255);
        }
    })?;
    mask.copy_from_slice(&selected);
    stats.copy_from_slice(&[covered as u32, votes as u32]);
    Some(1)
}

pub fn preserve(w: usize, src: &[u8], mask: &[u8], result: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if mask.len() != image.pixels.len() || result.len() != src.len() {
        return None;
    }
    let filled = enclosed(mask, w)?;
    for ((dest, pixel), on) in result
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(image.pixels)
        .zip(filled)
    {
        *dest = if on != 0 { *pixel } else { [255; 4] };
    }
    Some(1)
}
