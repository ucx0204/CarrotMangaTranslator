//! Apply the sampled print texture and directional bevels on an RGBA layer.
//! The mask and distances live in the full lettering grid; RGBA is cropped.
use crate::{
    Rect, ink_distances,
    rgba::{Histogram, Pixel, percentile},
};

#[inline]
pub(crate) fn noise(i: usize) -> f64 {
    let mut x = ((i as u32) ^ 0x045d9f3b).wrapping_mul(0x9e3779b1);
    x = (x ^ (x >> 15)).wrapping_mul(0x85ebca6b);
    x ^= x >> 14;
    (f64::from((x & 255) + ((x >> 8) & 255)) - 255.) / 104.
}

#[inline]
fn light(p: &Pixel) -> usize {
    (usize::from(p[0]) * 2 + usize::from(p[1]) * 5 + usize::from(p[2]) + 4) / 8
}

fn tone_map(pixels: &[Pixel], mask: &[u8], target: &Histogram) -> [f32; 256] {
    let mut hist = [0u32; 256];
    for (p, &a) in pixels.iter().zip(mask) {
        if a >= 214 {
            hist[light(p)] += 1;
        }
    }
    let mut dst = [0f32; 256];
    let (mut x, mut y) = (0usize, 0.);
    for i in 0..=13 {
        let q = (f64::from(i) + 0.125) / 12.25;
        let (u, v) = if i == 13 {
            (255, 255.)
        } else {
            (
                percentile(&hist, q) as usize,
                f64::from(percentile(target, q)),
            )
        };
        if u <= x {
            continue;
        }
        let start = if i == 13 { x + 1 } else { x };
        for (j, slot) in dst[start..=u].iter_mut().enumerate() {
            let t = start + j;
            *slot = (y + (v - y) * (t - x) as f64 / (u - x) as f64 - t as f64) as f32;
        }
        (x, y) = (u, v);
    }
    dst
}

struct Wire {
    radius: f64,
    dx: f64,
    dy: f64,
    directional: bool,
    accent: f64,
    light: [f64; 3],
    shadow: [f64; 3],
}
struct Style {
    line: f64,
    vertical: bool,
    width: f64,
    scale: f64,
    fill: f64,
    rim: f64,
    base: bool,
    mean: f64,
    body: [f64; 3],
    outer: [f64; 3],
    wire: Option<Wire>,
}

#[inline]
fn axis(d: &[u16], i: usize, step: usize, span: usize) -> f64 {
    let sample = |j: usize| f64::from(d.get(j).copied().unwrap_or_default());
    let delta = |n: usize| sample(i + n) - sample(i.wrapping_sub(n));
    delta(span * step) + delta(step) * 0.35
}

impl Style {
    fn read(values: &[f64]) -> Option<Self> {
        let &[
            line,
            vertical,
            width,
            scale,
            fill,
            rim,
            base,
            mean,
            br,
            bg,
            bb,
            outer_r,
            outer_g,
            outer_b,
            ref tail @ ..,
        ] = values
        else {
            return None;
        };
        if !values.iter().all(|x| x.is_finite()) || width <= 0. || scale <= 0. {
            return None;
        }
        let wire = match *tail {
            [] => None,
            [radius, dx, dy, angle, accent, lr, lg, lb, sr, sg, sb] => Some(Wire {
                radius,
                dx,
                dy,
                directional: angle != 0.,
                accent,
                light: [lr, lg, lb],
                shadow: [sr, sg, sb],
            }),
            _ => return None,
        };
        Some(Self {
            line,
            vertical: vertical != 0.,
            width,
            scale,
            fill,
            rim,
            base: base != 0.,
            mean,
            body: [br, bg, bb],
            outer: [outer_r, outer_g, outer_b],
            wire,
        })
    }

    fn fibers(&self, i: usize, w: usize, rim: bool) -> f64 {
        let (x, y) = (i % w, i / w);
        let (u, v) = if self.vertical { (y, x) } else { (x, y) };
        let n = u / 15;
        let q = u as f64 / 15. - n as f64;
        let k = 86 * v + n;
        let line = noise(k) * (1. - q) + noise(k + 1) * q;
        let sign = if v % 2 == 1 { 1. } else { -1. };
        let alternating = sign * (0.85 + noise(v / 3 + 39 * n) * 0.14);
        let strength = self.line * if rim { 0.72 } else { 1. };
        noise(i) * (0.84 - 0.435 * strength) + (line * 0.63 + alternating * 0.67) * strength
    }

