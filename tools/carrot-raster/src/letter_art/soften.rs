//! Separable print shadows and white backing. Accumulate in f64, rounding
//! to f32 between axes just like the two transposed JS passes.
use crate::{
    rgba::{Image, Pixel},
    sound_contour::depth,
};

fn horizontal(src: &mut [f32], row: &mut [f32], radius: usize, divisor: f64) {
    let mut sum: f64 = src.iter().take(radius).map(|&v| f64::from(v)).sum();
    for (x, v) in row.iter_mut().enumerate() {
        if x + radius < src.len() {
            sum += f64::from(src[x + radius]);
        }
        if x > radius {
            sum -= f64::from(src[x - radius - 1]);
        }
        *v = (sum / divisor) as f32;
    }
    src.copy_from_slice(row);
}

/// A row is needed once more, when it leaves the vertical window.
/// Save the previous r+1 rows instead of a second full-size float grid.
fn diffuse(pixels: &mut [f32], w: usize, radius: usize) {
    let h = pixels.len() / w;
    let divisor = (2 * radius + 1) as f64;
    let mut buffer = vec![0_f32; (radius + 1).min(h) * w];
    let mut totals = vec![0_f64; w];
    for _ in 0..3 {
        for row in pixels.chunks_exact_mut(w) {
            horizontal(row, &mut buffer[..w], radius, divisor);
        }
        totals.fill(0.);
        for row in pixels.chunks_exact(w).take(radius) {
            for (sum, &v) in totals.iter_mut().zip(row) {
                *sum += f64::from(v);
            }
        }
        for y in 0..h {
            let at = y * w;
            let slot = (y % (radius + 1)) * w;
            let old = &mut buffer[slot..slot + w];
            if y + radius < h {
                let start = at + radius * w;
                for (sum, &v) in totals.iter_mut().zip(&pixels[start..start + w]) {
                    *sum += f64::from(v);
                }
            }
            if y > radius {
                for (sum, &v) in totals.iter_mut().zip(old.iter()) {
                    *sum -= f64::from(v);
                }
            }
            let row = &mut pixels[at..at + w];
            old.copy_from_slice(row);
            for (dst, sum) in row.iter_mut().zip(&totals) {
                *dst = (sum / divisor) as f32;
            }
        }
    }
}

fn apply_light(p: &mut Pixel, light: f64, gain: f64) {
    let a = (0.5 + (f64::from(p[3]) / 255. - 0.5) * gain).clamp(0., 1.);
    let glow = light * (1. - a);
    if glow > 0. {
        for c in &mut p[..3] {
            *c = ((f64::from(*c) * a + glow * 255.) / (a + glow)).round() as u8;
        }
    }
    p[3] = ((a + glow) * 255.).round() as u8;
}

/// Diffuse the backing independently of the letter edges. The per-row
/// reach and contrast have already been resolved by the title planner.
pub fn title_light(
    w: usize,
    mask: &[u8],
    reach: &[f32],
    gain: &[f32],
    layer: &mut [u8],
) -> Option<usize> {
    let image = Image::new(w, layer)?;
    let h = image.height;
    if mask.len() != image.pixels.len()
        || mask.len() > 4_000_000
        || reach.len() != h
        || gain.len() != h
        || reach.iter().chain(gain).any(|v| !v.is_finite())
    {
        return None;
    }
    let mut lit = vec![0_f32; mask.len()];
    {
        let distances = depth(mask, w, false)?;
        for ((r, d), &limit) in lit
            .chunks_exact_mut(w)
            .zip(distances.chunks_exact(w))
            .zip(reach)
        {
            let top = f64::from(limit) * 0.535;
            for (dst, &v) in r.iter_mut().zip(d) {
                *dst = (top - f64::from(v) / 12. + 0.5).clamp(0., 1.) as f32;
            }
        }
    }
    let radius = ((h as f64 * 0.0135).round() as usize).max(1);
    diffuse(&mut lit, w, radius);
    let pixels = layer.as_chunks_mut::<4>().0;
    for ((row, intensity), &factor) in pixels
        .chunks_exact_mut(w)
        .zip(lit.chunks_exact(w))
        .zip(gain)
    {
        for (pixel, &level) in row.iter_mut().zip(intensity) {
            if f64::from(level) > 0.003 {
                apply_light(pixel, f64::from(level), f64::from(factor));
            }
        }
    }
    Some(1)
}

