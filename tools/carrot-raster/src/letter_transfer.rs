//! Composite transparent references on white. Recover the contrast of
//! downsampled text independently of the keyline around small strokes.
use crate::{
    components::plane,
    lettering::grow_alpha,
    rgba::{Image, Pixel},
};

pub fn flatten(w: usize, pixels: &mut [u8]) -> Option<usize> {
    Image::new(w, pixels)?;
    for px in pixels.as_chunks_mut::<4>().0 {
        let a = u16::from(px[3]);
        if a == 255 {
            continue;
        }
        for v in &mut px[..3] {
            *v = (255 - a + (a * u16::from(*v) + 127) / 255) as u8;
        }
        px[3] = 255;
    }
    Some(1)
}

pub fn contrast(w: usize, pixels: &mut [u8]) -> Option<usize> {
    Image::new(w, pixels)?;
    let mut table = [0u8; 256];
    for (i, value) in table.iter_mut().enumerate() {
        *value = ((i as f64 - 127.5) * 1.3 + 127.5).round() as u8;
    }
    for pixel in pixels.as_chunks_mut::<4>().0 {
        let a = table[pixel[3] as usize];
        if a == 0 {
            *pixel = [0; 4]
        } else {
            pixel[3] = a
        }
    }
    Some(1)
}

// The original detector deliberately examines the flattened neighbours
// at row seams too. Do not wrap a nonexistent pixel at either end.
fn open_paper(ink: &[u8], i: usize, w: usize) -> f64 {
    let across = |delta: usize| {
        if delta > i || i + delta >= ink.len() {
            0
        } else {
            ink[i - delta].min(ink[i + delta])
        }
    };
    let valley = across(1)
        .max(across(w))
        .max(across(w - 1))
        .max(across(w + 1));
    (1.0 - (f64::from(valley) - f64::from(ink[i])) / 110.0).clamp(0.0, 1.0)
}

fn weight(pixels: &[Pixel], ink: &mut [u8], density: f64) -> f64 {
    let mut mass = 0u64;
    let mut core = 0u64;
    for (&[r, g, b, a], v) in pixels.iter().zip(ink.iter_mut()) {
        if r != g || r != b {
            return 0.0;
        }
        let value = (u64::from(255 - r) * u64::from(a) + 127) / 255;
        *v = value as u8;
        mass += value;
        core += value * value;
    }
    if mass == 0 {
        return 0.0;
    }
    let strength = core as f64 / (255 * mass) as f64;
    if strength >= 0.78 {
        return 0.0;
    }
    let ratio = 255.0 * density * ink.len() as f64 / mass as f64;
    (2.1 * (0.8 - strength) + 0.42 * (ratio - 0.9)).clamp(0.45, 0.85)
        * ((0.8 - strength) * 10.0).min(1.0)
}

pub fn small(w: usize, settings: &[f64], pixels: &mut [u8]) -> Option<usize> {
    let &[density] = settings else {
        return None;
    };
    if !density.is_finite() {
        return None;
    }
    let image = Image::new(w, pixels)?;
    let mut ink = plane(image.pixels.len())?;
    let gain = weight(image.pixels, &mut ink, density);
    if gain == 0.0 {
        return Some(0);
    }
    let mut rim = plane(ink.len())?;
    if !grow_alpha(&ink, w, 2, &mut rim) {
        return None;
    }
    for (i, px) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let a = px[3].max((f64::from(rim[i]) * 1.85).round() as u8);
        if a == 0 {
            continue;
        }
        let alpha = f64::from(a);
        let v = if ink[i] == 0 {
            0.0
        } else {
            alpha.min(f64::from(ink[i]) * (1.0 + gain * open_paper(&ink, i, w)))
        };
        let shade = (255.0 - 255.0 * v / alpha).round() as u8;
        *px = [shade, shade, shade, a];
    }
    Some(1)
}
