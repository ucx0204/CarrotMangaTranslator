//! Recover the printed bands around a run of circular badges. Keep whole
//! components for the erasure decision. Only body strokes in accepted rows
//! contribute to the brush mask and per-column colour sums.
pub mod paint;
mod rings;

use crate::{
    Rect,
    components::{Component, Neighbors, Run, scan},
    rgba::Image,
};
use rings::{Band, Detector};
use std::ops::Range;

// Rows are read above the badges, left, badges, right, below.
const DISC_ROW: usize = 2;
const ROWS: usize = 5;
const HEADER: usize = 10;
const FIELDS: usize = 6;

struct Part {
    rect: Rect,
    center: [f64; 2],
    runs: Range<usize>,
}

impl Part {
    fn erased(&self) -> bool {
        !self.runs.is_empty()
    }

    fn row(&self, band: Rect) -> Option<usize> {
        if !self.erased() {
            return None;
        }
        let h = band.h as f64;
        let middle = band.y as f64 + h / 2.;
        let [x, y] = self.center;
        if y < middle - h * 1.38 {
            Some(0)
        } else if y > middle + h * 0.91 {
            Some(4)
        } else if x < band.x as f64 {
            Some(1)
        } else if x > (band.x + band.w) as f64 {
            Some(3)
        } else {
            None
        }
    }
}

#[derive(Default)]
struct Print {
    parts: Vec<Part>,
    runs: Vec<Run>,
}

impl Print {
    fn add(&mut self, src: Image, clean: Image, patch: Component, runs: &[Run]) -> Option<()> {
        let mut dark = 0;
        let mut cleared = 0;
        let mut sx = 0u64;
        let mut sy = 0u64;
        for run in runs {
            let span = run.range();
            let n = span.len() as u64;
            sx += (span.start % src.width) as u64 * n + n * (n - 1) / 2;
            sy += (span.start / src.width) as u64 * n;
            for (a, b) in src.pixels[span.clone()].iter().zip(&clean.pixels[span]) {
                let gain = b[1].saturating_sub(a[1]);
                dark += usize::from(gain > 50);
                cleared += usize::from(gain > 16);
            }
        }
        let area = patch.area as f64;
        let start = self.runs.len();
        if dark as f64 > area * 0.56 || (dark as f64 > area * 0.32 && cleared as f64 > area * 0.55)
        {
            // Do not let a pathological comb consume more than half the
            // equivalent full pixel queue in retained span storage.
            if start + runs.len() > src.pixels.len() / 4 {
                return None;
            }
            self.runs.try_reserve(runs.len()).ok()?;
            self.runs.extend_from_slice(runs);
        }
        self.parts.push(Part {
            rect: Rect {
                x: patch.left,
                y: patch.top,
                w: patch.width(),
                h: patch.height(),
            },
            center: [sx as f64 / area, sy as f64 / area],
            runs: start..self.runs.len(),
        });
        Some(())
    }

    fn read(src: Image, clean: Image, marks: &mut [u8]) -> Option<Self> {
        for (dst, &[r, g, b, _]) in marks.iter_mut().zip(src.pixels) {
            *dst = u8::from(u16::from(r) + 2 * u16::from(g) + u16::from(b) < 584);
        }
        let mut print = Self::default();
        let min = 60.max((marks.len() as f64 * 0.0009).ceil() as usize);
        scan(marks, src.width, Neighbors::Four, min, |patch, runs| {
            if patch.interior(src.width, src.height) {
                print.add(src, clean, patch, runs)?;
            }
            Some(())
        })?;
        print.parts.sort_by_key(|part| part.rect.x);
        Some(print)
    }

    fn detect(&self, detector: Detector, clean: Image) -> Option<(Band, bool)> {
        let removed = self
            .parts
            .iter()
            .filter(|part| part.erased())
            .map(|part| part.rect);
        if let Some(band) = detector.locate(removed) {
            return Some((band, true));
        }
        let retained = detector.locate(self.parts.iter().map(|part| part.rect))?;
        retained
            .emptied(detector.src, clean)
            .then_some((retained, false))
    }