struct Shadow {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    pad: usize,
    width: usize,
    height: usize,
    radius: usize,
    edge: f64,
    gain: f64,
    color: [f64; 3],
    keyline: bool,
}

impl Shadow {
    fn read(image: Image<'_>, settings: &[f64]) -> Option<Self> {
        let &[x, y, w, h, r, glow, edge, red, green, blue] = settings else {
            return None;
        };
        if settings.iter().any(|v| !v.is_finite())
            || x < 0.
            || y < 0.
            || x > 65535.
            || y > 65535.
            || !(0.0..=65535.).contains(&w)
            || !(0.0..=65535.).contains(&h)
            || !(1.0..=8192.).contains(&r)
            || r.fract() != 0.
            || !matches!(edge, 0. | 1.)
        {
            return None;
        }
        let radius = r as usize;
        let pad = radius * 3 + 2;
        let width = w.ceil() as usize + 2 * pad + 2;
        let height = h.ceil() as usize + 2 * pad + 2;
        if width * height > 4_000_000 {
            return None;
        }
        Some(Self {
            left: x.floor() as usize,
            top: y.floor() as usize,
            right: image.width.min((x + w).ceil() as usize),
            bottom: image.height.min((y + h).ceil() as usize),
            pad,
            width,
            height,
            radius,
            edge: r.max((r * 2.2).min((w * h).sqrt() * 0.112)),
            gain: if glow < 0.1 { 5.25 } else { 2.75 },
            color: [red, green, blue],
            keyline: edge == 1.,
        })
    }

    // A diffuse shadow reads the normalized values directly. Retain a
    // separate byte plane only for an independently measured keyline.
    fn mask<T: Copy>(&self, image: Image<'_>, blank: T, map: impl Fn(u8) -> T) -> Option<Vec<T>> {
        let mut out = Vec::new();
        let n = self.width * self.height;
        out.try_reserve_exact(n).ok()?;
        out.resize(n, blank);
        for y in self.top..self.bottom {
            let dst = (y - self.top + self.pad) * self.width + self.pad;
            for x in self.left..self.right {
                out[dst + x - self.left] = map(image.pixels[y * image.width + x][3]);
            }
        }
        Some(out)
    }

    fn render(&self, image: Image<'_>, layer: &mut [Pixel]) -> Option<()> {
        let level = |a: u8| (f64::from(a) / 255.) as f32;
        let (mut mask, distances) = if self.keyline {
            let alpha = self.mask(image, 0, |a| a)?;
            let d = depth(&alpha, self.width, false)?;
            (alpha.into_iter().map(level).collect(), Some(d))
        } else {
            (self.mask(image, 0., level)?, None)
        };
        diffuse(&mut mask, self.width, self.radius);
        let rgb = self.color.map(|v| v as u8);
        let exact = rgb.map(f64::from) == self.color;
        for j in self.pad.saturating_sub(self.top)..self.height {
            let y = self.top + j - self.pad;
            if y >= image.height {
                break;
            }
            for i in self.pad.saturating_sub(self.left)..self.width {
                let x = self.left + i - self.pad;
                if x >= image.width {
                    break;
                }
                let k = j * self.width + i;
                let edge = distances.as_ref().map_or(0., |d| {
                    (self.edge * 0.95 + 0.88 - f64::from(d[k]) / 12.).min(1.)
                });
                let a = edge.max((f64::from(mask[k]) * self.gain).min(0.99));
                if a < 0.004 {
                    continue;
                }
                let pixel = &mut layer[y * image.width + x];
                // On transparent paper the straight RGB is exactly the
                // shadow color. Fractional tints keep the original rounding.
                if exact && pixel[3] == 0 {
                    *pixel = [rgb[0], rgb[1], rgb[2], (255. * a).round() as u8];
                    continue;
                }
                let b = (1. - a) * f64::from(pixel[3]) / 255.;
                for (dst, color) in pixel.iter_mut().zip(self.color) {
                    *dst = ((color * a + f64::from(*dst) * b) / (a + b)).round() as u8;
                }
                pixel[3] = (255. * (a + b)).round() as u8;
            }
        }
        Some(())
    }
}

pub fn column_shadow(w: usize, ink: &[u8], settings: &[f64], layer: &mut [u8]) -> Option<usize> {
    if ink.len() != layer.len() {
        return None;
    }
    let image = Image::new(w, ink)?;
    Shadow::read(image, settings)?.render(image, layer.as_chunks_mut::<4>().0)?;
    Some(1)
}
