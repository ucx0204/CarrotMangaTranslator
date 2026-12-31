//! Restore a light backdrop behind repeated lettering. The disclosed page
//! supplies every intensity and texture donor. Pixels belonging to foreground
//! artwork remain barriers even when they lie in the middle of the selection.
use crate::{
    Rect,
    rgba::{Image, Rgb},
};

const RADIUS: usize = 5;
const SIDE: usize = 2 * RADIUS + 1;
const STEP: usize = 4;

struct Field<'a> {
    w: usize,
    h: usize,
    ink: &'a [u8],
    open: &'a [u8],
    tone: Vec<f32>,
}

// Queue order is observable because the relaxation reads the latest value
// of its neighbours. Keep row order and up, left, right, down visit order.
#[inline]
fn adjacent(i: usize, w: usize, n: usize, mut visit: impl FnMut(usize)) {
    if i >= w {
        visit(i - w)
    }
    let x = i % w;
    if x != 0 {
        visit(i - 1)
    }
    if x + 1 < w {
        visit(i + 1)
    }
    if i + w < n {
        visit(i + w)
    }
}

impl Field<'_> {
    fn read_paper(&mut self, page: Image<'_>, rect: Rect) -> Option<usize> {
        let mut known = 0;
        let mut hidden = 0;
        for (y, row) in rect.rows().enumerate() {
            let src = &page.pixels[page.full().row(row, rect)];
            for (x, &[a, b, c, _]) in src.iter().enumerate() {
                let i = y * self.w + x;
                if self.ink[i] != 0 {
                    hidden += 1;
                } else if self.open[i] != 0 {
                    let lo = a.min(b).min(c);
                    if lo < 145 || a.max(b).max(c) - lo > 10 {
                        return None;
                    }
                    self.tone[i] = f32::from(u16::from(a) + 2 * u16::from(b) + u16::from(c)) / 4.;
                    known += 1;
                }
            }
        }
        (hidden > 0 && 2 * known >= hidden).then_some(hidden)
    }

    fn estimate(&mut self, hidden: usize) -> bool {
        let w = self.w;
        let ink = self.ink;
        let n = ink.len();
        // Seed the first wave directly, without a queue entry per visible
        // paper pixel. Only the hidden part of the selected area needs work.
        let mut queue = Vec::<u32>::with_capacity(hidden);
        let tone = &mut self.tone;
        let mut spread = |i: usize, queue: &mut Vec<u32>| {
            adjacent(i, w, n, |j| {
                if ink[j] != 0 && tone[j] == 0. {
                    tone[j] = tone[i];
                    queue.push(j as u32);
                }
            });
        };
        for (i, (&src, &mask)) in self.open.iter().zip(ink).enumerate() {
            if src != 0 && mask == 0 {
                spread(i, &mut queue)
            }
        }
        let mut k = 0;
        while k < queue.len() {
            spread(queue[k] as usize, &mut queue);
            k += 1;
        }
        if 20 * (hidden - k) > hidden {
            return false;
        }
        for _ in 0..18 {
            for &j in &queue {
                let i = j as usize;
                let mut sum = 0.;
                let mut count = 0;
                adjacent(i, w, n, |p| {
                    if tone[p] != 0. {
                        sum += f64::from(tone[p]);
                        count += 1;
                    }
                });
                let previous = f64::from(tone[i]);
                tone[i] = (previous + 1.45 * (sum / f64::from(count) - previous)) as f32;
            }
        }
        if k == hidden {
            return true;
        }
        for (i, &bit) in ink.iter().enumerate() {
            if bit != 0 && self.tone[i] == 0. {
                let Some(value) = self.tip(i % w, i / w) else {
                    return false;
                };
                self.tone[i] = value;
            }
        }
        true
    }

    fn tip(&self, x: usize, y: usize) -> Option<f32> {
        let mut sum = 0.;
        let mut weight = 0.;
        for dy in (-24isize..=24).step_by(3) {
            let ty = y.wrapping_add_signed(dy);
            if ty >= self.h {
                continue;
            }
            for dx in (-24isize..=24).step_by(3) {
                let tx = x.wrapping_add_signed(dx);
                if tx >= self.w {
                    continue;
                }
                let value = self.tone[ty * self.w + tx];
                if value == 0. {
                    continue;
                }
                let scale = 1. / (1 + dx * dx + dy * dy) as f64;
                sum += f64::from(value) * scale;
                weight += scale;
            }
        }
        (weight != 0.).then(|| (sum / weight) as f32)
    }

    // Consecutive columns with a full vertical run form a complete donor.
    // Enumerate the same centres as an 11x11 stencil in one linear pass.
    fn donors(&self) -> Vec<u32> {
        let mut heights = vec![0u8; self.w];
        let mut donors = Vec::new();
        for y in 0..self.h {
            let mut length = 0;
            for (x, streak) in heights.iter_mut().enumerate() {
                let i = y * self.w + x;
                *streak = if self.open[i] != 0 && self.ink[i] == 0 {
                    streak.saturating_add(1)
                } else {
                    0
                };
                length = if *streak >= SIDE as u8 { length + 1 } else { 0 };
                if length >= SIDE {
                    donors.push((i - RADIUS * (self.w + 1)) as u32);
                }
            }
        }
        donors
    }

    fn samples(&self, x: usize, y: usize, taps: &mut Vec<Tap>) -> bool {
        taps.clear();
        let i = y * self.w + x;
        let mut selected = false;
        for ty in y.saturating_sub(RADIUS)..=(y + RADIUS).min(self.h - 1) {
            for tx in x.saturating_sub(RADIUS)..=(x + RADIUS).min(self.w - 1) {
                let local = ty * self.w + tx;
                if self.open[local] == 0 {
                    continue;
                }
                let hidden = self.ink[local] != 0;
                selected |= hidden;
                let distance = 1 + x.abs_diff(tx) + y.abs_diff(ty);
                taps.push(Tap {
                    step: local as isize - i as isize,
                    value: f64::from(self.tone[local]),
                    hidden,
                    weight: 1. / distance.pow(3) as f64,
                });
            }
        }
        selected
    }

    fn donor(&self, donors: &[u32], x: usize, y: usize, taps: &[Tap]) -> usize {
        let mut best = 0;
        let mut error = f64::INFINITY;
        let mut seed = ((y * self.w + x + 31) as u32).wrapping_mul(16807);
        for _ in 0..160 {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let j = donors[seed as usize % donors.len()] as usize;
            let dx = (j % self.w).abs_diff(x);
            let dy = (j / self.w).abs_diff(y);
            let mut cost = 0.008 * (dx * dx + dy * dy) as f64;
            if cost >= error {
                continue;
            }
            // The matching pass takes alternating *visible* taps. Do not
            // subsample before clipping, or the donor changes near artwork.
            for tap in taps.iter().step_by(2) {
                let delta = tap.value - f64::from(self.tone[j.wrapping_add_signed(tap.step)]);
                cost += delta * delta * if tap.hidden { 0.15 } else { 1. };
                if cost >= error {
                    break;
                }
            }
            if cost < error {
                error = cost;
                best = j;
            }
        }
        best
    }

    fn transfer(&self, out: &mut [Rgb]) {
        let donors = self.donors();
        let mut taps = Vec::with_capacity(SIDE * SIDE);
        // Only eleven rows overlap. Publish each finished row to separate
        // storage so subsequent comparisons still read the untouched field.
        let mut rows = vec![[0f32; 2]; SIDE * self.w];
        let mut first = 0;
        for y in (0..self.h).step_by(STEP) {
            if donors.len() >= 64 {
                for x in (0..self.w).step_by(STEP) {
                    if !self.samples(x, y, &mut taps) {
                        continue;
                    }
                    let donor = self.donor(&donors, x, y, &taps);
                    for tap in &taps {
                        if !tap.hidden {
                            continue;
                        }
                        let local = (y * self.w + x).wrapping_add_signed(tap.step);
                        let k = local % rows.len();
                        let source = self.tone[donor.wrapping_add_signed(tap.step)];
                        let [sum, mass] = &mut rows[k];
                        *sum = (f64::from(*sum) + tap.weight * f64::from(source)) as f32;
                        *mass = (f64::from(*mass) + tap.weight) as f32;
                    }
                }
            }
            let limit = if y + STEP >= self.h {
                self.h
            } else {
                (y + STEP).saturating_sub(RADIUS)
            };
            while first < limit {
                let pos = (first % SIDE) * self.w;
                for (x, cell) in rows[pos..pos + self.w].iter_mut().enumerate() {
                    let i = first * self.w + x;
                    let [sum, mass] = std::mem::take(cell);
                    let v = if mass == 0. { self.tone[i] } else { sum / mass };
                    out[i] = if self.ink[i] == 0 {
                        [0; 3]
                    } else {
                        [(f64::from(v) + 0.5).floor() as i32 as u8; 3]
                    };
                }
                first += 1;
            }
        }
    }
}

