//! Registration after dialogue inpainting. The detector and the layout
//! supply separate masks in page coordinates. Keep those decisions in the
//! caller and return a local candidate without modifying the edited page.
use crate::{
    Rect,
    components::{Component, Neighbors, Run, scan},
    paper_retry::neutral,
    project_mask,
    rgba::Image,
    white_paper::Region,
};

struct Reading<'a> {
    frame: Rect,
    gray: &'a [u8],
    result: Image<'a>,
    page_mask: &'a [u8],
    owner: Region<'a>,
    print: Region<'a>,
    em: f64,
}

#[derive(Default)]
struct Strokes {
    kept: usize,
    cell: Option<Rect>,
    ink: Vec<Run>,
    erased: Vec<Rect>,
}

impl Reading<'_> {
    fn inspect(&self, c: Component, runs: &[Run], strokes: &mut Strokes) {
        if c.width().max(c.height()) as f64 >= 1.06 * self.em {
            return;
        }
        let (mut printed, mut kept, mut gone) = (0usize, 0usize, 0usize);
        for run in runs {
            let row = run.range().start / self.frame.w;
            let y = self.frame.y + row;
            let page = y * self.result.width;
            for i in run.range() {
                let x = self.frame.x + (i - row * self.frame.w);
                if self.page_mask[page + x] == 0 || !self.owner.contains(x, y) {
                    return;
                }
                // Detector support sums raw bytes, including nonbinary masks.
                if self.print.contains(x, y) {
                    let b = self.print.bounds;
                    printed += usize::from(self.print.data[(y - b.y) * b.w + x - b.x]);
                }
                let g = self.result.pixels[page + x][1];
                kept += usize::from(g < 205 && self.gray[i].abs_diff(g) < 110);
                gone += usize::from(g > 238);
            }
        }
        let size = c.area as f64;
        if (printed as f64) < 0.79 * size {
            return;
        }
        if kept as f64 >= 0.62 * size {
            strokes.kept += 1;
            let r = c.rect();
            strokes.cell = Some(strokes.cell.map_or(r, |prev| prev.union(r)));
            strokes.ink.extend_from_slice(runs);
        }
        if gone as f64 >= 0.84 * size && size >= 0.042 * self.em * self.em {
            strokes.erased.push(c.rect());
        }
    }
}

impl Strokes {
    fn glyph(&self, em: f64) -> Option<Rect> {
        let r = self.cell?;
        if !(2..=5).contains(&self.kept)
            || (r.w.min(r.h) as f64) < 0.4 * em
            || r.w.max(r.h) as f64 > 0.92 * em
        {
            return None;
        }
        // On the same vertical line there must be one erased character
        // above the survivor and another below it.
        let mut above = false;
        let mut below = false;
        for other in &self.erased {
            let dx = (2 * r.x + r.w).abs_diff(2 * other.x + other.w) as f64 * 0.5;
            let dy = (2 * r.y + r.h).abs_diff(2 * other.y + other.h) as f64 * 0.5;
            if dx < 0.45 * em && dy > 0.58 * em && dy < 1.42 * em {
                above |= 2 * other.y + other.h < 2 * r.y + r.h;
                below |= 2 * other.y + other.h > 2 * r.y + r.h;
            }
        }
        (above && below).then_some(r)
    }
}

