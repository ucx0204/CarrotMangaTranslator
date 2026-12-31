//! A short vertical reading anchored by one question or exclamation mark.
//! The OCR instance may also include a drawing above the column.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
    dialogue::{compact, detached, repeated, selected_white},
    white_paper::Region,
};

struct Reading<'a> {
    word: Rect,
    owner: Region<'a>,
    balloon: Region<'a>,
    text: Region<'a>,
    em: f64,
    count: usize,
    question: bool,
}

struct Part {
    shape: Component,
    // Unregistered pieces still supply evidence of an ornament or rule.
    runs: Vec<Run>,
}

fn is_point(p: Component, em: f64) -> bool {
    let (w, h) = (p.width() as f64, p.height() as f64);
    w.min(h) >= 2f64.max(0.08 * em)
        && w.max(h) <= 0.33 * em
        && w.max(h) <= 1.55 * w.min(h)
        && p.area as f64 >= 0.54 * w * h
}

fn is_stem(s: Component, d: Component, question: bool) -> bool {
    let (w, h) = (s.width() as f64, s.height() as f64);
    let (dx, dy) = (d.width() as f64, d.height() as f64);
    d.top >= s.bottom
        && (d.top - s.bottom) as f64 <= 1.4 * dy
        && h >= 2.1 * dy
        && h <= 7. * dy
        && (s.mid_x() - d.mid_x()).abs() <= 1.1 * dx
        && w >= 0.65 * dx
        && w <= 5. * dx
        && if question { w > 0.54 * h } else { w < 0.62 * h }
}

fn combine(a: Component, b: Component) -> Component {
    Component {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
        area: a.area + b.area,
    }
}

fn art(p: Component, column: Component, size: f64) -> bool {
    p.bottom as f64 <= column.top as f64 - 0.36 * size
        && p.area as f64 > 0.32 * size * size
        && p.width().min(p.height()) as f64 > 0.8 * size
        && p.width().max(p.height()) as f64 > 1.25 * size
        && (p.mid_x() - column.mid_x()).abs() > 0.24 * size
}

fn touches(p: Component, area: Rect) -> bool {
    p.left <= area.x + area.w && p.right >= area.x && p.top <= area.y + area.h && p.bottom >= area.y
}

impl Reading<'_> {
    fn line(&self, run: &Run) -> (usize, usize, usize) {
        let range = run.range();
        (
            self.word.x + range.start % self.word.w,
            self.word.y + range.start / self.word.w,
            range.len(),
        )
    }

    fn permitted(&self, x: usize, y: usize) -> bool {
        self.owner.contains(x, y) && self.balloon.contains(x, y)
    }

    fn registered(&self, p: Component, runs: &[Run]) -> bool {
        if !detached(p, self.word, self.word) || p.width().max(p.height()) as f64 > 1.2 * self.em {
            return false;
        }
        let mut count = 0usize;
        for run in runs {
            let (left, y, n) = self.line(run);
            for x in left..left + n {
                if !self.permitted(x, y) {
                    return false;
                }
                let value = super::printed(self.text, x, y);
                // A detached stroke lies at least four pixels inside the
                // crop, so this complete radius-two disk is local.
                if value == 0 && !self.text.supports(x, y, &[2, 1, 0]) {
                    return false;
                }
                count += value;
            }
        }
        count as f64 >= 0.68 * p.area as f64
    }

    fn parts(&self, bitmap: &[u8], stride: usize, seeds: &mut [u8]) -> Option<Vec<Part>> {
        for (y, row) in seeds.chunks_exact_mut(self.word.w).enumerate() {
            let start = 4 * (stride * (self.word.y + y) + self.word.x);
            for (bit, pixel) in row.iter_mut().zip(bitmap[start..].as_chunks::<4>().0) {
                *bit = u8::from(pixel[1] < 207);
            }
        }
        let mut parts = Vec::new();
        let mut marks = Vec::new();
        scan(seeds, self.word.w, Neighbors::Eight, 2, |p, runs| {
            if parts.len() == 54 {
                return None;
            }
            if compact(p) {
                marks.push(p);
            }
            let runs = if self.registered(p, runs) {
                runs.to_vec()
            } else {
                Vec::new()
            };
            parts.push(Part { shape: p, runs });
            Some(())
        })?;
        (!repeated(&marks)).then_some(parts)
    }

    // At most 54 components survive. A bit per component distinguishes
    // similarly shaped parts, even where their bounding boxes coincide.
    fn terminal(&self, parts: &[Part]) -> Option<(Component, u64)> {
        let mut found = None;
        let center = self.balloon.bounds.x as f64 + 0.5 * self.balloon.bounds.w as f64;
        for (i, d) in parts.iter().enumerate() {
            if d.runs.is_empty() || !is_point(d.shape, self.em) {
                continue;
            }
            for (j, s) in parts.iter().enumerate() {
                if s.runs.is_empty() || !is_stem(s.shape, d.shape, self.question) {
                    continue;
                }
                let area = combine(s.shape, d.shape);
                let h = area.height() as f64;
                if h < 0.6 * self.em
                    || h > 1.22 * self.em
                    || (area.mid_x() + self.word.x as f64 - center).abs() > 0.38 * self.em
                {
                    continue;
                }
                if found.is_some() {
                    return None;
                }
                found = Some((area, (1u64 << i) | (1u64 << j)));
            }
        }
        found
    }

    fn column(&self, parts: &[Part]) -> Option<(Rect, u64)> {
        let (stop, mut selected) = self.terminal(parts)?;
        let size = stop.height() as f64;
        let mut column = stop;
        for _ in 1..self.count {
            let (cell, used) = body(parts, stop, column.top)?;
            selected |= used;
            column = combine(column, cell);
        }
        let b = self.balloon.bounds;
        let dy = column.mid_y() + self.word.y as f64 - b.y as f64 - 0.5 * b.h as f64;
        let local = column.padded(
            self.word.w,
            self.word.h,
            4.max((0.19 * size).round() as usize),
        );
        if dy.abs() > 0.62 * self.em
            || !parts.iter().any(|p| art(p.shape, column, size))
            || parts
                .iter()
                .enumerate()
                .any(|(i, p)| selected & (1 << i) == 0 && touches(p.shape, local))
        {
            return None;
        }
        Some((
            Rect {
                x: local.x + self.word.x,
                y: local.y + self.word.y,
                ..local
            },
            selected,
        ))
    }
}