    fn edge(&self, p: &mut Pixel, d: &[u16], i: usize, w: usize, s: &Wire) {
        let r = f64::from(d[i]) / 12.;
        let t = s.radius - r;
        let grain = if t > 0. && self.rim != 0. {
            self.fibers(i, w, true) * self.rim * 0.78
        } else {
            0.
        };
        let span = if self.base { 4 } else { 2 };
        let light = if s.directional {
            let vx = axis(d, i, 1, span);
            let vy = axis(d, i, w, span);
            (s.dx * vx + s.dy * vy) / (vx * vx + vy * vy).sqrt().max(1.)
        } else {
            1.
        };
        let shade =
            ((light - 0.065) * 1.98).clamp(0., 1.) * (1.45 - (t + 0.22).abs()).clamp(0., 1.);
        let glint = s.accent * (light * 2.).clamp(0., 1.) * (1.1 - (r - 1.2).abs()).clamp(0., 1.);
        let enamel = (1. - t).clamp(0., 1.);
        for (j, c) in p[..3].iter_mut().enumerate() {
            let base = f64::from(*c);
            let rim = base + 2. + (base - self.outer[j]) * 0.11 + grain + glint * (255. - base);
            let halo = s.light[j] + 0.44 * (255. - s.light[j]);
            let tinted = rim + (halo - rim) * enamel;
            *c = (tinted + shade * (s.shadow[j] * 0.65 - tinted)).round() as u8;
        }
    }

    fn sheen(&self, i: usize, w: usize, d: &[u16]) -> f64 {
        let depth = f64::from(d[i]) / 12.;
        let (x, y) = ((i % w) as f64, (i / w) as f64);
        let offset = x * 0.028 + y * 0.017;
        let sample = |i: usize| f64::from(d.get(i).copied().unwrap_or_default());
        let nx = sample(i + 3) - sample(i.wrapping_sub(3));
        let ny = sample(i + w * 3) - sample(i.wrapping_sub(w * 3));
        let light = (nx * 0.75 - ny * 0.66) / (nx * nx + ny * ny).sqrt().max(72.);
        let arc =
            (1.42 - (depth / self.scale - 3.1 - 1.75 * offset.sin()).abs() * 0.72).clamp(0., 1.);
        let face = (1.06 - depth / (0.32 * self.width)).clamp(0., 1.);
        let gleam = arc
            * (0.65 + light).clamp(0., 1.)
            * (0.45 + 0.83 * ((x - y) * 0.021).cos()).clamp(0., 1.);
        let phase = (x + y * 0.95 + 48. * (offset * 0.35).sin()) % 251.;
        let glint =
            (1.2 - (phase - 112.).abs() / 49.).clamp(0., 1.) * ((phase - 93.) * 0.35).clamp(0., 1.);
        let polish = self
            .wire
            .as_ref()
            .map_or(0., |s| (s.accent * 2.5).clamp(0., 1.));
        self.fill * polish * (0.5 + face * light * 1.65 + gleam * 6. + glint * 4.2)
    }

    fn volume(&self, p: &mut Pixel, d: &[u16], i: usize, w: usize, map: Option<&[f32; 256]>) {
        let grain = self.fibers(i, w, false) * self.fill;
        if self.base {
            let level = light(p);
            let fade = (1. + (self.mean - level as f64) * 0.0075).clamp(0.4, 1.5);
            let boost = map.map_or(0., |m| f64::from(m[level])) * 0.83;
            for v in &mut p[..3] {
                *v = (f64::from(*v) + boost + grain * fade * 1.21).round() as u8;
            }
        } else {
            let shine = self.sheen(i, w, d);
            for (v, body) in p[..3].iter_mut().zip(self.body) {
                let base = f64::from(*v);
                *v = (base + (base - body) * 0.19 + grain + shine).round() as u8;
            }
        }
    }
}

fn interior(frame: Rect, w: usize, layer: &mut [Pixel], mut visit: impl FnMut(usize, &mut Pixel)) {
    for y in 1..frame.h - 1 {
        let start = (frame.y + y) * w + frame.x;
        let line = &mut layer[y * frame.w..][..frame.w];
        for (x, p) in line.iter_mut().enumerate().take(frame.w - 1).skip(1) {
            visit(start + x, p);
        }
    }
}

pub fn print(
    w: usize,
    mask: &[u8],
    plan: &[u32],
    params: &[f64],
    luma: &[u32],
    layer: &mut [u8],
    d: &mut [u16],
) -> Option<usize> {
    let frame = Rect::read(plan)?;
    if w == 0
        || w > 65535
        || mask.len() > 16 << 20
        || !mask.len().is_multiple_of(w)
        || mask.len() != d.len()
        || !frame.inside(w, mask.len() / w)
        || layer.len() != 4 * frame.pixels()?
    {
        return None;
    }
    let style = Style::read(params)?;
    let hist: Option<&Histogram> = match luma {
        [0] => None,
        _ => {
            luma.iter().try_fold(0u32, |n, &v| n.checked_add(v))?;
            Some(luma.try_into().ok()?)
        }
    };
    let pixels = layer.as_chunks_mut::<4>().0;
    if let Some(wire) = &style.wire {
        interior(frame, w, pixels, |i, p| {
            if p[3] != 0 && mask[i] < 80 {
                style.edge(p, d, i, w, wire);
            }
        });
    }
    if style.fill == 0. {
        return Some(1);
    }
    let mapping = hist.map(|v| tone_map(pixels, mask, v));
    if mapping.is_none() {
        // Dimensions and independent buffers were checked before changing pixels.
        ink_distances(mask, w, true, d);
    }
    interior(frame, w, pixels, |i, p| {
        if mask[i] >= 128 {
            style.volume(p, d, i, w, mapping.as_ref());
        }
    });
    Some(1)
}
