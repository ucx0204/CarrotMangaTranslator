//! Page-aligned diagonal screen synthesis. The trigonometric coefficients
//! come from the host so phase and rounding agree across CPU architectures.
use crate::{
    rgba::{Image, Pixel},
    sound_contour::depth,
};

pub(crate) struct Wave<'a> {
    positive: &'a [f64],
    negative: &'a [f64],
}
impl<'a> Wave<'a> {
    pub(crate) fn read(w: usize, h: usize, values: &'a [f64]) -> Option<Self> {
        if values.len() != 2 * (w + h) || values.iter().any(|v| !v.is_finite() || v.abs() > 1.) {
            return None;
        }
        let (positive, negative) = values.split_at(w + h);
        Some(Self { positive, negative })
    }
    #[inline]
    pub(crate) fn at(&self, x: usize, y: usize, h: usize) -> (f64, f64) {
        (self.positive[x + y], self.negative[x + h - y])
    }
}

/// Verify both diagonals of the screen before transferring the distribution
/// of shades. Skip the contour-adjacent pixels that belong to a keyline.
pub fn sample(
    w: usize,
    src: &[u8],
    contour: &[u8],
    indices: &[u32],
    cosines: &[f64],
    shades: &mut [u32],
    phases: &mut [u32],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let h = image.height;
    let wave = Wave::read(w, h, cosines)?;
    if contour.len() != image.pixels.len()
        || indices.len() > contour.len()
        || shades.len() != 256
        || phases.len() != 24
    {
        return None;
    }
    shades.fill(0);
    phases.fill(0);
    let (mut area, mut dark, mut white, mut u, mut v) = (0usize, 0u64, 0usize, 0., 0.);
    for &idx in indices {
        let i = idx as usize;
        if i < w || i + w >= contour.len() {
            return None;
        }
        if [i - 1, i + 1, i - w, i + w]
            .iter()
            .any(|&p| contour[p] == 255)
        {
            continue;
        }
        let shade = image.pixels[i][1];
        let ink = 255 - shade;
        let (a, b) = wave.at(i % w, i / w, h);
        u -= f64::from(ink) * a;
        v -= f64::from(ink) * b;
        dark += u64::from(ink);
        area += 1;
        white += usize::from(shade > 233);
        shades[shade as usize] += 1;
        phases[23.min(((a + b + 2.) * 6.) as usize)] += 1;
    }
    if area < 64 || dark < 14 * area as u64 || u.min(v) < 0.33 * dark as f64 {
        return Some(0);
    }
    let light = white as f64 >= 0.38 * area as f64 && dark <= 78 * area as u64;
    // Encode the count and the polarity together, leaving zero for no match.
    Some(2 * area + usize::from(light))
}

struct Cell<'a> {
    y: f64,
    h: f64,
    pale: bool,
    bands: &'a [f64],
    dots: Option<&'a [f64]>,
    wave: Wave<'a>,
}

fn tone(values: &[f64], position: f64) -> f64 {
    let last = values.len() - 1;
    let t = position.clamp(0., last as f64);
    let i = t as usize;
    values[i] + (values[last.min(i + 1)] - values[i]) * (t - i as f64)
}

impl<'a> Cell<'a> {
    fn read(w: usize, h: usize, values: &'a [f64; 34], waveforms: &'a [f64]) -> Option<Self> {
        let [y, height, pale, has_dots, index] = values[..5].try_into().ok()?;
        if values.iter().any(|v| !v.is_finite())
            || height <= 0.
            || !(0.0..=256.).contains(&index)
            || index.fract() != 0.
        {
            return None;
        }
        let len = 2 * (w + h);
        let offset = index as usize * len;
        let wave = Wave::read(w, h, waveforms.get(offset..offset + len)?)?;
        Some(Self {
            y,
            h: height,
            pale: pale != 0.,
            bands: &values[5..10],
            dots: (has_dots != 0.).then_some(&values[10..]),
            wave,
        })
    }
    fn value(&self, x: usize, y: usize, h: usize) -> f64 {
        let (a, b) = self.wave.at(x, y, h);
        let pattern = a + b;
        if let Some(dots) = self.dots {
            return tone(dots, (pattern + 2.) * 6. - 0.5);
        }
        let v = ((y as f64 - self.y) / self.h).clamp(0., 1.);
        let level = tone(self.bands, v * 5. - 0.5);
        let c = if self.pale {
            128. + 0.42 * (level - 150.) + 90. * pattern
        } else {
            level * 1.6 - 204. + 50. * (v - 0.5) + 90. * pattern
        };
        f64::from((128. + 4. * c).round() as u8)
    }
}

