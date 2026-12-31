//! Chromatic printing on neutral art. Detection reads the original page
//! directly; only a supported paper patch is allowed to touch the edit.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dilate_disk,
    pattern::{Frame, rows},
    stroke::{frames, ink_pixels},
};

struct Print<'a> {
    frame: Frame<'a>,
    window: Rect,
    word: Rect,
}

impl<'a> Print<'a> {
    fn read(stride: usize, page: &'a [u8], config: &[u32], n: usize) -> Option<Self> {
        let width = *config.get(2)? as usize;
        let (window, word) = frames(width, n, config)?;
        if window.x + width > stride || n > 4_000_000 {
            return None;
        }
        let frame = Frame::view(page, stride, width, n)?;
        Some(Self {
            frame,
            window,
            word,
        })
    }
    fn inside(&self, x: usize, y: usize) -> bool {
        self.word.contains(x + self.window.x, y + self.window.y, 0)
    }
    fn pigments(&self, ink: &mut [u8]) -> bool {
        let (mut red, mut gold, mut neutral, mut rim) = (0, 0, 0, 0);
        let w = self.frame.w;
        for (y, line) in self.frame.lines().enumerate() {
            for (x, &[b, g, r, _]) in line.iter().enumerate() {
                let [b, g, r] = [b, g, r].map(i32::from);
                if self.inside(x, y) {
                    red += usize::from(r - g > 95 && r - b > 80 && b - g > -8);
                    gold += usize::from(g - b > 95 && r - b > 140);
                } else {
                    rim += 1;
                    neutral += usize::from(r.max(g).max(b) - r.min(g).min(b) < 18);
                }
                ink[y * w + x] = u8::from(r - b.min(g) > 6);
            }
        }
        let area = (self.word.w * self.word.h) as f64;
        rim > 0
            && red as f64 >= 0.09 * area
            && gold as f64 >= 0.1 * area
            && neutral as f64 >= 0.62 * rim as f64
    }
    fn duotone(&self, out: &mut [u8]) -> Option<usize> {
        let mut ink = plane(out.len())?;
        if !self.pigments(&mut ink) {
            return Some(0);
        }
        let w = self.frame.w;
        let mut owned = plane(out.len())?;
        let mut active = 0;
        scan(&mut ink, w, Neighbors::Eight, 40, |part, runs| {
            let within = ink_pixels(runs)
                .filter(|i| self.inside(i % w, i / w))
                .count();
            if 2 * within >= part.area {
                active += within;
                for r in runs {
                    owned[r.range()].fill(1);
                }
            }
            Some(())
        })?;
        if (active as f64) < 0.35 * (self.word.w * self.word.h) as f64 {
            return Some(0);
        }
        dilate_disk(&owned, w, 2, out).then_some(1)
    }
    fn letters(&self, part: Component) -> bool {
        let r = self.window;
        let text = self.word;
        part.width() >= 2
            && part.height() >= 3
            && part.width() <= text.w + 2
            && (part.height() as f64) <= 1.65 * text.w as f64
            && part.margin(r.w, r.h) > 1
            && part.left + r.x + 3 >= text.x
            && part.top + r.y + 3 >= text.y
            && part.right + r.x <= text.x + text.w + 3
            && part.bottom + r.y <= text.y + text.h + 3
    }
    fn paper(&self, part: Component, ink: &[u8]) -> Option<[u8; 3]> {
        let f = self.frame;
        let region = part.padded(f.w, f.h, 4);
        let face = part.rect();
        let mut samples = 0;
        let mut values = [Vec::new(), Vec::new(), Vec::new()];
        for y in region.rows() {
            for x in region.x..region.x + region.w {
                if face.contains(x, y, 1) {
                    continue;
                }
                samples += 1;
                let pixel = f.pixel(x, y);
                if ink[y * f.w + x] != 0 || pixel[0].min(pixel[1]).min(pixel[2]) < 180 {
                    continue;
                }
                for (v, &level) in values.iter_mut().zip(pixel) {
                    v.push(level);
                }
            }
        }
        let n = values[0].len();
        if (n as f64) < 12f64.max(0.68 * samples as f64) {
            return None;
        }
        let mut tone = [0; 3];
        for (dst, channel) in tone.iter_mut().zip(&mut values) {
            channel.sort_unstable();
            if channel[(0.8 * n as f64) as usize] - channel[(0.2 * n as f64) as usize] > 27 {
                return None;
            }
            *dst = channel[n / 2];
        }
        Some(tone)
    }
    fn color(
        &self,
        part: Component,
        runs: &[Run],
        tone: [u8; 3],
        out: &mut [u8],
        colors: &mut [[u8; 3]],
    ) -> Option<()> {
        let f = self.frame;
        let rect = part.padded(f.w, f.h, 3);
        let local = rect.raster(runs, f.w)?;
        let mut support = plane(local.len())?;
        dilate_disk(&local, rect.w, 3, &mut support).then_some(())?;
        for (j, &on) in support.iter().enumerate() {
            if on == 0 {
                continue;
            }
            let i = rect.index(j, f.w);
            let &[b, g, r, _] = f.at(i);
            if r.saturating_sub(b.min(g)) < 5 && r.min(b).min(g) < 190 {
                continue;
            }
            out[i] = 1;
            colors[i] = tone;
        }
        Some(())
    }
}

