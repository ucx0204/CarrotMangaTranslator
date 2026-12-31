//! Recover dry brush grooves in a normalized 24-strip coordinate system.
//! Accumulate directly into the two candidate maps instead of retaining
//! the coordinates of every detected bristle.
use crate::{
    ownership::length,
    print_finish::noise,
    rgba::{Image, Pixel},
};
const BANDS: usize = 24;

fn streak(p: &[Pixel], i: usize, across: usize, along: usize) -> bool {
    let delta = |d: usize| i16::from(p[i - d][1]) + i16::from(p[i + d][1]) - 2 * i16::from(p[i][1]);
    delta(across) >= 136
        && delta(along).abs() <= 40
        && p[i - 2 * across][1] < 168
        && p[i + 2 * across][1] < 168
}

struct Grooves {
    strip: Vec<f32>,
    hits: usize,
    span: usize,
    along: usize,
}

impl Grooves {
    fn new(span: usize, along: usize) -> Self {
        Self {
            strip: vec![0.; BANDS * span],
            hits: 0,
            span,
            along,
        }
    }
    fn hit(&mut self, x: usize, y: usize, d: usize) {
        let index = (y * BANDS / self.along) * self.span + x;
        let lift = (2.4 * BANDS as f64) / self.along as f64;
        for i in [index - d, index + d] {
            self.strip[i] = (f64::from(self.strip[i]) + lift) as f32;
        }
        self.hits += 2;
    }
    fn sample(&self, art: Image<'_>, vertical: bool) -> Vec<f32> {
        let mut lines = vec![0.; self.strip.len()];
        let r = (self.span as f64 * 0.019).round().clamp(5., 14.) as usize;
        let (axis, row) = if vertical {
            (1, art.width)
        } else {
            (art.width, 1)
        };
        let p = art.pixels;
        for y in 0..self.along {
            let index = (y * BANDS / self.along) * self.span;
            for x in r..self.span.saturating_sub(r) {
                let k = y * row + x * axis;
                if p[k][1] < 68 {
                    continue;
                }
                let (mut left, mut right) = (255, 255);
                for d in 1..=r {
                    left = left.min(p[k - d * axis][1]);
                    right = right.min(p[k + d * axis][1]);
                }
                let depth = (f64::from(p[k][1]) - f64::from(left.max(right)) - 35.).max(0.) / 220.;
                let line = &mut lines[index + x];
                *line = (f64::from(*line) + depth * BANDS as f64 / self.along as f64) as f32;
            }
        }
        lines
    }
    fn blend(&self, art: Image<'_>, vertical: bool, dest: &mut [f32]) {
        let lines = self.sample(art, vertical);
        let r = (self.span as f64 * 0.085).round().min(52.) as usize;
        for (i, (out, &v)) in dest.iter_mut().zip(&self.strip).enumerate() {
            let mut level = f64::from(v);
            if f64::from(lines[i]) > 0.04 {
                let x = i % self.span;
                let start = i - x.min(r);
                let end = i + r.min(self.span - 1 - x);
                let mut dark = true;
                let mut count = 0;
                for &s in &lines[start..=end] {
                    if f64::from(s) < 0.1 {
                        dark = true
                    }
                    if dark && f64::from(s) > 0.21 {
                        count += 1;
                        dark = false;
                        if count >= 3 {
                            break;
                        }
                    }
                }
                let gain = ((f64::from(count) - 1.) * 0.57).clamp(0., 1.);
                level = level.max(f64::from(lines[i]) * 2.25 * gain);
            }
            *out = level.min(1.) as f32;
        }
    }
}

pub fn read(w: usize, src: &[u8], out: &mut [f32]) -> Option<usize> {
    let art = Image::new(w, src)?;
    let h = art.height;
    if out.len() != BANDS * w.max(h) {
        return None;
    }
    if w < 13 || h < 13 {
        return Some(0);
    }
    let mut a = Grooves::new(w, h);
    let mut b = Grooves::new(h, w);
    let mut black = 0.;
    for y in 6..h - 6 {
        for x in 6..w - 6 {
            let i = y * w + x;
            let green = art.pixels[i][1];
            black += f64::from(green < 100);
            if green > 190 {
                continue;
            }
            for d in 1..=3 {
                if streak(art.pixels, i, d, w * d) {
                    a.hit(x, y, d);
                    break;
                }
                if streak(art.pixels, i, w * d, d) {
                    b.hit(y, x, d);
                    break;
                }
            }
        }
    }
    let vertical = a.hits > b.hits;
    let (picked, other) = if vertical { (a, b.hits) } else { (b, a.hits) };
    let n = (w * h) as f64;
    let narrow = (n * 0.007).max(black * 0.04).max(other as f64 * 8.);
    let broad = (n * 0.011).max(black * 0.12).max(other as f64 * 4.);
    if (picked.hits as f64) < narrow.min(broad) {
        return Some(0);
    }
    picked.blend(art, vertical, out);
    Some(if vertical { 1 } else { 2 })
}

const TILE: usize = BANDS * BANDS;

