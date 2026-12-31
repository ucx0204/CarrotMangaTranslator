//! Measure the unmasked paper phase before copying any model pixels.
//! A valid dot field alone is sufficient for inspection. Painting also
//! requires a calibrated line threshold and cannot partially succeed.
use crate::{
    pattern::{rounded_luma, rows},
    rules::Continuation,
};

type Histogram = [usize; 256];
type Pixel = [u8; 4];

struct Screen<'a> {
    width: usize,
    height: usize,
    mask: &'a [u8],
    src: &'a [Pixel],
    decoded: &'a [Pixel],
}

fn mode(hist: &Histogram, a: usize, b: usize) -> usize {
    (a + 1..=b).fold(a, |top, i| if hist[i] > hist[top] { i } else { top })
}

struct Levels {
    histogram: Histogram,
    n: usize,
    dot: usize,
    paper: usize,
}
struct Evidence {
    sample: Vec<u8>,
    dark: Histogram,
    other: Histogram,
    line_sum: usize,
    lines: usize,
}

impl Evidence {
    fn threshold(&self) -> Option<u8> {
        let target = self.lines;
        if target < 112 {
            return None;
        }
        let (mut hit, mut count, mut best, mut threshold, mut found) = (0, 0, usize::MAX, 0, 0);
        for g in 0..220 {
            hit += self.dark[g];
            count += self.dark[g] + self.other[g];
            let cost = target + count - 2 * hit + 2 * count.abs_diff(target);
            if cost < best {
                best = cost;
                threshold = g;
                found = count;
            }
        }
        let goal = target as f64;
        (best as f64 <= 0.64 * goal && found as f64 >= 0.91 * goal && found as f64 <= 1.09 * goal)
            .then_some(threshold as u8)
    }
}

fn phase(known: &[u8], w: usize, span: usize, vertical: bool) -> Option<usize> {
    (2..=40.min(span / 5)).find(|&d| {
        let step = if vertical { w * d } else { d };
        let (mut same, mut other) = (0, 0);
        for i in (step..known.len()).step_by(5) {
            if (!vertical && i % w < d) || known[i] != 2 || known[i - step] == 0 {
                continue;
            }
            if known[i - step] == 2 {
                same += 1;
            } else {
                other += 1;
            }
            if other > 20 && same < 8 * other {
                break;
            }
        }
        same >= 48 && other as f64 <= 0.014 * same as f64
    })
}

struct Lattice {
    x: usize,
    y: usize,
    damage: usize,
    field: Vec<u8>,
    levels: Levels,
}
impl Lattice {
    fn measure(screen: &Screen, levels: Levels, data: &Evidence) -> Option<Self> {
        let w = screen.width;
        let x = phase(&data.sample, w, w, false)?;
        let y = phase(&data.sample, w, screen.height, true)?;
        let mut cells = vec![[0usize; 2]; x * y];
        for (i, &shade) in data.sample.iter().enumerate() {
            if shade != 0 {
                cells[(i % w) % x + ((i / w) % y) * x][shade as usize - 1] += 1;
            }
        }
        let mut field = Vec::with_capacity(x * y);
        let (mut damage, mut area) = (0, 0);
        for [paper, ink] in cells {
            if ink + paper < 8 {
                return None;
            }
            damage += ink.min(paper);
            area += usize::from(ink > paper);
            field.push(if ink > paper {
                levels.dot
            } else {
                levels.paper
            } as u8);
        }
        let coverage = area as f64 / field.len() as f64;
        if damage as f64 > 0.004 * levels.n as f64 || !(0.01..=0.32).contains(&coverage) {
            return None;
        }
        Some(Self {
            x,
            y,
            field,
            levels,
            damage,
        })
    }
    fn at(&self, i: usize, width: usize) -> u8 {
        self.field[(i % width) % self.x + (i / width % self.y) * self.x]
    }
    fn describe(&self, field: &mut [u8], stats: &mut [u32]) {
        field[..self.field.len()].copy_from_slice(&self.field);
        let l = &self.levels;
        for (out, value) in stats.iter_mut().zip(
            [self.x, self.y, self.damage, l.dot, l.paper]
                .into_iter()
                .chain(l.histogram),
        ) {
            *out = value as u32;
        }
    }
}

