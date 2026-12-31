//! Continuous ink and rim fields. Split palettes, custom pigments and
//! projected outlines keep their existing renderer callbacks.
use crate::{Rect, rgba::Image};

struct Field<'a> {
    frame: Rect,
    nx: usize,
    ny: usize,
    points: &'a [[u8; 6]],
}

impl<'a> Field<'a> {
    fn read(width: usize, n: usize, values: &'a [u8], spec: &[u32]) -> Option<Self> {
        let frame = Rect::read(spec)?;
        let &[nx, ny] = spec.get(4..)? else {
            return None;
        };
        let (nx, ny) = (nx as usize, ny as usize);
        let (points, tail) = values.as_chunks::<6>();
        if width == 0
            || n > 16 << 20
            || !n.is_multiple_of(width)
            || !frame.inside(width, n / width)
            || !(1..=256).contains(&nx)
            || !(1..=256).contains(&ny)
            || !tail.is_empty()
            || points.len() != (nx + 1) * (ny + 1)
        {
            return None;
        }
        Some(Self {
            frame,
            nx,
            ny,
            points,
        })
    }
    #[inline]
    fn sample<const N: usize>(&self, x: usize, y: usize) -> [f64; N] {
        let sx = (x as f64 + 0.5) / self.frame.w as f64 * self.nx as f64;
        let sy = (y as f64 + 0.5) / self.frame.h as f64 * self.ny as f64;
        let (i, j) = (sx as usize, sy as usize);
        let (fx, fy) = (sx - i as f64, sy - j as f64);
        let stride = self.nx + 1;
        let at = i + j * stride;
        std::array::from_fn(|c| {
            let line = |p: usize| {
                let a = f64::from(self.points[p][c]);
                a + fx * (f64::from(self.points[p + 1][c]) - a)
            };
            let upper = line(at);
            upper + fy * (line(at + stride) - upper)
        })
    }
}

pub fn guide(w: usize, mask: &[u8], values: &[u8], spec: &[u32], out: &mut [u8]) -> Option<usize> {
    let (geometry, flags) = spec.split_at_checked(6)?;
    let &[invert @ 0..=1, chroma @ 0..=1] = flags else {
        return None;
    };
    let field = Field::read(w, mask.len(), values, geometry)?;
    if field.frame != Image::new(w, out)?.full() || mask.len() != field.frame.pixels()? {
        return None;
    }
    let matte = if chroma == 1 {
        [0, 255, 0, 255]
    } else {
        [255; 4]
    };
    for (i, (&a, pixel)) in mask.iter().zip(out.as_chunks_mut::<4>().0).enumerate() {
        *pixel = matte;
        if a == 0 {
            continue;
        }
        let color = field.sample::<3>(i % w, i / w);
        for (j, v) in color.into_iter().enumerate() {
            let ink = if invert == 1 { 255. - v } else { v };
            let paper = f64::from(matte[j]);
            pixel[j] = (paper + (ink - paper) * f64::from(a) / 255.).round() as u8;
        }
    }
    Some(1)
}

pub fn paint(
    w: usize,
    mask: &[u8],
    values: &[u8],
    (spec, settings): (&[u32], &[f64]),
    model: &[u8],
    distances: &[u16],
    out: &mut [u8],
) -> Option<usize> {
    let (geometry, flags) = spec.split_at_checked(6)?;
    let &[white @ 0..=1, soft @ 0..=1] = flags else {
        return None;
    };
    let field = Field::read(w, mask.len(), values, geometry)?;
    let f = field.frame;
    let &[rim, blur, outer, bloom, inset] = settings else {
        return None;
    };
    if settings
        .iter()
        .any(|v| !v.is_finite() || *v < 0. || *v > 65535.)
        || blur == 0.
        || distances.len() != mask.len()
        || out.len() != 4 * f.pixels()?
    {
        return None;
    }
    let model = match model.len() {
        1 => None,
        n if n == 4 * mask.len() => Some(model.as_chunks::<4>().0),
        _ => return None,
    };
    let limit = rim + outer + blur + 0.5;
    let strength = if outer != 0. { 0.18 } else { 0.76 };
    let (pixels, _) = out.as_chunks_mut::<4>();
    for (y, row) in pixels.chunks_exact_mut(f.w).enumerate() {
        let offset = (y + f.y) * w + f.x;
        for (x, pixel) in row.iter_mut().enumerate() {
            let i = offset + x;
            let distance = f64::from(distances[i]) / 12.;
            if mask[i] == 0 && distance > limit {
                continue;
            }
            let a = f64::from(mask[i]) / 255.;
            let margin = x.min(y).min(f.w - 1 - x).min(f.h - 1 - y);
            let fade = ((margin as f64 - 1.) / rim.max(2.)).clamp(0., 1.);
            let falloff = ((limit - distance) / blur).clamp(0., 1.);
            let halo = if soft != 0 {
                falloff * (1. + 1.64 * bloom * (1. - falloff))
            } else {
                1.
            };
            let weight = a + (1. - a) * fade * falloff * halo;
            if weight < 0.003 {
                continue;
            }
            let color = field.sample::<6>(x, y);
            let band = if outer != 0. {
                (distance - inset).clamp(0., 1.)
            } else {
                0.
            };
            for j in 0..3 {
                let base = color[j];
                let diffuse = color[j + 3];
                let rim = if white != 0 {
                    diffuse * 0.42 + 255. * 0.58
                } else {
                    diffuse + (base - diffuse) * band
                };
                // Transparent pixels can carry a residual in straight RGBA.
                let delta = model.map_or(0., |m| f64::from(m[i][j]) - base);
                let body = base + delta.clamp(-28., 28.) * strength;
                pixel[j] = ((body * a + rim * (weight - a)) / weight).round() as u8;
            }
            // Match Buffer assignment if a strongly blooming halo exceeds 1.
            pixel[3] = (255. * weight).round() as u32 as u8;
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn short_fields_and_clipped_frames_leave_the_destination_alone() {
        let mut layer = [91; 4 * 20];
        let args = [0, 0, 5, 4, 1, 1, 0, 1];
        assert_eq!(guide(5, &[250; 20], &[128; 23], &args, &mut layer), None);
        let effects = [1., 1., 0., 0., 1.];
        for frame in [args, [1, 0, 5, 4, 1, 1, 0, 1], [0, 0, 5, 4, 0, 1, 0, 1]] {
            assert_eq!(
                paint(
                    5,
                    &[250; 20],
                    &[128; 24],
                    (&frame, &effects),
                    &[0],
                    &[0; 19],
                    &mut layer
                ),
                None
            );
        }
        assert_eq!(layer, [91; 4 * 20]);
    }
}