struct Tap {
    step: isize,
    value: f64,
    hidden: bool,
    weight: f64,
}

pub fn restore(
    width: usize,
    page: &[u8],
    plan: &[u32],
    ink: &[u8],
    open: &[u8],
    pixels: &mut [u8],
) -> Option<usize> {
    let page = Image::new(width, page)?;
    let rect = Rect::read(plan)?;
    let n = rect.pixels()?;
    if plan.len() != 4
        || !rect.inside(page.width, page.height)
        || rect.w < 70
        || rect.h < 70
        || n > 2_000_000
        || ink.len() != n
        || open.len() != n
        || pixels.len() != 3 * n
    {
        return None;
    }
    let mut field = Field {
        w: rect.w,
        h: rect.h,
        ink,
        open,
        tone: vec![0.; n],
    };
    let Some(hidden) = field.read_paper(page, rect) else {
        return Some(0);
    };
    if !field.estimate(hidden) {
        return Some(0);
    }
    field.transfer(pixels.as_chunks_mut::<3>().0);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn donor_centres_skip_a_single_obscured_pixel_and_keep_order() {
        let (w, h) = (89, 97);
        let mut ink = vec![0; w * h];
        let mut open = vec![1; w * h];
        for i in (63..ink.len()).step_by(241) {
            ink[i] = 1
        }
        for i in (179..ink.len()).step_by(557) {
            open[i] = 0
        }
        let field = Field {
            w,
            h,
            ink: &ink,
            open: &open,
            tone: vec![],
        };
        let mut expected = Vec::new();
        for y in RADIUS..h - RADIUS {
            for x in RADIUS..w - RADIUS {
                if (y - RADIUS..=y + RADIUS).all(|ty| {
                    (x - RADIUS..=x + RADIUS)
                        .all(|tx| open[ty * w + tx] != 0 && ink[ty * w + tx] == 0)
                }) {
                    expected.push((y * w + x) as u32);
                }
            }
        }
        assert!(!expected.is_empty());
        assert_eq!(field.donors(), expected);
    }

    #[test]
    fn round_trip_detached_tips_through_real_paper_only() {
        let (w, h) = (81, 93);
        let page = vec![210; 4 * w * h];
        let mut ink = vec![0; w * h];
        let mut open = vec![1; w * h];
        let mut out = vec![9; 3 * w * h];
        let frame = [0, 0, w as u32, h as u32];
        ink[..100].fill(1);
        let mid = 39 * w + 41;
        for i in [mid - 1, mid + 1, mid - w, mid + w] {
            open[i] = 0
        }
        ink[mid] = 1;
        assert_eq!(restore(w, &page, &frame, &ink, &open, &mut out), Some(1));
        for (i, p) in out.as_chunks::<3>().0.iter().enumerate() {
            assert_eq!(*p, [ink[i] * 210; 3]);
        }
        open.fill(0);
        out.fill(17);
        assert_eq!(restore(w, &page, &frame, &ink, &open, &mut out), Some(0));
        assert_eq!(restore(w, &page, &frame, &ink, &open[1..], &mut out), None);
        assert_eq!(restore(w, &page, &frame, &ink, &open, &mut out[1..]), None);
        assert!(out.iter().all(|&x| x == 17));
    }
}