/// Only surviving strokes need to cross the JS boundary. Reuse the
/// destination for the destructive component scan, which clears each run.
pub fn copied_strokes(
    width: usize,
    (result, page_mask): (&[u8], &[u8]),
    gray: &[u8],
    (owner, print): (&[u8], &[u8]),
    layout: &[u32],
    size: &[f64],
    (ink, cell): (&mut [u8], &mut [u32]),
) -> Option<usize> {
    let &[em] = size else { return None };
    let result = Image::new(width, result)?;
    let frame = Rect::read(layout)?;
    if layout.len() != 12
        || !(12.0..=42.0).contains(&em)
        || page_mask.len() != result.pixels.len()
        || !frame.inside(width, result.height)
        || frame.pixels()? != gray.len()
        || gray.len() > 260_000
        || ink.len() != gray.len()
        || cell.len() != 4
    {
        return None;
    }
    let reading = Reading {
        frame,
        gray,
        result,
        page_mask,
        owner: Region::read(width, result.height, owner, &layout[4..])?,
        print: Region::read(width, result.height, print, &layout[8..])?,
        em,
    };
    for (bit, &g) in ink.iter_mut().zip(gray) {
        *bit = u8::from(g < 196);
    }
    let mut strokes = Strokes::default();
    let scanned = scan(ink, frame.w, Neighbors::Eight, 6, |c, runs| {
        reading.inspect(c, runs, &mut strokes);
        (strokes.kept <= 5).then_some(())
    });
    if strokes.kept > 5 {
        return Some(0);
    }
    scanned?;
    let Some(local) = strokes.glyph(em) else {
        return Some(0);
    };
    cell.copy_from_slice(&[
        (frame.x + local.x) as u32,
        (frame.y + local.y) as u32,
        local.w as u32,
        local.h as u32,
    ]);
    for run in strokes.ink {
        ink[run.range()].fill(1);
    }
    Some(1)
}

fn projected(src: &[u8], layout: &[u32], frame: Rect, target: &mut [u8]) -> Option<()> {
    target.fill(0);
    project_mask(src, Rect::read(layout)?, frame, target).then_some(())
}

fn aligned(active: &[u8], hard: &[u8], core: &[u8], text: &[u8]) -> bool {
    let mut count = 0usize;
    let mut extra = 0usize;
    for i in 0..active.len() {
        if active[i] > hard[i] || core[i] > active[i] || text[i] > core[i] {
            return false;
        }
        count += usize::from(text[i]);
        extra += usize::from(core[i] - text[i]);
    }
    count >= 400 && extra as f64 <= 0.01 * count as f64
}

