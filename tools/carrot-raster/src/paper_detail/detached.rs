//! Detached dialogue on white or reversed stock. Read only the registered
//! strokes. A neighbouring sound or an unregistered pen can veto a fill.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dialogue::{detached, packed::PackedRows},
    paper_retry::neutral,
    white_paper::Region,
};

type Ink = PackedRows<5>;

struct Reading<'a> {
    frame: Rect,
    word: Rect,
    owner: Option<Region<'a>>,
    text: Region<'a>,
    reserve: &'a [[f64; 4]],
    em: f64,
    comma: bool,
}

impl Reading<'_> {
    fn permitted(&self, x: usize, y: usize) -> bool {
        self.word.contains(x, y, 0)
            && self.owner.is_none_or(|m| m.contains(x, y))
            && !self.reserve.iter().any(|&[u, v, w, h]| {
                x as f64 >= u && y as f64 >= v && (x as f64) < u + w && (y as f64) < v + h
            })
    }

    fn support(&self, runs: &[Run]) -> (usize, bool) {
        let mut count = 0;
        let mut allowed = true;
        let frame = self.frame;
        for run in runs {
            let r = run.range();
            let x = frame.x + r.start % frame.w;
            let y = frame.y + r.start / frame.w;
            for u in x..x + r.len() {
                count += super::printed(self.text, u, y);
                allowed = allowed && self.permitted(u, y);
            }
        }
        (count, allowed)
    }

    fn final_comma(&self, p: Component, body: &[Component]) -> bool {
        let end = (self.word.x + self.word.w) as f64;
        (p.right + self.frame.x) as f64 >= end - 0.4 * self.em
            && p.width().max(p.height()) as f64 <= 0.46 * self.em
            && p.area as f64 >= 0.022 * self.em * self.em
            && body.iter().any(|a| {
                a.right <= p.left
                    && ((p.left - a.right) as f64) < 0.3 * self.em
                    && (p.bottom.abs_diff(a.bottom) as f64) < 0.23 * self.em
            })
    }

    fn letters(&self, gray: &[u8], out: &mut [u8]) -> Option<Ink> {
        let w = self.frame.w;
        let mut ink = Ink::new(w, self.frame.h);
        let mut body = Vec::new();
        let mut weak = None;
        let (mut glyphs, mut covered, mut area) = (0usize, 0usize, 0usize);
        for (seed, &level) in out.iter_mut().zip(gray) {
            *seed = u8::from(level < 213);
        }
        scan(out, w, Neighbors::Eight, 2, |p, runs| {
            let (count, allowed) = self.support(runs);
            if !allowed || !detached(p, self.frame, self.word) {
                return (count as f64 <= 0.025 * p.area as f64).then_some(());
            }
            let size = p.width().max(p.height()) as f64;
            if size > 1.9 * self.em {
                return None;
            }
            if count as f64 >= 0.45 * p.area as f64 {
                glyphs += usize::from(size >= 0.55 * self.em);
                if self.comma && p.height() as f64 >= 0.6 * self.em {
                    body.push(p);
                }
                ink.add_runs(runs, w, 0, 0);
            } else if count != 0 {
                if !self.comma || weak.is_some() {
                    return None;
                }
                weak = Some((p, runs.to_vec()));
            } else if p.area >= 5 {
                return None;
            }
            covered += count;
            area += p.area;
            Some(())
        })?;
        let n = (self.word.w * self.word.h) as f64;
        let area = area as f64;
        let covered = covered as f64;
        if glyphs < 6
            || area < 0.065 * n
            || area > 0.29 * n
            || covered < 0.75 * area
            || covered
                < 0.58
                    * self
                        .text
                        .data
                        .iter()
                        .map(|&v| usize::from(v))
                        .sum::<usize>() as f64
        {
            return None;
        }
        self.reject_outliers(&ink, gray, out)?;
        if let Some((point, runs)) = weak {
            self.final_comma(point, &body).then_some(())?;
            ink.add_runs(&runs, w, 0, 0);
        }
        Some(ink)
    }

    // Body strokes are detached at least four pixels from the frame.
    // A distance <= 1 therefore tests exactly these five registered sites.
    // Keep a weak comma out of the pen test until the body has passed.
    fn reject_outliers(&self, ink: &Ink, gray: &[u8], out: &mut [u8]) -> Option<()> {
        let w = self.frame.w;
        for (y, row) in out.chunks_exact_mut(w).enumerate() {
            for (col, chunk) in row.chunks_mut(Ink::SPAN).enumerate() {
                let mut remaining = (ink.line(y)[col] >> 5) & ((1u64 << chunk.len()) - 1);
                while remaining != 0 {
                    let j = remaining.trailing_zeros() as usize;
                    remaining &= remaining - 1;
                    let x = col * Ink::SPAN + j;
                    if gray[y * w + x] >= 180 {
                        continue;
                    }
                    let (u, v) = (x + self.frame.x, y + self.frame.y);
                    let m = self.text;
                    let close = m.contains(u, v) || m.supports(u, v, &[1, 0]);
                    chunk[j] = u8::from(!close);
                }
            }
        }
        scan(out, w, Neighbors::Eight, 5, |_, _| None)
    }

    fn measure(&self, gray: &[u8], ink: &Ink, out: &mut [u8]) -> bool {
        let Rect { x, y, w, h } = self.frame;
        let cols = (x % 8 + w).div_ceil(8);
        let mut cells = vec![0u8; cols * (y % 8 + h).div_ceil(8)];
        let (mut paper, mut white, mut almost) = (0usize, 0usize, 0usize);
        for (v, row) in out.chunks_exact_mut(w).enumerate() {
            let band = (v + y % 8) / 8 * cols;
            for (col, chunk) in row.chunks_mut(Ink::SPAN).enumerate() {
                let [near, paint, sample] = ink.paper_bands(v, col);
                let letters = ink.line(v)[col] >> 5;
                for (j, value) in chunk.iter_mut().enumerate() {
                    let u = col * Ink::SPAN + j;
                    let bit = 1u64 << j;
                    let tone = gray[v * w + u];
                    if sample & bit != 0 && near & bit == 0 {
                        if tone < 215 {
                            return false;
                        }
                        paper += 1;
                        white += usize::from(tone >= 252);
                        almost += usize::from(tone >= 241);
                    }
                    if tone == 255 {
                        continue;
                    }
                    *value = u8::from(paint & bit != 0 && self.permitted(x + u, y + v));
                    let cell = &mut cells[band + (u + x % 8) / 8];
                    if letters & bit != 0 {
                        *cell |= 1;
                    }
                    if tone < 225 && *value == 0 {
                        *cell |= 2;
                    }
                }
            }
        }
        if paper < 100
            || (white as f64) < 0.49 * paper as f64
            || (almost as f64) < 0.93 * paper as f64
        {
            return false;
        }
        // One page-aligned cell must carry lettering and no unselected
        // dark ink before its pale JPEG residue can be removed.
        for (i, (&tone, value)) in gray.iter().zip(out).enumerate() {
            if tone == 255 || *value != 0 {
                continue;
            }
            let (u, v) = (i % w, i / w);
            if cells[(v + y % 8) / 8 * cols + (u + x % 8) / 8] == 1 && self.permitted(u + x, v + y)
            {
                *value = 1;
            }
        }
        true
    }
}

