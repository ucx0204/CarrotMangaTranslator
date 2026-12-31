//! White stock with a faint compression bridge between letters and rays.
//! Return a crop-local mask and an observed colour. Leave both the source
//! and all caller-visible pixels alone until every selected stroke passes.
use crate::{
    Neighbors, Rect,
    components::{Component, Run, plane, scan},
    masks::{dilate_disk, distances},
    pattern::{Frame, rounded_luma},
    rgba::{Channels, Rgb, order_index},
    stroke::ink_pixels,
};

fn grow(mask: &[u8], width: usize, radius: usize) -> Option<Vec<u8>> {
    let mut result = plane(mask.len())?;
    dilate_disk(mask, width, radius, &mut result).then_some(result)
}
struct Paper<'a> {
    src: Frame<'a>,
    word: Rect,
    local: Vec<u8>,
    lum: Vec<u8>,
    bank: Vec<u8>,
}
impl<'a> Paper<'a> {
    fn new(src: Frame<'a>, pitch: usize, mask: &[u8], word: Rect) -> Option<Self> {
        let n = src.w * src.h;
        let mut local = plane(n)?;
        let mut lum = plane(n)?;
        for (y, row) in src.lines().enumerate() {
            for (x, p) in row.iter().enumerate() {
                local[y * src.w + x] = u8::from(mask[y * pitch + x] != 0);
                lum[y * src.w + x] = rounded_luma(p);
            }
        }
        let bank = grow(&local, src.w, 10)?;
        Some(Self {
            src,
            word,
            local,
            lum,
            bank,
        })
    }
    fn threshold(&self, fringe: bool) -> Option<u8> {
        let mut hist = [0; 256];
        let mut count = 0;
        for (&tone, &on) in self.lum.iter().zip(&self.bank) {
            if on != 0 {
                hist[tone as usize] += 1;
                count += 1;
            }
        }
        let level = order_index(&hist, (0.91 * f64::from(count)) as usize);
        if count == 0 || level < 249 {
            return None;
        }
        Some(level - if fringe { 10 } else { 5 })
    }
    fn accept(&self, part: Component, runs: &[Run], near: &[u8]) -> bool {
        let word = self.word;
        if !part.interior(self.src.w, self.src.h)
            || part.width().min(part.height()) as f64 >= 0.65 * word.w.max(word.h) as f64
            || part.area as f64 >= 0.38 * word.w as f64 * word.h as f64
        {
            return false;
        }
        let mut count = 0;
        let mut detached = false;
        for i in ink_pixels(runs) {
            if near[i] != 0 {
                count += 1;
            } else if self.lum[i] < 235 || self.bank[i] == 0 {
                detached = true;
            }
        }
        !detached || f64::from(count) >= 0.98 * part.area as f64
    }
    fn letters(&self, cut: u8, accepted: &mut [u8]) -> Option<bool> {
        let mut ink = self
            .lum
            .iter()
            .map(|&v| u8::from(v < cut))
            .collect::<Vec<_>>();
        let near = grow(&self.local, self.src.w, 5)?;
        let (mut valid, mut found) = (true, false);
        scan(&mut ink, self.src.w, Neighbors::Eight, 1, |part, runs| {
            if !valid || !ink_pixels(runs).any(|i| self.local[i] != 0) {
                return Some(());
            }
            if !self.accept(part, runs, &near) {
                valid = false;
                return Some(());
            }
            for run in runs {
                accepted[run.range()].fill(1);
            }
            found = true;
            Some(())
        })?;
        Some(valid && found)
    }

    fn separate(&mut self, cut: u8, letters: &[u8], fill: &mut [u8], gap: &[u8]) -> Option<bool> {
        let other: Vec<u8> = self
            .lum
            .iter()
            .zip(letters)
            .map(|(&v, &on)| u8::from(v < cut && on == 0))
            .collect();
        let border = distances(&other, self.src.w)?;
        let (mut samples, mut free, mut bright) = (0, 0, 0);
        for (i, bit) in self.bank.iter_mut().enumerate() {
            if *bit == 0 {
                continue;
            }
            *bit = u8::from(f64::from(border[i]) > 3.3);
            if gap[i] != 0 {
                continue;
            }
            samples += 1;
            free += i32::from(*bit);
            bright += i32::from(self.lum[i] > 244);
        }
        if free < 90
            || f64::from(free) < 0.65 * f64::from(samples)
            || f64::from(bright) < 0.9 * f64::from(samples)
        {
            return Some(false);
        }
        let stroke = distances(letters, self.src.w)?;
        for (i, bit) in fill.iter_mut().enumerate() {
            if f64::from(border[i]) <= f64::from(stroke[i]) + 0.7 {
                *bit = 0
            }
        }
        Some(true)
    }
    fn color(&self, gap: &[u8]) -> Option<Rgb> {
        let mut colors = Channels::default();
        let (mut n, mut bright) = (0, 0);
        for (i, &bit) in self.bank.iter().enumerate() {
            if bit == 0 || gap[i] != 0 {
                continue;
            }
            n += 1;
            bright += usize::from(self.lum[i] > 244);
            colors.add(self.src.at(i));
        }
        if n < 12 || (bright as f64) < 0.975 * n as f64 {
            return None;
        }
        let color = colors.order(n / 2);
        color.iter().all(|&v| v >= 243).then_some(color)
    }
}
pub fn measure(
    pitch: usize,
    src: &[u8],
    mask: &[u8],
    params: &[u32],
    fill: &mut [u8],
    color: &mut [u8],
) -> Option<usize> {
    let &[w, h, mode @ 0..=1, ..] = params else {
        return None;
    };
    let (w, h) = (w as usize, h as usize);
    let word = Rect::read(&params[3..])?;
    if params.len() != 7
        || !word.inside(w, h)
        || w.max(h) > 65535
        || w * h > 4 << 20
        || w * h != fill.len()
        || color.len() != 3
        || mask.len() != src.len() / 4
    {
        return None;
    }
    let source = Frame::view(src, pitch, w, fill.len())?;
    let mut paper = Paper::new(source, pitch, mask, word)?;
    let Some(cut) = paper.threshold(mode == 1) else {
        return Some(0);
    };
    let mut letters = plane(fill.len())?;
    if !paper.letters(cut, &mut letters)? {
        return Some(0);
    }
    if !dilate_disk(&letters, w, 2, fill) {
        return None;
    }
    let gap = grow(fill, w, 3)?;
    if mode != 0 && !paper.separate(cut, &letters, fill, &gap)? {
        return Some(0);
    }
    let Some(stock) = paper.color(&gap) else {
        return Some(0);
    };
    color.copy_from_slice(&stock);
    Some(1)
}