struct Border {
    width: f64,
    pen: f64,
    margin: f64,
    dx: usize,
    dy: usize,
}
impl Border {
    fn read(params: &[f64]) -> Option<Self> {
        let &[width, pen, margin, x, y] = params else {
            return None;
        };
        if params
            .iter()
            .any(|&v| !v.is_finite() || !(0.0..=65535.).contains(&v))
            || x.fract() != 0.
            || y.fract() != 0.
        {
            return None;
        }
        Some(Self {
            width,
            pen,
            margin,
            dx: x as usize,
            dy: y as usize,
        })
    }
    fn shade(&self, body: f64, d: f64, other: f64) -> u8 {
        let width = self.width;
        let value = if width != 0. {
            let fade = (-d - width * 1.45).clamp(0., 1.);
            let fill = 255. + (body - 255.) * fade;
            fill * (-d - width * 0.65 + 0.5).clamp(0., 1.)
        } else if d <= 0. {
            body * (-d - self.pen * 0.66 + 0.5).clamp(0., 1.)
        } else {
            let bevel = (d - 0.35).min(0.8 - self.pen * 0.8 - other);
            255. * (d.min(other) - 0.8).max(bevel)
        };
        value.round() as u8
    }
}

struct Screen<'a> {
    cells: Vec<Cell<'a>>,
    texture: Option<&'a [Pixel]>,
    border: Border,
    vertical: bool,
    w: usize,
    h: usize,
}
impl Screen<'_> {
    fn print(&self, target: &mut [Pixel]) -> Option<usize> {
        let alpha: Vec<_> = target.iter().map(|p| p[3]).collect();
        let outside = depth(&alpha, self.w, false)?;
        let inside = depth(&alpha, self.w, true)?;
        let distance = |i: usize| (f64::from(outside[i]) - f64::from(inside[i])) / 12.;
        let (w, h) = (self.w, self.h);
        let b = &self.border;
        for (y, row) in target.chunks_exact_mut(w).enumerate() {
            for (x, p) in row.iter_mut().enumerate() {
                let i = y * w + x;
                let d = distance(i);
                let other = if x >= b.dx && y + b.dy < h {
                    distance(i + b.dy * w - b.dx)
                } else {
                    4096.
                };
                let opacity = ((b.margin + 0.5 - d.min(other)) * 255.).round() as u8;
                if opacity == 0 {
                    *p = [0; 4];
                    continue;
                }
                let body = if let Some(texture) = self.texture {
                    f64::from(texture[i][1])
                } else {
                    let u = if self.vertical {
                        y as f64 / h as f64
                    } else {
                        x as f64 / w as f64
                    };
                    let j = ((u * self.cells.len() as f64) as usize).min(self.cells.len() - 1);
                    self.cells[j].value(x, y, h)
                };
                let value = b.shade(body, d, other);
                *p = [value, value, value, opacity];
            }
        }
        Some(1)
    }
}

pub fn paint(
    w: usize,
    params: &[f64],
    layout: &[f64],
    waves: &[f64],
    art: &[u8],
    layer: &mut [u8],
) -> Option<usize> {
    let h = Image::new(w, layer)?.height;
    let border = Border::read(params)?;
    let mut cells = Vec::new();
    let texture = if art.len() == 1 {
        let (rows, tail) = layout.as_chunks::<34>();
        if rows.is_empty() || rows.len() > 256 || !tail.is_empty() {
            return None;
        }
        for row in rows {
            cells.push(Cell::read(w, h, row, waves)?);
        }
        None
    } else {
        if art.len() != layer.len() {
            return None;
        }
        Some(Image::new(w, art)?.pixels)
    };
    let screen = Screen {
        cells,
        texture,
        border,
        vertical: h as f64 > w as f64 * 1.32,
        w,
        h,
    };
    screen.print(layer.as_chunks_mut::<4>().0)
}
