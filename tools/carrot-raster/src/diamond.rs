//! Identify dark diamond caption plates by all four edges. Sampling only
//! interior print keeps ornaments and surrounding artwork out of the mask.
use crate::{
    components::{Neighbors, plane, scan},
    masks::distances,
    ownership::length,
    pattern::rows,
    stroke::ink_pixels,
    windows::Rect,
};

#[derive(Clone, Copy, Debug)]
pub(crate) struct Plate {
    pub x: usize,
    pub y: usize,
    pub radius: usize,
    score: f64,
}

pub(crate) struct Field<'a> {
    pub gray: &'a [u8],
    pub width: usize,
    pub height: usize,
}

struct Probe {
    radius: usize,
    offsets: [(isize, isize); 13],
}

impl Probe {
    fn new(radius: usize, width: usize) -> Self {
        let offsets = std::array::from_fn(|i| {
            let k = (radius as f64 * (0.19 + 0.62 * i as f64 / 12.)).round() as usize;
            ((radius - k) as isize, (width * k) as isize)
        });
        Self { radius, offsets }
    }
    fn score(&self, gray: &[u8], index: usize) -> f64 {
        let mut sum = 0.;
        for sx in [-1isize, 1] {
            for sy in [-1isize, 1] {
                let (mut inside, mut outside) = (0i32, 0i32);
                for &(x, y) in &self.offsets {
                    let p = index as isize + sx * x + sy * y;
                    inside += i32::from(gray[(p - sx * 3) as usize] <= 58);
                    outside += i32::from(gray[(p + sx * 3) as usize] <= 58);
                }
                if inside < 11 || inside - outside < 3 {
                    return 0.;
                }
                sum += f64::from(inside - outside) + 0.1 * f64::from(inside);
            }
        }
        sum / 52.
    }
    fn collect(&self, field: &Field, r: Rect, candidates: &mut Vec<Plate>) -> Option<()> {
        let padding = self.radius + 4;
        if field.width < 2 * padding || field.height < 2 * padding {
            return Some(());
        }
        let mid = r.y as f64 + r.h as f64 / 2.;
        let delta = 20f64.min(r.h as f64 * 0.26);
        let left = r.x.max(padding);
        let right = (r.x + r.w).min(field.width - padding);
        let top = padding.max((mid - delta).floor() as usize);
        let bottom = (field.height - padding).min((mid + delta) as usize);
        for y in (top..=bottom).step_by(2) {
            for x in (left..=right).step_by(2) {
                let score = self.score(field.gray, y * field.width + x);
                if score > 0.72 {
                    if candidates.len() >= 65536 {
                        return None;
                    }
                    candidates.push(Plate {
                        x,
                        y,
                        radius: self.radius,
                        score,
                    });
                }
            }
        }
        Some(())
    }
}

fn plates(field: &Field, rect: Rect) -> Option<Vec<Plate>> {
    let mut candidates = Vec::new();
    let end = 128.min((rect.h as f64 * 1.55) as usize);
    for radius in (16..=end).step_by(2) {
        Probe::new(radius, field.width).collect(field, rect, &mut candidates)?;
    }
    candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut selected = Vec::<Plate>::new();
    for next in candidates {
        if selected.iter().any(|p| {
            length(p.x.abs_diff(next.x) as f64, p.y.abs_diff(next.y) as f64)
                < 0.72 * p.radius.max(next.radius) as f64
        }) {
            continue;
        }
        selected.push(next);
        if selected.len() > 8 {
            return Some(Vec::new());
        }
    }
    selected.sort_by_key(|p| p.x);
    Some(selected)
}

fn fits(plates: &[Plate], rect: Rect) -> bool {
    let Some(big) = plates.iter().max_by_key(|p| p.radius) else {
        return false;
    };
    let first = plates[0];
    let last = plates[plates.len() - 1];
    (plates.len() > 1 || big.radius >= 38)
        && plates.iter().all(|p| p.y.abs_diff(big.y) <= 4)
        && rect.y + big.radius + 3 >= big.y
        && rect.y + rect.h <= big.y + big.radius + 3
        && rect.x + first.radius + 8 >= first.x
        && rect.x + rect.w <= last.x + last.radius + 8
        && plates
            .windows(2)
            .all(|v| (v[1].x - v[0].x) as f64 <= 1.18 * (v[0].radius + v[1].radius) as f64)
}

struct Tile {
    rect: Rect,
    ink: Vec<u8>,
    radius: usize,
    tone: Vec<u8>,
    distance: Vec<u16>,
}