impl<'a> Screen<'a> {
    fn read(width: usize, src: &'a [u8], mask: &'a [u8], decoded: &'a [u8]) -> Option<Self> {
        if width > 65535 || mask.len() > 16 << 20 || src.len() != decoded.len() {
            return None;
        }
        let (height, _) = rows(src, width, width, mask.len())?;
        Some(Self {
            width,
            height,
            mask,
            src: src.as_chunks::<4>().0,
            decoded: decoded.as_chunks::<4>().0,
        })
    }
    fn paper(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        self.src
            .iter()
            .enumerate()
            .filter_map(|(i, p)| (self.mask[i] == 0 && p[3] == 255).then_some((i, p[0] as usize)))
    }
    fn levels(&self) -> Option<Levels> {
        let mut histogram = [0; 256];
        let mut n = 0usize;
        for (_, v) in self.paper() {
            histogram[v] += 1;
            n += 1;
        }
        let paper = mode(&histogram, 190, 255);
        let dot = mode(&histogram, 90, paper - 36);
        if n == 0
            || (histogram[paper] as f64) < 0.55 * n as f64
            || (histogram[dot] as f64) < 0.015 * n as f64
            || histogram[dot] as f64 > 0.27 * n as f64
        {
            return None;
        }
        Some(Levels {
            histogram,
            n,
            dot,
            paper,
        })
    }
    fn evidence(&self, l: &Levels) -> Option<Evidence> {
        let mut sample = vec![0; self.mask.len()];
        let (mut dark, mut other) = ([0; 256], [0; 256]);
        let (mut line_sum, mut lines, mut unclear) = (0, 0, 0);
        for (i, g) in self.paper() {
            let value = rounded_luma(&self.decoded[i]) as usize;
            if g < l.dot - 36 {
                dark[value] += 1;
                lines += 1;
                line_sum += g;
            } else {
                if g.abs_diff(l.dot) < 3 {
                    sample[i] = 2;
                } else if g.abs_diff(l.paper) < 3 {
                    sample[i] = 1;
                } else {
                    unclear += 1;
                }
                other[value] += 1;
            }
        }
        if unclear as f64 > 0.014 * l.n as f64 || lines as f64 > 0.14 * l.n as f64 {
            return None;
        }
        Some(Evidence {
            dark,
            other,
            sample,
            line_sum,
            lines,
        })
    }
    fn paint(&self, dots: &Lattice, e: &Evidence, target: &mut [Pixel]) -> Option<()> {
        let cut = e.threshold()?;
        let line = (e.line_sum as f64 / e.lines as f64).round() as u8;
        for (i, pixel) in target.iter_mut().enumerate() {
            if self.mask[i] == 0 {
                continue;
            }
            let shade = if rounded_luma(&self.decoded[i]) <= cut {
                line
            } else {
                dots.at(i, self.width)
            };
            *pixel = [shade, shade, shade, 255];
        }
        let level = mode(&dots.levels.histogram, 0, dots.levels.dot - 37) as u8;
        if let Some(model) =
            Continuation::new(self.width, self.src.as_flattened(), self.mask, level)
        {
            self.continue_lines(dots, target, cut, &model);
        }
        Some(())
    }