    fn groups(&self, band: Band) -> Option<[Option<Group>; ROWS]> {
        let mut boxes = [None; ROWS];
        for part in &self.parts {
            if let Some(key) = part.row(band.rect) {
                boxes[key] = Some(combine(boxes[key], part.rect));
            }
        }
        boxes[DISC_ROW] = Some(band.rect);
        let h = band.rect.h as f64;
        let mut groups = [None; ROWS];
        for (key, rect) in boxes.into_iter().enumerate() {
            let Some(rect) = rect else {
                continue;
            };
            if (rect.h as f64) < h * 0.58 || (rect.w as f64) < h * 0.5 {
                continue;
            }
            if rect.h > band.rect.h * 4 {
                return None;
            }
            let capacity = if key == DISC_ROW {
                band.count as f64
            } else {
                (rect.w as f64 / rect.h as f64).max(1.)
            };
            groups[key] = Some(Group { rect, capacity });
        }
        if groups.iter().flatten().count() < 2 {
            return None;
        }
        // Keep the original capacity even if a flourish has crossed into
        // the lower row. The portable layout reserves one pixel of leading.
        if let Some(bottom) = groups[4] {
            for group in groups[..4].iter_mut().flatten() {
                let room = bottom.rect.y.checked_sub(group.rect.y + 1)?;
                group.rect.h = group.rect.h.min(room);
                if (group.rect.h as f64) < h * 0.54 {
                    return None;
                }
            }
        }
        Some(groups)
    }

    fn collect(
        &self,
        src: Image,
        band: Rect,
        groups: &[Option<Group>; ROWS],
        mask: &mut [u8],
        columns: &mut [[u32; 4]],
    ) {
        columns.fill([0; 4]);
        for part in &self.parts {
            let Some(key) = part.row(band) else {
                continue;
            };
            if groups[key].is_none() {
                continue;
            }
            for run in &self.runs[part.runs.clone()] {
                let span = run.range();
                mask[span.clone()].fill(1);
                let start = key * src.width + span.start % src.width;
                for (sum, &[r, g, b, _]) in columns[start..].iter_mut().zip(&src.pixels[span]) {
                    sum[0] += u32::from(r);
                    sum[1] += u32::from(g);
                    sum[2] += u32::from(b);
                    sum[3] += 1;
                }
            }
        }
    }
}

fn combine(extent: Option<Rect>, b: Rect) -> Rect {
    let Some(a) = extent else {
        return b;
    };
    let x = a.x.min(b.x);
    let y = a.y.min(b.y);
    Rect {
        x,
        y,
        w: (a.x + a.w).max(b.x + b.w) - x,
        h: (a.y + a.h).max(b.y + b.h) - y,
    }
}

#[derive(Clone, Copy)]
struct Group {
    rect: Rect,
    capacity: f64,
}

fn coordinates(rect: Rect) -> [f64; 4] {
    [rect.x, rect.y, rect.w, rect.h].map(|v| v as f64)
}

/// Return zero for a rejected caption. Scratch masks, colours and metadata
/// are consumed together only when the returned row count is positive.
pub fn rows(
    width: usize,
    src: &[u8],
    clean: &[u8],
    directions: &[f64],
    mask: &mut [u8],
    columns: &mut [u32],
    layout: &mut [f64],
) -> Option<usize> {
    let src = Image::new(width, src)?;
    let clean = Image::new(width, clean)?;
    if clean.height != src.height
        || mask.len() != src.pixels.len()
        || columns.len() != ROWS * width * 4
        || layout.len() != HEADER + ROWS * FIELDS
        || directions.len() != 80
        || directions.iter().any(|v| !v.is_finite() || v.abs() > 1.)
    {
        return None;
    }
    let print = Print::read(src, clean, mask)?;
    let detector = Detector {
        src,
        rays: directions.as_chunks::<2>().0,
    };
    let Some((band, rebuilt)) = print.detect(detector, clean) else {
        return Some(0);
    };
    let Some(groups) = print.groups(band) else {
        return Some(0);
    };
    print.collect(
        src,
        band.rect,
        &groups,
        mask,
        columns.as_chunks_mut::<4>().0,
    );
    layout[..4].copy_from_slice(&coordinates(band.rect));
    layout[4] = band.count as f64;
    layout[5..8].copy_from_slice(&band.ink.map(f64::from));
    layout[8] = f64::from(u8::from(band.linked));
    layout[9] = f64::from(u8::from(rebuilt));
    let mut n = 0;
    for (key, group) in groups.into_iter().enumerate() {
        let Some(group) = group else {
            continue;
        };
        let at = HEADER + FIELDS * n;
        layout[at..at + 4].copy_from_slice(&coordinates(group.rect));
        layout[at + 4] = group.capacity;
        layout[at + 5] = key as f64;
        n += 1;
    }
    Some(n)
}
