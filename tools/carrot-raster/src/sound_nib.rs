//! Compare the stroke direction spectrum of printed lettering with a
//! generated alpha mask. Edge weights use the same normalized hypot as V8.
use crate::{
    ownership::length,
    rgba::{Image, Pair},
};
use std::f64::consts::PI;
const BINS: usize = 7;
const SPECTRUM: usize = 36;
const ANGLES: usize = 91;
const FIELD: usize = BINS * BINS * 3;

struct Tangent {
    horizontal: bool,
    angle: i32,
    strength: f64,
}
impl Tangent {
    fn sample<const CHANNELS: usize>(
        p: &[[u8; CHANNELS]],
        w: usize,
        i: usize,
        r: usize,
        channel: usize,
    ) -> Option<Self> {
        let value = |i: usize| i32::from(p[i][channel]);
        let (mut x, mut y) = (0, 0);
        for d in 0..=2 * r {
            let row = i + d * w - r * w;
            let col = i + d - r;
            x += value(row + r) - value(row - r);
            y += value(col + r * w) - value(col - r * w);
        }
        let (x, y) = (f64::from(x), f64::from(y));
        let strength = length(x, y) / (255. * (2 * r + 1) as f64);
        if strength < 0.54 {
            return None;
        }
        let horizontal = y.abs() >= x.abs();
        let slope = if horizontal { -x / y } else { y / x };
        let angle = (slope.atan() / (PI / 180.) + 0.5).floor() as i32;
        Some(Self {
            horizontal,
            angle: angle.clamp(-45, 45),
            strength,
        })
    }
    fn record(&self, hist: &mut [f64]) {
        let bin = (f64::from(self.angle) / 5. + 0.5).floor() as i32;
        let base = if self.horizontal { 36 } else { 54 };
        hist[(bin + base) as usize % SPECTRUM] += self.strength;
    }
    fn track(&self, tiles: &mut [f64], u: f64, v: f64) {
        let col = (u * BINS as f64) as usize;
        let row = (v * BINS as f64) as usize;
        let j = 3 * (col + row * BINS);
        let angle = f64::from(self.angle);
        let weight = self.strength * (1. - (angle / 45.).powi(2));
        tiles[j] += angle * weight;
        tiles[j + 1] += weight;
        tiles[j + 2] += self.strength;
    }
}

pub fn directions(
    w: usize,
    src: &[u8],
    clean: &[u8],
    params: &[u32],
    out: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let &[radius, soft] = params else { return None };
    let r = radius as usize;
    if !(1..=14).contains(&r) || out.len() != FIELD + SPECTRUM + 2 * ANGLES + 1 {
        return None;
    }
    out.fill(0.);
    let (tiles, rest) = out.split_at_mut(FIELD);
    let (hist, rest) = rest.split_at_mut(SPECTRUM);
    let (across, rest) = rest.split_at_mut(ANGLES);
    let (stem, steep) = rest.split_at_mut(ANGLES);
    let h = pair.art.height;
    let p = pair.art.pixels;
    let step = if soft != 0 { r } else { 1 };
    if w <= 2 * r {
        return Some(1);
    }
    for y in r..h.saturating_sub(r) {
        let row = y * w + r..(y + 1) * w - r;
        for (j, (pixel, clean)) in p[row.clone()].iter().zip(&pair.paper[row]).enumerate() {
            let x = r + j;
            let i = y * w + x;
            let value = pixel[1];
            if value > 132 || clean[1] < value + 52 {
                continue;
            }
            if [i - step, i + step, i - step * w, i + step * w]
                .iter()
                .all(|&k| p[k][1] < 151)
            {
                continue;
            }
            if let Some(edge) = Tangent::sample(p, w, i, r, 1) {
                edge.record(hist);
                edge.track(tiles, x as f64 / w as f64, y as f64 / h as f64);
                let j = (edge.angle + 45) as usize;
                if edge.horizontal {
                    across[j] += edge.strength;
                } else {
                    stem[j] += edge.strength;
                }
                if edge.angle.abs() > 20 {
                    steep[0] += edge.strength;
                }
            }
        }
    }
    Some(1)
}

pub fn outline(w: usize, layer: &[u8], params: &[u32], hist: &mut [f64]) -> Option<usize> {
    let art = Image::new(w, layer)?;
    let &[radius] = params else { return None };
    scan(w, art.pixels, radius as usize, hist)
}

pub(crate) fn mask_outline(w: usize, mask: &[u8], pen: f64, hist: &mut [f64]) -> Option<usize> {
    let radius = (pen * 0.23).round().clamp(3., 9.) as usize;
    scan(w, mask.as_chunks::<1>().0, radius, hist)
}

fn scan<const CHANNELS: usize>(
    w: usize,
    p: &[[u8; CHANNELS]],
    r: usize,
    hist: &mut [f64],
) -> Option<usize> {
    if !(3..=9).contains(&r) || hist.len() != SPECTRUM {
        return None;
    }
    hist.fill(0.);
    if w <= 2 * r {
        return Some(1);
    }
    let opacity = |i: usize| p[i][CHANNELS - 1];
    const BLOCK: usize = 32;
    for y in r..(p.len() / w).saturating_sub(r) {
        let start = y * w + r;
        let row = &p[start..(y + 1) * w - r];
        for (block, cells) in row.chunks(BLOCK).enumerate() {
            // Bitwise OR bounds the largest opacity. Skip blank stretches
            // before reading either neighbouring row of the glyph.
            if cells.iter().fold(0u8, |v, p| v | p[CHANNELS - 1]) < 125 {
                continue;
            }
            for (k, pixel) in cells.iter().enumerate() {
                let i = start + BLOCK * block + k;
                if pixel[CHANNELS - 1] < 125
                    || [i - 1, i + 1, i - w, i + w]
                        .iter()
                        .all(|&j| opacity(j) > 104)
                {
                    continue;
                }
                if let Some(edge) = Tangent::sample(p, w, i, r, CHANNELS - 1) {
                    edge.record(hist);
                }
            }
        }
    }
    Some(1)
}