impl Tile {
    fn read(field: &Field, p: Plate) -> Option<Self> {
        let half = p.radius + 3;
        let w = 2 * half + 1;
        let rect = Rect {
            x: p.x - half,
            y: p.y - half,
            w,
            h: w,
        };
        let mut tone = plane(w * w)?;
        let mut distance = Vec::with_capacity(w * w);
        for (i, g) in tone.iter_mut().enumerate() {
            *g = field.gray[rect.index(i, field.width)];
            distance.push(((i % w).abs_diff(half) + (i / w).abs_diff(half)) as u16);
        }
        Some(Self {
            rect,
            ink: plane(w * w)?,
            radius: p.radius,
            tone,
            distance,
        })
    }
    fn stock(&self) -> Option<u8> {
        let r = self.radius as f64;
        let mut rail = Vec::new();
        for (&v, &dist) in self.tone.iter().zip(&self.distance) {
            if f64::from(dist) > 0.59 * r && f64::from(dist) < 0.88 * r {
                rail.push(v);
            }
        }
        rail.sort_unstable();
        let stock = *rail.get((0.3 * rail.len() as f64) as usize)?;
        (stock <= 24 && rail[(0.58 * rail.len() as f64) as usize] <= stock + 16).then_some(stock)
    }
    fn letters(&mut self, width: usize, marked: &[u8]) -> Option<bool> {
        let mut bright: Vec<_> = self.tone.iter().map(|&v| u8::from(v > 34)).collect();
        let w = self.rect.w;
        let mid = w / 2;
        let r = self.radius as f64;
        let mut high = 0;
        scan(&mut bright, w, Neighbors::Eight, 2, |part, runs| {
            let (mut central, mut selected, mut far) = (0, 0, 0);
            for i in ink_pixels(runs) {
                let dx = (i % w).abs_diff(mid);
                let dy = (i / w).abs_diff(mid);
                far = far.max(dx + dy);
                central += usize::from(
                    (dx as f64) < 0.78 * r
                        && (dy as f64) < 0.72 * r
                        && ((dx + dy) as f64) < r - 3f64.max(0.075 * r),
                );
                selected += usize::from(marked[self.rect.index(i, width)] != 0);
            }
            if far <= self.radius + 1
                && central as f64 >= 0.86 * part.area as f64
                && selected as f64 >= 0.12 * part.area as f64
            {
                for i in ink_pixels(runs) {
                    self.ink[i] = 1;
                    high += usize::from(self.tone[i] > 165);
                }
            }
            Some(())
        })?;
        Some(high >= 10)
    }

    fn fill(&self, width: usize, stock: u8, out: &mut [u8], levels: &mut [u8]) -> Option<bool> {
        let w = self.rect.w;
        let art: Vec<_> = self
            .tone
            .iter()
            .zip(&self.ink)
            .map(|(&v, &letter)| u8::from(v > 34 && letter == 0))
            .collect();
        let ink = distances(&self.ink, w)?;
        let art = distances(&art, w)?;
        let mut bank = Vec::new();
        for (i, &v) in self.tone.iter().enumerate() {
            if f64::from(self.distance[i]) < 0.87 * self.radius as f64
                && ink[i] > 5.
                && art[i] > 3.5
                && v <= stock + 12
            {
                bank.push(v);
            }
        }
        if bank.len() < 12 {
            return Some(false);
        }
        bank.sort_unstable();
        for i in 0..ink.len() {
            if f64::from(ink[i]) > 3.7
                || self.distance[i] as usize > self.radius
                || art[i] <= 1.5
                || ink[i] >= art[i]
            {
                continue;
            }
            let (u, v) = (i % w, i / w);
            let rank = (((37 * u + 73 * v + u * v % 127) % 257) as f64 + 0.5) / 257.;
            let j = self.rect.index(i, width);
            out[j] = 1;
            levels[j] = bank[(rank * bank.len() as f64) as usize];
        }
        Some(true)
    }
}

fn level(page: &[u8], pitch: usize, width: usize, data: &[u8], levels: &[u8]) -> Option<u8> {
    let mut stock = Vec::new();
    for (i, &on) in data.iter().enumerate() {
        if on == 0 {
            continue;
        }
        let start = i / width * pitch + i % width * 4;
        let p = &page[start..start + 4];
        if p[3] != 255 || p[0].max(p[1]).max(p[2]) - p[0].min(p[1]).min(p[2]) > 6 {
            return None;
        }
        stock.push(levels[i]);
    }
    if stock.is_empty() {
        return None;
    }
    let mid = stock.len() / 2;
    Some(*stock.select_nth_unstable(mid).1)
}

pub fn measure(
    width: usize,
    inputs: (&[u8], &[u8], &[u8]),
    layout: &[u32],
    data: &mut [u8],
    levels: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    let (page, gray, marked) = inputs;
    let rect = Rect::read(layout)?;
    let stride = *layout.get(4)? as usize;
    if width > 65535
        || gray.len() > 16 << 20
        || stats.len() != 33
        || gray.len() != marked.len()
        || gray.len() != data.len()
        || gray.len() != levels.len()
    {
        return None;
    }
    let (height, pitch) = rows(page, stride, width, gray.len())?;
    if !rect.inside(width, height) {
        return None;
    }
    let field = Field {
        gray,
        width,
        height,
    };
    let found = plates(&field, rect)?;
    if !fits(&found, rect) {
        return Some(0);
    }
    data.fill(0);
    levels.fill(0);
    for &p in &found {
        let mut tile = Tile::read(&field, p)?;
        let Some(stock) = tile.stock() else {
            return Some(0);
        };
        if !tile.letters(width, marked)? || !tile.fill(width, stock, data, levels)? {
            return Some(0);
        }
    }
    let Some(shade) = level(page, pitch, width, data, levels) else {
        return Some(0);
    };
    stats[0] = f64::from(shade);
    for (p, row) in found.iter().zip(stats[1..].as_chunks_mut::<4>().0) {
        *row = [p.x as f64, p.y as f64, p.radius as f64, p.score];
    }
    Some(found.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edge_bounds_and_empty_plates() {
        for w in [1, 40, 41, 54, 100] {
            let gray = vec![2; w * w];
            let rect = Rect {
                x: 0,
                y: 0,
                w,
                h: w,
            };
            let field = Field {
                gray: &gray,
                width: w,
                height: w,
            };
            assert!(plates(&field, rect).unwrap().is_empty());
        }
    }
}