pub fn duotone(stride: usize, page: &[u8], layout: &[u32], out: &mut [u8]) -> Option<usize> {
    Print::read(stride, page, layout, out.len())?.duotone(out)
}
pub fn lettering(
    stride: usize,
    page: &[u8],
    layout: &[u32],
    data: &mut [u8],
    pixels: &mut [u8],
) -> Option<usize> {
    let n = data.len();
    if n > 220000 || pixels.len() != 3 * n {
        return None;
    }
    let print = Print::read(stride, page, layout, n)?;
    let mut ink = plane(n)?;
    for (v, &[b, g, r, _]) in ink.iter_mut().zip(print.frame.lines().flatten()) {
        *v = u8::from(r.saturating_sub(g) > 34 && r.saturating_sub(b) > 27 && g < 198);
    }
    let mut work = ink.clone();
    let mut printed = 0;
    let mut strokes = Vec::new();
    let colors = pixels.as_chunks_mut::<3>().0;
    data.fill(0);
    colors.fill([0; 3]);
    scan(
        &mut work,
        print.frame.w,
        Neighbors::Eight,
        5,
        |part, runs| {
            if print.letters(part)
                && let Some(tone) = print.paper(part, &ink)
            {
                strokes.push((part, runs.to_vec(), tone));
                printed += part.area;
            }
            Some(())
        },
    )?;
    if (printed as f64) < 24f64.max(0.016 * print.word.w as f64 * print.word.h as f64) {
        return Some(0);
    }
    // Match maskComponents: smaller strokes overwrite the expanded margin
    // of larger ones. Equal areas preserve scan order on shaded paper.
    strokes.sort_by_key(|(part, _, _)| std::cmp::Reverse(part.area));
    for (part, runs, tone) in strokes {
        print.color(part, &runs, tone, data, colors)?;
    }
    Some(1)
}

pub fn finish(
    width: usize,
    mask: &[u8],
    pixels: &[u8],
    layout: &[u32],
    page: &mut [u8],
) -> Option<usize> {
    let &[stride] = layout else {
        return None;
    };
    let (_, pitch) = rows(page, stride as usize, width, mask.len())?;
    let mut rest = plane(mask.len())?;
    if pixels.len() != mask.len() * 3 {
        return None;
    }
    let address = |i: usize| i / width * pitch + i % width * 4;
    for (i, &on) in mask.iter().enumerate() {
        if on == 0 {
            continue;
        }
        let p = address(i);
        rest[i] = u8::from(page[p + 2].saturating_sub(page[p].min(page[p + 1])) > 15);
    }
    let mut rim = plane(mask.len())?;
    dilate_disk(&rest, width, 3, &mut rim).then_some(())?;
    for (i, (&in_rim, &on)) in rim.iter().zip(mask).enumerate() {
        if in_rim != 0 && on != 0 {
            let p = address(i);
            page[p..p + 3].copy_from_slice(&pixels[i * 3..i * 3 + 3]);
        }
    }
    Some(1)
}
