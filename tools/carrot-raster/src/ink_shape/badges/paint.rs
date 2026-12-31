//! Inset ink shading and the flat colour behind rebuilt circular labels.
use crate::{ownership::length, rgba::Image};

pub fn shade(width: usize, mask: &[u8], settings: &[f64], layer: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, mask)?;
    let &[intensity, distance] = settings else {
        return None;
    };
    if mask.len() != layer.len()
        || !(0.0..=1.).contains(&intensity)
        || distance < 1.
        || distance.fract() != 0.
    {
        return None;
    }
    let d = distance as usize;
    if d >= width || d >= image.height {
        return Some(1);
    }
    let dst = layer.as_chunks_mut::<4>().0;
    let offset = d * (width + 1);
    for y in 0..image.height - d {
        let start = y * width;
        for (x, p) in dst[start..start + width - d].iter_mut().enumerate() {
            let opacity = image.pixels[start + x][3];
            if opacity == 0 || p[1] > 174 {
                continue;
            }
            let inner = f64::from(image.pixels[start + x + offset][3]) / 255.;
            let ink = 1. - (1. - inner) * intensity * f64::from(opacity) / 255.;
            for v in &mut p[..3] {
                *v = (f64::from(*v) * ink).round() as u8;
            }
        }
    }
    Some(1)
}

pub fn discs(width: usize, settings: &[f64], layer: &mut [u8]) -> Option<usize> {
    let height = Image::new(width, layer)?.height;
    let (&[cy, radius, r, g, b, linked], centers) = settings.split_at_checked(6)? else {
        return None;
    };
    let (&first, &last) = (centers.first()?, centers.last()?);
    if radius <= 0.
        || settings.iter().any(|v| !v.is_finite() || v.abs() > 1e7)
        || ![r, g, b].iter().all(|v| (0.0..=255.).contains(v))
        || !matches!(linked, 0. | 1.)
    {
        return None;
    }
    let left = (first - radius - 1.).floor() as usize;
    let right = width.min((last + radius + 1.).ceil() as usize);
    let top = (cy - radius - 1.).floor() as usize;
    let bottom = height.min((cy + radius + 1.).ceil() as usize);
    if left >= right || top >= bottom {
        return Some(1);
    }
    if centers.len() > (64 << 20) / ((right - left) * (bottom - top)) {
        return None;
    }
    let dst = layer.as_chunks_mut::<4>().0;
    for y in top..bottom {
        let dy = y as f64 + 0.5 - cy;
        for (x, pixel) in (left..right).zip(&mut dst[y * width + left..y * width + right]) {
            let mut depth = if linked == 1. && (first..=last).contains(&(x as f64)) {
                radius * 0.095 - dy.abs()
            } else {
                -1.
            };
            for &cx in centers {
                let dx = x as f64 + 0.5 - cx;
                if dx.abs() <= radius + 0.5 {
                    depth = depth.max(radius - length(dx, dy));
                }
            }
            if depth <= -0.5 {
                continue;
            }
            let a = f64::from(pixel[3]) / 255.;
            let under = (1. - a) * (depth + 0.5).min(1.);
            for (v, ink) in pixel[..3].iter_mut().zip([r, g, b]) {
                *v = ((f64::from(*v) * a + ink * under) / (a + under)).round() as u8;
            }
            pixel[3] = ((a + under) * 255.).round() as u8;
        }
    }
    Some(1)
}