/// The normal plate needs four output planes. A fading screen also needs
/// an owner clipped to the permitted region and a bank of stable donors.
/// Until both masks align, reuse the gray planes for temporary projections.
pub fn screen_plate(
    width: usize,
    (original, result): (&[u8], &[u8]),
    [checked, hard, model, text]: [&[u8]; 4],
    composite: &[u8],
    free: &[u8],
    layout: &[u32],
    layers: &mut [u8],
) -> Option<usize> {
    let fading = match layout.len() {
        20 => false,
        24 => true,
        _ => return None,
    };
    let frame = Rect::read(layout)?;
    let n = frame.pixels()?;
    if n > 260_000
        || frame.x + frame.w > width
        || width > 65535
        || layers.len() != n * if fading { 6 } else { 4 }
        || free.len() != n
    {
        return None;
    }
    let (gray, tail) = layers.split_at_mut(n);
    let (current, tail) = tail.split_at_mut(n);
    let (core, tail) = tail.split_at_mut(n);
    let (active, tail) = tail.split_at_mut(n);
    projected(checked, &layout[4..], frame, active)?;
    if fading {
        let (owner, bank) = tail.split_at_mut(n);
        projected(hard, &layout[8..], frame, owner)?;
        projected(model, &layout[12..], frame, gray)?;
        projected(text, &layout[16..], frame, core)?;
        projected(composite, &layout[20..], frame, current)?;
        for i in 0..n {
            owner[i] &= u8::from(free[i] != 0);
            if active[i] > owner[i]
                || active[i] > current[i]
                || core[i] > active[i]
                || core[i] > gray[i]
            {
                return Some(0);
            }
            bank[i] = u8::from(free[i] != 0 && current[i] == 0);
        }
    } else {
        projected(hard, &layout[8..], frame, gray)?;
        projected(model, &layout[12..], frame, core)?;
        projected(text, &layout[16..], frame, current)?;
        if !aligned(active, gray, core, current) {
            return Some(0);
        }
    }
    let config = [width as u32];
    if neutral(frame.w, original, &config, gray)? == 0
        || neutral(frame.w, result, &config, current)? == 0
    {
        return Some(0);
    }
    if fading {
        for i in 0..n {
            tail[n + i] &= u8::from(gray[i] == current[i]);
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kept_strokes_require_two_erased_neighbors_and_exclusive_access() {
        let mut result = vec![255; 64 * 96 * 4];
        let mut mask = vec![1; 64 * 96];
        let mut gray = vec![255; 48 * 84];
        let owner = vec![1; 48 * 84];
        let mut printed = vec![0; 48 * 84];
        let layout = [8, 6, 48, 84].repeat(3);
        for (x, y, kept) in [
            (18, 32, true),
            (27, 32, true),
            (21, 12, false),
            (21, 52, false),
        ] {
            for row in y..y + 10 {
                let at = row * 48 + x;
                gray[at..at + 4].fill(10);
                if kept {
                    for col in x..x + 4 {
                        result[((row + 6) * 64 + col + 8) * 4 + 1] = 119;
                    }
                }
            }
            // The JS detector sums support bytes even on nonbinary masks.
            printed[y * 48 + x] = 255;
        }
        let mut ink = vec![99; gray.len()];
        let mut cell = [0; 4];
        let run = |page: &[u8], local: &[u8], ink: &mut [u8], cell: &mut [u32]| {
            copied_strokes(
                64,
                (&result, page),
                local,
                (&owner, &printed),
                &layout,
                &[20.0],
                (ink, cell),
            )
        };
        assert_eq!(run(&mask, &gray, &mut ink, &mut cell), Some(1));
        assert_eq!(cell, [26, 38, 13, 10]);
        for (i, &bit) in ink.iter().enumerate() {
            assert_eq!(bit, u8::from(gray[i] < 196 && (32..42).contains(&(i / 48))));
        }
        mask[38 * 64 + 26] = 0;
        assert_eq!(run(&mask, &gray, &mut ink, &mut cell), Some(0));
        mask[38 * 64 + 26] = 1;
        gray[52 * 48..].fill(255);
        assert_eq!(run(&mask, &gray, &mut ink, &mut cell), Some(0));
        assert_eq!(run(&mask[1..], &gray, &mut ink, &mut cell), None);
        assert_eq!(run(&mask, &gray, &mut ink, &mut cell[..3]), None);
    }

    #[test]
    fn faded_donors_respect_stride_and_source_agreement() {
        let mut source = [255; 32];
        let mut result = source;
        source[16..19].fill(112);
        result[16..19].fill(113);
        let layout = [1, 2, 3, 2].repeat(6);
        let active = [0, 255, 0, 0, 0, 0];
        let hard = [1; 6];
        let free = [0, 1, 1, 1, 1, 1];
        let mut output = [47; 36];
        let run = |before: &[u8], allowed: &[u8], out: &mut [u8]| {
            screen_plate(
                5,
                (before, &result),
                [&active, &hard, &active, &active],
                &active,
                allowed,
                &layout,
                out,
            )
        };
        assert_eq!(run(&source, &free, &mut output), Some(1));
        assert_eq!(&output[24..30], &free);
        assert_eq!(&output[30..], &[0, 0, 1, 1, 1, 1]);
        source[24..27].fill(10);
        assert_eq!(run(&source, &free, &mut output), Some(1));
        assert_eq!(&output[30..], &[0, 0, 1, 1, 0, 1]);
        assert_eq!(run(&source, &[0; 6], &mut output), Some(0));
        assert_eq!(run(&source, &free[1..], &mut output), None);
        assert_eq!(run(&source, &free, &mut output[1..]), None);
    }

    #[test]
    fn ordinary_text_accepts_exactly_one_percent_excess_ink() {
        let active = [1; 420];
        let mut text = [0; 420];
        text[..399].fill(1);
        assert!(!aligned(&active, &active, &text, &text));
        text[399] = 1;
        let mut core = text;
        core[400..404].fill(1);
        assert!(aligned(&active, &active, &core, &text));
        core[404] = 1;
        assert!(!aligned(&active, &active, &core, &text));
    }
}