pub fn detached_reading(
    stride: usize,
    bitmap: &[u8],
    text: &[u8],
    owner: &[u8],
    layout: &[u32],
    options: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let frame = Rect::read(layout)?;
    let word = Rect::read(layout.get(4..)?)?;
    let source = super::crop(bitmap, stride, frame)?;
    let height = bitmap.len() / 4 / stride;
    if frame.intersection(word) != Some(word)
        || word.pixels()? > 160_000
        || out.len() != frame.pixels()?
        || out.len() > 260_000
    {
        return None;
    }
    let text = Region::read(stride, height, text, layout.get(8..)?)?;
    let owner = match layout.len() {
        12 if owner.len() == 1 => None,
        16 => Some(Region::read(stride, height, owner, &layout[12..])?),
        _ => return None,
    };
    let &[em, comma, ref reserved @ ..] = options else {
        return None;
    };
    let (reserve, rest) = reserved.as_chunks::<4>();
    if !(12.0..=72.0).contains(&em)
        || !matches!(comma, 0.0 | 1.0)
        || !rest.is_empty()
        || reserve.len() > 128
        || reserved.iter().any(|v| !v.is_finite())
    {
        return None;
    }
    let reading = Reading {
        frame,
        word,
        text,
        owner,
        reserve,
        em,
        comma: owner.is_none() && comma == 1.0,
    };
    let mut gray = plane(out.len())?;
    if neutral(frame.w, source, &[u32::try_from(stride).ok()?], &mut gray)? == 0 {
        return Some(0);
    }
    if owner.is_none() {
        for v in &mut gray {
            *v = 255 - *v;
        }
    }
    let Some(ink) = reading.letters(&gray, out) else {
        return Some(0);
    };
    Some(usize::from(reading.measure(&gray, &ink, out)))
}
