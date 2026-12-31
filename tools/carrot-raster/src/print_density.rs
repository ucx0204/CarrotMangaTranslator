//! Recover the density gradient of a halftone and apply it to an intact
//! guide alpha. Distances are measured in twelfths of a source pixel.
use crate::{
    ink_distances,
    rgba::{Image, Pair},
    sound_contour::depth,
};
use std::f64::consts::TAU;

const BANDS: usize = 8;

struct Lattice {
    left: Vec<f64>,
    right: Vec<f64>,
}
impl Lattice {
    // A phase depends only on a diagonal. Precompute each once per sheet
    // instead of evaluating both cosines at every interior sample.
    fn new(n: usize, rate: f64, a: f64, b: f64) -> Self {
        let k = TAU * rate;
        let axis = |phase: f64| (0..n).map(|i| (i as f64 * k - phase).cos()).collect();
        Self {
            left: axis(a),
            right: axis(b),
        }
    }
}

#[derive(Default)]
struct Band {
    samples: f64,
    first: f64,
    second: f64,
    area: f64,
    change: f64,
    sum: f64,
}
impl Band {
    fn supports(&self) -> bool {
        self.samples >= 80. && self.first.min(self.second) > self.samples * 0.025
    }
    fn retained(&self) -> bool {
        self.samples >= 80. && self.change < self.samples * 0.02 && self.sum < 0.94 * self.area
    }
    fn usable(&self, n: f64) -> bool {
        self.area > (0.00055 * n).max(60.)
            && (self.sum < 0.96 * self.area || self.area >= 0.002 * n)
    }
}

pub fn read(
    w: usize,
    src: &[u8],
    clean: &[u8],
    d: &[u16],
    bounds: &[u32],
    pattern: &[f64],
    levels: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let h = pair.art.height;
    let &[x0, y0, x1, y1] = bounds else {
        return None;
    };
    let [x0, y0, x1, y1] = [x0, y0, x1, y1].map(|x| x as usize);
    let &[rate, a, b, pen] = pattern else {
        return None;
    };
    if x1 <= x0
        || x1 > w
        || y1 <= y0
        || y1 > h
        || d.len() != w * h
        || levels.len() != BANDS
        || !pattern.iter().all(|v| v.is_finite())
        || rate <= 0.
        || pen < 0.
    {
        return None;
    }
    let step = (0.59 / rate).round().clamp(3., 15.) * 12.;
    let inner = (0.74 / rate).max(1.56 * pen) * 12.;
    let lattice = Lattice::new(w + h, rate, a, b);
    let (mut support, mut valid, mut retained) = (0, 0, 0);
    let edge = |j: usize| y0 + (j * (y1 - y0)).div_ceil(BANDS);
    for (j, level) in levels.iter_mut().enumerate() {
        let mut band = Band::default();
        for y in edge(j)..edge(j + 1) {
            for x in x0..x1 {
                let i = y * w + x;
                let z = f64::from(d[i]);
                if z < step.min(inner) {
                    continue;
                }
                let ink = f64::from(pair.art.pixels[i][1]) / 255.;
                if z >= inner {
                    band.area += 1.;
                    band.sum += ink;
                }
                if z < step {
                    continue;
                }
                let delta = ink - f64::from(pair.paper[i][1]) / 255.;
                band.change += delta.abs();
                band.first += delta * lattice.left[x + y];
                band.second += delta * lattice.right[x + h - y];
                band.samples += 1.;
            }
        }
        support += i32::from(band.supports());
        retained += i32::from(band.retained());
        *level = if band.usable(d.len() as f64) {
            valid += 1;
            band.sum / band.area
        } else {
            -1.
        };
    }
    Some(usize::from(support >= 2 && valid >= 3 && retained < 2))
}

pub fn local(w: usize, src: &[u8], clean: &[u8], out: &mut [u16]) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    if out.len() != pair.art.pixels.len() {
        return None;
    }
    let mask: Vec<_> = (0..out.len())
        .map(|i| if pair.erased(i) { 255 } else { 0 })
        .collect();
    ink_distances(&mask, w, true, out).then_some(1)
}

pub fn moments(w: usize, d: &[u16], out: &mut [f64]) -> Option<usize> {
    let (cells, rest) = out.as_chunks_mut::<5>();
    if w == 0
        || w > 65535
        || d.is_empty()
        || !d.len().is_multiple_of(w)
        || d.len() / w > 65535
        || d.len() > 16 << 20
        || cells.is_empty()
        || cells.len() > 5
        || !rest.is_empty()
    {
        return None;
    }
    let h = d.len() / w;
    let vertical = h as f64 > w as f64 * 1.16;
    let step = if vertical { h } else { w } as f64 / cells.len() as f64;
    cells.fill([0.; 5]);
    for (i, &z) in d.iter().enumerate() {
        if z == 0 {
            continue;
        }
        let (u, v) = ((i % w) as f64, (i / w) as f64);
        let (a, b) = if vertical { (u, v) } else { (v, u) };
        let weight = (f64::from(z) / 144.).min(1.);
        let [mass, x, y, xy, yy] = cells.get_mut((b / step) as usize)?;
        *mass += weight;
        *x += a * weight;
        *y += b * weight;
        *xy += a * b * weight;
        *yy += b * b * weight;
    }
    Some(1)
}