fn body(parts: &[Part], stop: Component, edge: usize) -> Option<(Component, u64)> {
    let em = stop.height() as f64;
    let mut selected = 0u64;
    let cell = parts
        .iter()
        .enumerate()
        .filter_map(|(i, p)| {
            let c = p.shape;
            if p.runs.is_empty()
                || c.bottom >= edge
                || (edge - c.top) as f64 > 1.7 * em
                || (edge - c.bottom) as f64 > 0.89 * em
                || (c.mid_x() - stop.mid_x()).abs() > 0.58 * em
            {
                return None;
            }
            selected |= 1 << i;
            Some(c)
        })
        .reduce(combine)?;
    let (w, h) = (cell.width() as f64, cell.height() as f64);
    let area = cell.area as f64;
    (w.min(h) >= 0.52 * em
        && w.max(h) <= 1.3 * em
        && area >= 0.14 * w * h
        && area <= 0.79 * w * h
        && (cell.mid_x() - stop.mid_x()).abs() <= 0.28 * em
        && (edge - cell.bottom) as f64 <= 0.45 * em)
        .then_some((cell, selected))
}

pub fn decorated_reading(
    stride: usize,
    bitmap: &[u8],
    masks: (&[u8], &[u8], &[u8]),
    layout: &[u32],
    options: &[f64],
    data: &mut [u8],
    rect: &mut [u32],
) -> Option<usize> {
    let word = Rect::read(layout)?;
    let frame = crate::pattern::Frame::page(bitmap, stride)?;
    let &[em, count, question] = options else {
        return None;
    };
    let n = word.pixels()?;
    if layout.len() != 16
        || !word.inside(stride, frame.h)
        || n > 38_000
        || rect.len() != 4
        || data.len() < n
        || data.len() > 260_000
        || !(11.0..=48.0).contains(&em)
        || !(2.0..=11.0).contains(&count)
        || count.fract() != 0.
        || !matches!(question, 0. | 1.)
    {
        return None;
    }
    let f = Reading {
        word,
        owner: Region::read(stride, frame.h, masks.0, &layout[4..])?,
        balloon: Region::read(stride, frame.h, masks.1, &layout[8..])?,
        text: Region::read(stride, frame.h, masks.2, &layout[12..])?,
        em,
        count: count as usize,
        question: question == 1.,
    };
    let Some(parts) = f.parts(bitmap, stride, &mut data[..n]) else {
        return Some(0);
    };
    let Some((local, selected)) = f.column(&parts) else {
        return Some(0);
    };
    let bounds = Component {
        left: local.x,
        top: local.y,
        right: local.x + local.w,
        bottom: local.y + local.h,
        area: 0,
    }
    .padded(stride, frame.h, 12);
    let page = super::crop(bitmap, stride, bounds)?;
    let output = data.get_mut(..bounds.pixels()?)?;
    let runs = parts
        .iter()
        .enumerate()
        .filter(|(i, _)| selected & (1 << i) != 0)
        .flat_map(|(_, p)| p.runs.iter())
        .map(|run| f.line(run));
    if !selected_white(page, stride, bounds, local, runs, output)? {
        return Some(0);
    }
    for (i, value) in output.iter_mut().enumerate() {
        if *value == 0 {
            continue;
        }
        let x = bounds.x + i % bounds.w;
        let y = bounds.y + i / bounds.w;
        *value = u8::from(word.contains(x, y, 0) && f.permitted(x, y));
    }
    rect.copy_from_slice(&[
        bounds.x as u32,
        bounds.y as u32,
        bounds.w as u32,
        bounds.h as u32,
    ]);
    Some(1)
}
