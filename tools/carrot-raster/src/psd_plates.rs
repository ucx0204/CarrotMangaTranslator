//! RGB/8 PSD channel extraction and single-layer crops. Use the inflated
//! PNG rows as scratch for sparse text. Hidden RGB inside the crop is
//! retained even when the surrounding area is fully transparent.
use crate::{Rect, ocr::shape, rgba::Pixel, scanlines::restore};

/// Extract red and prove opacity/grayscale in one read. A grey RGB page
/// can reuse one compressed plane for all three channels.
pub fn channel(w: usize, rgba: &[u8], which: &[u8], out: &mut [u8]) -> Option<usize> {
    let &[index] = which else {
        return None;
    };
    let (pixels, tail) = rgba.as_chunks::<4>();
    shape(pixels.len(), w)?;
    if !tail.is_empty() || out.len() != pixels.len() {
        return None;
    }
    match index {
        0 => {
            let mut opacity = 255;
            let mut color = 0;
            for (v, &[r, g, b, a]) in out.iter_mut().zip(pixels) {
                *v = r;
                opacity &= a;
                color |= (r ^ g) | (r ^ b);
            }
            Some(if opacity != 255 {
                0
            } else if color == 0 {
                1
            } else {
                3
            })
        }
        1 | 2 => {
            for (v, p) in out.iter_mut().zip(pixels) {
                *v = p[index as usize];
            }
            Some(1)
        }
        _ => None,
    }
}

struct Extent {
    left: usize,
    top: usize,
    end: usize,
    bottom: usize,
    transparent: bool,
}

impl Extent {
    fn new(w: usize, h: usize) -> Self {
        Self {
            left: w,
            top: h,
            end: 0,
            bottom: 0,
            transparent: false,
        }
    }
    fn row(&mut self, y: usize, pixels: &[Pixel]) {
        let Some(first) = pixels.iter().position(|p| p[3] != 0) else {
            self.transparent = true;
            return;
        };
        let end = pixels.iter().rposition(|p| p[3] != 0).unwrap_or(first) + 1;
        self.left = self.left.min(first);
        self.end = self.end.max(end);
        self.top = self.top.min(y);
        self.bottom = y + 1;
        if !self.transparent {
            self.transparent = first > 0 || end < pixels.len() || pixels.iter().any(|p| p[3] == 0);
        }
    }
    fn write(self, words: &mut [u32]) -> Option<usize> {
        if self.end == 0 {
            return Some(0);
        }
        words.copy_from_slice(&[
            self.left as u32,
            self.top as u32,
            (self.end - self.left) as u32,
            (self.bottom - self.top) as u32,
        ]);
        Some(if self.transparent { 1 } else { 2 })
    }
}

pub fn frame(w: usize, rgba: &[u8], words: &mut [u32]) -> Option<usize> {
    let (pixels, tail) = rgba.as_chunks::<4>();
    let h = shape(pixels.len(), w)?;
    if !tail.is_empty() || words.len() != 4 {
        return None;
    }
    let mut extent = Extent::new(w, h);
    for (y, row) in pixels.chunks_exact(w).enumerate() {
        extent.row(y, row);
    }
    extent.write(words)
}

fn validate(w: usize, len: usize) -> Option<(usize, usize)> {
    let pitch = w.checked_mul(4)?.checked_add(1)?;
    let h = len.checked_div(pitch)?;
    if !len.is_multiple_of(pitch) || shape(w.checked_mul(h)?, w)? != h {
        return None;
    }
    Some((pitch, h))
}

/// All filters are validated before a byte is changed. Skip the common
/// transparent Up runs without allocating an additional RGBA page.
pub fn decode(w: usize, rows: &mut [u8], words: &mut [u32]) -> Option<usize> {
    let (pitch, h) = validate(w, rows.len())?;
    if words.len() != 4 || rows.chunks_exact(pitch).any(|row| row[0] > 4) {
        return None;
    }
    let mut extent = Extent::new(w, h);
    let mut scratch = vec![0; pitch - 1];
    let mut blank = true;
    for y in 0..h {
        let (prev, rest) = rows.split_at_mut(y * pitch);
        let (filter, current) = rest[..pitch].split_first_mut()?;
        if (blank || *filter <= 1) && crate::psd_proof::all_zero(current) {
            blank = true;
            extent.transparent = true;
            continue;
        }
        if *filter != 0 {
            let previous = if blank {
                &[][..]
            } else {
                &prev[prev.len() - pitch + 1..]
            };
            restore::<4, 4>(*filter, current, previous, &mut scratch);
            current.copy_from_slice(&scratch);
        }
        blank = crate::psd_proof::all_zero(current);
        if blank {
            extent.transparent = true;
            continue;
        }
        extent.row(y, current.as_chunks::<4>().0);
    }
    extent.write(words)
}

pub fn crop(w: usize, rows: &[u8], words: &[u32], out: &mut [u8]) -> Option<usize> {
    let (pitch, h) = validate(w, rows.len())?;
    let rect = Rect::read(words)?;
    if words.len() != 4 || !rect.inside(w, h) || rect.pixels()? * 4 != out.len() {
        return None;
    }
    for (y, dst) in rect.rows().zip(out.chunks_exact_mut(4 * rect.w)) {
        let start = y * pitch + 1 + 4 * rect.x;
        dst.copy_from_slice(&rows[start..start + 4 * rect.w]);
    }
    Some(1)
}