struct Print {
    dots: Lattice,
    levels: [f64; BANDS],
    rim: f64,
    inset: f64,
    transition: f64,
}

impl Print {
    fn new(w: usize, h: usize, options: &[f64]) -> Option<Self> {
        let [rate, a, b, pen, reference, levels @ ..] = options else {
            return None;
        };
        let (rate, a, b, pen, reference) = (*rate, *a, *b, *pen, *reference);
        if !options.iter().all(|x| x.is_finite()) || reference <= 0. || rate <= 0. || pen < 0. {
            return None;
        }
        let scale = w as f64 / reference;
        let rate = (rate / scale).min(0.36);
        let levels: [f64; BANDS] = levels.try_into().ok()?;
        let flat = levels[0] > 0.68 && levels.iter().all(|&n| n == levels[0]);
        Some(Self {
            dots: Lattice::new(w + h, rate, a, b),
            levels,
            rim: (w.min(h) as f64 * 0.022).min(0.86 * pen * scale).max(2.),
            inset: if flat { 1.4 } else { 0.72 },
            transition: 0.125_f64.max(rate * 6.2),
        })
    }
    fn threshold(&self, y: usize, top: usize, len: usize) -> f64 {
        let p = (BANDS as f64 * (y as f64 - top as f64) / len as f64 - 0.5)
            .clamp(0., (BANDS - 1) as f64);
        let j = p as usize;
        let v = self.levels[j];
        let level = v + (self.levels[(j + 1).min(BANDS - 1)] - v) * (p - j as f64) - 0.5;
        level * (2.09 + 7. * level * level)
    }
    fn pixel(&self, d: f64, pressure: f64, tone: f64) -> [u8; 4] {
        let shift = pressure * 0.41 * self.rim;
        let opacity = (d + 0.74 * self.rim + 0.5 + shift).clamp(0., 1.);
        if opacity == 0. {
            return [0; 4];
        }
        let ink = (0.5 - tone / self.transition).clamp(0., 1.);
        let edge = (d + 0.25 * self.rim + 0.5 + shift).clamp(0., 1.);
        let fill = (d - 0.72 * self.rim + 0.5 - shift).clamp(0., 1.)
            * (1. - ink * (d - self.inset * self.rim + 0.5).clamp(0., 1.));
        let v = (255. * (1. - edge + fill)).round() as u8;
        [v, v, v, (opacity * 255.).round() as u8]
    }
}

pub fn draw(w: usize, layer: &[u8], model: &[u8], params: &[f64], dst: &mut [u8]) -> Option<usize> {
    let guide = Image::new(w, layer)?;
    let h = guide.height;
    let (&model_width, options) = params.split_first()?;
    let print = Print::new(w, h, options)?;
    if dst.len() != layer.len() || model_width < 0. || model_width.fract() != 0. {
        return None;
    }
    let image = if model_width > 0. {
        Some(Image::new(model_width as usize, model)?)
    } else {
        None
    };
    let alpha: Vec<_> = guide.pixels.iter().map(|p| p[3]).collect();
    let top = alpha.iter().position(|&v| v != 0).unwrap_or(alpha.len()) / w;
    let end = alpha.iter().rposition(|&v| v != 0).map_or(0, |i| i / w + 1);
    let inside = depth(&alpha, w, true)?;
    let outside = depth(&alpha, w, false)?;
    let limit = -1.25 * print.rim - 0.5;
    let len = end.saturating_sub(top).max(1);
    for (y, row) in dst.as_chunks_mut::<4>().0.chunks_exact_mut(w).enumerate() {
        let threshold = print.threshold(y, top, len);
        for (x, pixel) in row.iter_mut().enumerate() {
            let i = y * w + x;
            let d = (f64::from(inside[i]) - f64::from(outside[i])) / 12.;
            if d < limit {
                *pixel = [0; 4];
                continue;
            }
            let pressure = image.map_or(0., |img| {
                let k = (y * img.height / h) * img.width + x * img.width / w;
                0.65 - f64::from(img.pixels[k][1]) / 255.
            });
            let dots = print.dots.left[x + y] + print.dots.right[x + h - y];
            *pixel = print.pixel(d, pressure, dots + threshold);
        }
    }
    Some(1)
}
