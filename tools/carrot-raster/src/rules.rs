//! Reconstruct oblique rules only when the independently held samples
//! confirm the same displacement as both sides of the missing stroke.
use crate::{masks, pattern, screen};

#[derive(Clone, Copy)]
pub(crate) struct Rule {
    pub x: i32,
    pub y: i32,
    pub score: f64,
    pub level: u8,
}

struct Samples<'a> {
    width: i32,
    bank: &'a [u8],
    levels: &'a [u8],
}

impl Samples<'_> {
    fn support(&self, sample: &[(i32, i32)], dx: i32, dy: i32) -> f64 {
        let step = dx + dy * self.width;
        let (mut hits, mut total) = (0, 0);
        for &(i, x) in sample {
            for sign in [1, -1] {
                let p = (i + step * sign) as usize;
                if (x + dx * sign) as u32 >= self.width as u32
                    || p >= self.bank.len()
                    || self.bank[p] == 0
                {
                    continue;
                }
                total += 1;
                hits += self.levels[p] as usize;
            }
        }
        if total * 2 < sample.len() {
            0.
        } else {
            hits as f64 / total as f64
        }
    }

    fn search(&self, train: &[(i32, i32)], hint: screen::Shift, level: u8) -> Option<Rule> {
        let horizontal = hint.dx.abs() > hint.dy.abs();
        let slope = if horizontal {
            hint.dy as f64 / hint.dx as f64
        } else {
            hint.dx as f64 / hint.dy as f64
        };
        let (mut best, mut rule) = (0.93, None);
        for span in 9..=96 {
            let projected = slope * span as f64;
            let mid = projected.floor() as i32 + i32::from(projected - projected.floor() >= 0.5);
            for b in mid - 1..=mid + 1 {
                let (x, y) = if horizontal { (span, b) } else { (b, span) };
                let score = self.support(train, x, y);
                let adjusted = score - 0.000004 * span as f64;
                if adjusted > best {
                    best = adjusted;
                    rule = Some(Rule { x, y, score, level });
                }
            }
        }
        rule
    }
}

pub(crate) fn find(width: usize, original: &[u8], stencil: &[u8], level: u8) -> Option<Rule> {
    let mut bank = vec![0; stencil.len()];
    let mut levels = vec![0; stencil.len()];
    let mut count = 0;
    for (i, pixel) in original.as_chunks::<4>().0.iter().enumerate() {
        if stencil[i] != 0 || pixel[3] != 255 {
            continue;
        }
        bank[i] = 1;
        if pixel[0] == level {
            levels[i] = 1;
            count += 1usize;
        }
    }
    if count < 260 {
        return None;
    }
    let samples = Samples {
        width: width as i32,
        bank: &bank,
        levels: &levels,
    };
    let every = (count / 1300).max(1);
    let step = (count - count.div_ceil(5)).div_ceil(14000);
    let mut probe = Vec::with_capacity(count.div_ceil(every));
    let mut held = Vec::with_capacity(count.div_ceil(5));
    let mut train = Vec::with_capacity(count.min(14000));
    for (j, (i, _)) in levels
        .iter()
        .enumerate()
        .filter(|&(_, &on)| on != 0)
        .enumerate()
    {
        let point = (i as i32, (i % width) as i32);
        if j % every == 0 {
            probe.push(i as u32);
        }
        if j % 5 == 0 {
            held.push(point);
        } else if (j - j.div_ceil(5)).is_multiple_of(step) {
            train.push(point);
        }
    }
    let hint = screen::strongest(width, &levels, &bank, &probe)?;
    let rule = samples.search(&train, hint, level)?;
    (samples.support(&held, rule.x, rule.y) > 0.93).then_some(rule)
}

pub fn estimate(
    width: usize,
    original: &[u8],
    stencil: &[u8],
    level: &[u8],
    out: &mut [f64],
) -> Option<usize> {
    if width > 65535 || stencil.len() > 16 << 20 || out.len() != 3 || level.len() != 1 {
        return None;
    }
    pattern::rows(original, width, width, stencil.len())?;
    let Some(rule) = find(width, original, stencil, level[0]) else {
        return Some(0);
    };
    out.copy_from_slice(&[rule.x as f64, rule.y as f64, rule.score]);
    Some(1)
}

pub(crate) struct Continuation<'a> {
    width: i32,
    original: &'a [u8],
    stencil: &'a [u8],
    outer: Vec<u8>,
    pub rule: Rule,
}

impl<'a> Continuation<'a> {
    pub(crate) fn new(
        width: usize,
        original: &'a [u8],
        stencil: &'a [u8],
        level: u8,
    ) -> Option<Self> {
        let rule = find(width, original, stencil, level)?;
        let mut outer = vec![0; stencil.len()];
        masks::dilate_disk(stencil, width, 3, &mut outer).then_some(Self {
            width: width as i32,
            original,
            stencil,
            outer,
            rule,
        })
    }
    fn ray(&self, i: i32, sign: i32) -> bool {
        let stride = sign * (self.rule.y * self.width + self.rule.x);
        for k in 1..=24 {
            let j = (i + stride * k) as usize;
            let x = i % self.width + k * sign * self.rule.x;
            if x as u32 >= self.width as u32 || j >= self.stencil.len() {
                return false;
            }
            if self.stencil[j] != 0 || self.original[4 * j + 3] != 255 {
                continue;
            }
            let value = self.original[4 * j];
            if value == self.rule.level {
                return true;
            }
            if self.outer[j] == 0 && value > 95 {
                return false;
            }
        }
        false
    }
    pub(crate) fn both(&self, i: usize) -> bool {
        self.ray(i as i32, 1) && self.ray(i as i32, -1)
    }
}