struct Grille {
    body: [u32; TILE],
    tile: [f32; TILE],
    count: usize,
}
impl Grille {
    fn fit(mask: Image<'_>, strip: &[f32], span: usize, vertical: bool) -> Self {
        let mut grid = Self {
            body: [0; TILE],
            tile: [0.; TILE],
            count: 0,
        };
        for (i, p) in mask.pixels.iter().enumerate() {
            if p[3] < 128 {
                continue;
            }
            let x = (i % mask.width) as f64 / mask.width as f64;
            let y = (i / mask.width) as f64 / mask.height as f64;
            let (a, b) = if vertical { (x, y) } else { (y, x) };
            let u = (a * BANDS as f64) as usize;
            let v = (b * BANDS as f64) as usize;
            grid.body[u + BANDS * v] += 1;
            grid.count += 1;
        }
        for (i, &s) in strip.iter().enumerate() {
            let tile = &mut grid.tile[i * BANDS / span];
            *tile = (f64::from(*tile) + f64::from(s) * BANDS as f64 / span as f64) as f32;
        }
        grid
    }
    fn score(&self, x: i32, y: i32) -> f64 {
        let mut sum = 0.;
        let stride = BANDS as i32;
        for (i, &count) in self.body.iter().enumerate() {
            let u = (i % BANDS) as i32 + x;
            if count == 0 || !(0..stride).contains(&u) {
                continue;
            }
            let k = i as i32 + x + y * stride;
            if let Some(&v) = self.tile.get(k as usize) {
                sum += f64::from(count) * f64::from(v);
            }
        }
        sum / self.count.max(1) as f64 - length(f64::from(x), f64::from(y)) * 0.002
    }
    fn offset(&self, span: usize) -> (i32, i32, f64) {
        let (mut best, mut here, mut du, mut dv) = (0., 0., 0, 0);
        for x in -8..=8 {
            for y in -8..=8 {
                let value = self.score(x, y);
                if x == 0 && y == 0 {
                    here = value;
                }
                if value > best {
                    best = value;
                    du = (f64::from(x) * span as f64 / BANDS as f64 + 0.5).floor() as i32;
                    dv = y;
                }
            }
        }
        (du, dv, ((best - here - 0.008) * 31.).clamp(0., 0.96))
    }
}

fn agrees(mask: Image<'_>, model: Image<'_>) -> bool {
    let (mut body, mut ink, mut common) = (0., 0., 0.);
    for y in 0..model.height {
        let offset = y * mask.height / model.height * mask.width;
        for x in 0..model.width {
            let a = mask.pixels[offset + x * mask.width / model.width][3] > 127;
            let b = model.pixels[y * model.width + x][1] < 156;
            body += f64::from(a);
            ink += f64::from(b);
            common += f64::from(a && b);
        }
    }
    common > 0. && common >= 0.34 * (body + ink)
}

pub fn apply(
    w: usize,
    mask: &[u8],
    model: &[u8],
    params: &[u32],
    strip: &[f32],
    pixels: &mut [u8],
) -> Option<usize> {
    let ink = Image::new(w, mask)?;
    let &[axis, span, mw] = params else {
        return None;
    };
    let span = span as usize;
    if span == 0 || span > 65535 || strip.len() != BANDS * span || pixels.len() != mask.len() {
        return None;
    }
    let sample = if mw == 0 {
        None
    } else {
        Some(Image::new(mw as usize, model)?).filter(|image| agrees(ink, *image))
    };
    let vertical = axis != 0;
    let grid = Grille::fit(ink, strip, span, vertical);
    let (du, dv, blend) = grid.offset(span);
    let fibre = |u: usize, v: usize| {
        let x = u as i32 + du;
        let y = v as i32 + dv;
        let mut base = f64::from(strip[v * span + u]);
        if (0..span as i32).contains(&x) && (0..BANDS as i32).contains(&y) {
            base = base.max(f64::from(strip[y as usize * span + x as usize]) * blend);
        }
        base
    };
    let h = ink.height;
    let (across, along) = if vertical { (w, h) } else { (h, w) };
    for (i, p) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        if ink.pixels[i][3] < 32 {
            continue;
        }
        let (x, y) = (i % w, i / w);
        let (major, minor) = if vertical { (x, y) } else { (y, x) };
        let u = (((major as f64 + 0.5) * span as f64 / across as f64) as usize).min(span - 1);
        let v = ((minor as f64 + 0.5) * BANDS as f64 / along as f64 - 0.5).max(0.);
        let a = v as usize;
        let b = (a + 1).min(BANDS - 1);
        let amount = fibre(u, a) * (1. - v + a as f64) + fibre(u, b) * (v - a as f64);
        let grain = amount * (0.79 + noise(i) * 0.34 + noise((x >> 1) + (y >> 1) * w) * 0.22);
        let loss = sample
            .map_or(grain, |sheet| {
                let k = (y * sheet.height / h) * sheet.width + x * sheet.width / w;
                grain * 0.94 + f64::from(sheet.pixels[k][1]) / 255. * 0.31
            })
            .clamp(0., 1.);
        for channel in &mut p[..3] {
            let base = f64::from(*channel);
            *channel = (base + (255. - base) * loss * 0.88).round() as u8;
        }
    }
    Some(1)
}