    fn neighborhood(&self, i: usize) -> impl Iterator<Item = usize> {
        let w = self.width;
        (i - 2 * w - 2..=i + 2 * w - 2)
            .step_by(w)
            .flat_map(|p| p..p + 5)
    }
    fn interior(&self, i: usize) -> bool {
        let (x, y) = (i % self.width, i / self.width);
        x >= 2 && y >= 2 && x + 2 < self.width && y + 2 < self.height
    }
    fn continue_lines(&self, dots: &Lattice, target: &mut [Pixel], cut: u8, model: &Continuation) {
        let mut fixed = vec![0; self.mask.len()];
        let ink = model.rule.level;
        for (i, p) in target.iter_mut().enumerate() {
            if self.mask[i] == 0 {
                fixed[i] = u8::from(self.src[i][0] == ink);
            } else if self.interior(i)
                && model.both(i)
                && self
                    .neighborhood(i)
                    .any(|j| rounded_luma(&self.decoded[j]) < cut)
            {
                fixed[i] = 1;
                p[..3].fill(ink);
            }
        }
        let shade = (dots.levels.dot - 36) as u8;
        // Defer all writes until every neighborhood has seen the same ink.
        let mut thin = vec![0; fixed.len()];
        for (i, p) in target.iter().enumerate() {
            if self.mask[i] == 0 || fixed[i] != 0 || p[0] >= shade || !self.interior(i) {
                continue;
            }
            let (mut line, mut dark) = (0i32, 0i32);
            for j in self.neighborhood(i) {
                line += i32::from(fixed[j]);
                dark += i32::from(target[j][0] < shade);
            }
            if dark <= 2 || (line >= 5 && dark - line < 7) {
                thin[i] = dots.at(i, self.width);
            }
        }
        for (p, v) in target.iter_mut().zip(thin) {
            if v != 0 {
                p[..3].fill(v);
            }
        }
    }
}

fn transfer(
    screen: Screen,
    field: &mut [u8],
    stats: &mut [u32],
    target: Option<&mut [u8]>,
) -> Option<usize> {
    if field.len() != 1600
        || stats.len() != 261
        || target
            .as_ref()
            .is_some_and(|v| v.len() != 4 * screen.mask.len())
    {
        return None;
    }
    let Some(levels) = screen.levels() else {
        return Some(0);
    };
    let Some(data) = screen.evidence(&levels) else {
        return Some(0);
    };
    let Some(dots) = Lattice::measure(&screen, levels, &data) else {
        return Some(0);
    };
    if let Some(buffer) = target
        && screen
            .paint(&dots, &data, buffer.as_chunks_mut::<4>().0)
            .is_none()
    {
        return Some(0);
    }
    dots.describe(field, stats);
    Some(1)
}
pub fn measure(
    width: usize,
    src: &[u8],
    mask: &[u8],
    decoded: &[u8],
    field: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    transfer(Screen::read(width, src, mask, decoded)?, field, stats, None)
}
pub fn restore(
    width: usize,
    src: &[u8],
    mask: &[u8],
    decoded: &[u8],
    field: &mut [u8],
    stats: &mut [u32],
    pixels: &mut [u8],
) -> Option<usize> {
    transfer(
        Screen::read(width, src, mask, decoded)?,
        field,
        stats,
        Some(pixels),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validating_does_not_paint_an_unsupported_screen() {
        let mut src = vec![255; 128 * 128 * 4];
        for i in 0..128 * 128 {
            if i % 8 < 2 && i / 128 % 8 < 2 {
                src[4 * i..4 * i + 3].fill(99);
            }
        }
        let mask = vec![0; 128 * 128];
        let mut tile = [0; 1600];
        let mut data = [0; 261];
        assert_eq!(
            measure(128, &src, &mask, &src, &mut tile, &mut data),
            Some(1)
        );
        assert_eq!(&data[..5], &[8, 8, 0, 99, 255]);
        let mut pixels = vec![19; src.len()];
        assert_eq!(
            restore(128, &src, &mask, &src, &mut tile, &mut data, &mut pixels),
            Some(0)
        );
        assert_eq!(
            restore(
                128,
                &src,
                &mask,
                &src,
                &mut tile,
                &mut data,
                &mut pixels[4..]
            ),
            None
        );
        assert!(pixels.iter().all(|&x| x == 19));
    }
}
