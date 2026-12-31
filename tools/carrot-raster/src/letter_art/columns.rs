//! Model-conditioned pen pressure and colour transfer on a title cell.
//! Keep the source glyph alpha separate from the model's inferred colour.
use super::Cell;
use crate::rgba::{Image, Pixel};

pub fn model_pen(
    w: usize,
    model: &[u8],
    alpha: &[u8],
    settings: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let image = Image::new(w, model)?;
    let cell = Cell::read(settings)?;
    let &[width, red, green, blue] = settings.get(4..)? else {
        return None;
    };
    if out.len() != 5 || width.fract() != 0. || settings.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let sheet = Image::new(width as usize, alpha)?;
    let (mut total, mut weight, mut tone, mut hits) = (0., 0., 0., 0.);
    let mut colors = [0.; 3];
    cell.visit(image, |x, y, k| {
        let value = image.pixels[k][1];
        let i = y * sheet.height / image.height * sheet.width + x * sheet.width / image.width;
        let coverage = f64::from(sheet.pixels[i][3]) / 255.;
        let strength = f64::from(if green > 138. { value } else { 255 - value }) / 255.;
        weight += strength;
        total += coverage;
        tone += coverage * strength;
        if strength > 0.64 && coverage > 0.5 {
            for (channel, value) in colors.iter_mut().zip(image.pixels[k]) {
                *channel += f64::from(value);
            }
            hits += 1.;
        }
    });
    let denominator = total.max(1.);
    out[0] = (weight / denominator).clamp(0.65, 1.75);
    out[1] = tone / denominator;
    let range = red.max(green).max(blue) - red.min(green).min(blue);
    let mix = if range > 36. { 0.085 } else { 0.28 };
    for ((dst, v), color) in out[2..].iter_mut().zip([red, green, blue]).zip(colors) {
        *dst = if hits > 0. {
            f64::from((v * (1. - mix) + (color / hits) * mix).round() as u8)
        } else {
            v
        };
    }
    Some(1)
}

struct Gradient<'a> {
    colors: &'a [[u8; 6]],
    nx: usize,
    ny: usize,
    left: f64,
    width: f64,
    shift: [f64; 3],
}

impl<'a> Gradient<'a> {
    fn read(params: &[f64], bytes: &'a [u8], ink: [f64; 3]) -> Option<Self> {
        let &[nx, ny, left, width, r, g, b] = params else {
            return None;
        };
        let valid = |n: f64| n.fract() == 0. && (1.0..=512.).contains(&n);
        if !valid(nx) || !valid(ny) || left.abs() > 1e7 || width.abs() > 1e7 {
            return None;
        }
        let (nx, ny) = (nx as usize, ny as usize);
        let (colors, tail) = bytes.as_chunks::<6>();
        if !tail.is_empty() || colors.len() != (nx + 1) * (ny + 1) {
            return None;
        }
        Some(Self {
            colors,
            nx,
            ny,
            left,
            width,
            shift: [ink[0] - r, ink[1] - g, ink[2] - b],
        })
    }
    fn at(&self, u: f64, v: f64) -> [f64; 3] {
        let sx = (self.left + u * self.width).clamp(0., 0.9999) * self.nx as f64;
        let sy = v.clamp(0., 0.9999) * self.ny as f64;
        let (x, y) = (sx as usize, sy as usize);
        let fx = sx - x as f64;
        let fy = sy - y as f64;
        let i = y * (self.nx + 1) + x;
        let j = i + self.nx + 1;
        std::array::from_fn(|c| {
            let line = |p: usize| {
                let value = f64::from(self.colors[p][c]);
                value + fx * (f64::from(self.colors[p + 1][c]) - value)
            };
            let upper = line(i);
            upper + fy * (line(j) - upper) + self.shift[c]
        })
    }
}

struct Paint<'a> {
    cell: Cell,
    ink: [f64; 3],
    shade: f64,
    panel: bool,
    gradient: Option<Gradient<'a>>,
}

impl Paint<'_> {
    fn pixel(&self, dst: &mut Pixel, a: f64, x: usize, y: usize) {
        let bg = (1. - a)
            * if self.panel {
                1.
            } else {
                f64::from(dst[3]) / 255.
            };
        if a + bg < 0.004 {
            return;
        }
        let paint = match &self.gradient {
            Some(gradient) if a != 0. => {
                let u = (x as f64 + 0.5 - self.cell.x) / self.cell.w;
                let v = (y as f64 + 0.5 - self.cell.y) / self.cell.h;
                gradient.at(u, v)
            }
            _ => self.ink,
        };
        for (v, tone) in dst.iter_mut().zip(paint) {
            let body = tone + self.shade * if tone > 140. { -2. } else { 3. };
            let panel = if self.panel { 0. } else { f64::from(*v) };
            *v = ((body * a + panel * bg) / (a + bg)).round() as u8;
        }
        dst[3] = ((a + bg) * 255.).round() as u8;
    }
}

/// The host supplies 256 exact powers for the selected gain. Do not
/// substitute a platform powf for V8's antialiasing curve.
pub fn title_cell(
    w: usize,
    mask: &[u8],
    settings: &[f64],
    alpha: &[f64],
    colors: &[u8],
    layer: &mut [u8],
) -> Option<usize> {
    let image = Image::new(w, mask)?;
    if layer.len() != mask.len()
        || alpha.len() != 256
        || alpha.iter().any(|v| !(0.0..=1.0).contains(v))
        || settings.iter().any(|v| !v.is_finite())
    {
        return None;
    }
    let cell = Cell::read(settings)?;
    let &[shade, red, green, blue, panel] = settings.get(4..9)? else {
        return None;
    };
    let bounds = Cell::read(settings.get(9..13)?)?;
    let ink = [red, green, blue];
    let gradient = if settings.len() == 13 {
        None
    } else {
        Some(Gradient::read(&settings[13..], colors, ink)?)
    };
    let paint = Paint {
        cell,
        ink,
        shade,
        panel: panel != 0.,
        gradient,
    };
    let pixels = layer.as_chunks_mut::<4>().0;
    bounds.visit(image, |x, y, i| {
        let a = alpha[image.pixels[i][3] as usize];
        paint.pixel(&mut pixels[i], a, x, y);
    });
    Some(1)
}
