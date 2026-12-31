//! Read reversible publication strips. Subtitles are accepted only when
//! both exposed edges and eight independently sampled sections agree.
use crate::{
    components::{Component, Neighbors, Run, plane, scan},
    flow::Size,
    masks::distances,
    pattern::Frame,
    stroke::ink_pixels,
    windows::Rect,
};
use std::ops::Range;

struct Row {
    dark: bool,
    flat: bool,
    exterior: bool,
}
impl Row {
    fn read(row: &[u8]) -> Self {
        let (mut dark, mut flat, mut low) = (0usize, 0usize, 0usize);
        for &v in row {
            dark += usize::from(v < 34);
            flat += usize::from(v < 29);
            low += usize::from(v < 72);
        }
        let rank = |f: f64| ((row.len() - 1) as f64 * f).round() as usize;
        Self {
            dark: dark > rank(0.35),
            flat: flat > rank(0.91),
            exterior: low <= rank(0.78),
        }
    }
}

fn find(size: Size, tone: &[u8], word: Rect) -> Option<Range<usize>> {
    if word.h < 3 || !word.inside(size.w, size.h) {
        return None;
    }
    let rows: Vec<_> = tone
        .chunks_exact(size.w)
        .map(|row| Row::read(&row[word.x..word.x + word.w]))
        .collect();
    let mut first = rows[..=word.y + 1].iter().rposition(|r| r.flat)?;
    let mut last = (word.y + word.h - 2..rows.len()).find(|&y| rows[y].flat)?;
    while first > 0 && rows[first - 1].flat {
        first -= 1;
    }
    while last + 1 < rows.len() && rows[last + 1].flat {
        last += 1;
    }
    let band = first..last + 1;
    let h = band.len() as f64;
    if h < 0.78 * word.h as f64
        || h > 2.55 * word.h as f64
        || !rows[band.clone()].iter().all(|r| r.dark)
    {
        return None;
    }
    let top = &rows[first.saturating_sub(4)..first];
    let bottom = &rows[last + 1..rows.len().min(last + 5)];
    (top.iter().any(|r| r.exterior) && bottom.iter().any(|r| r.exterior)).then_some(band)
}

pub fn ribbon(width: usize, tone: &[u8], target: &[u32], out: &mut [u8]) -> Option<usize> {
    let size = Size::from_plane(tone.len(), width)?;
    let text = Rect::read(target)?;
    if !text.inside(width, size.h) || text.h < 7 || out.len() != tone.len() {
        return None;
    }
    let Some(band) = find(size, tone, text) else {
        return Some(0);
    };
    let extension = (2.1 * band.len() as f64).ceil() as usize;
    let end = text.x + text.w;
    out.fill(0);
    for y in band.start.saturating_sub(2)..size.h.min(band.end + 2) {
        for x in text.x.saturating_sub(extension)..width.min(end + extension) {
            let i = y * width + x;
            out[i] = u8::from((text.x..end).contains(&x) || tone[i] < 180);
        }
    }
    Some(1)
}

struct Field<'a> {
    word: Rect,
    size: Size,
    tone: &'a [u8],
    marked: &'a [u8],
}
impl Field<'_> {
    fn sample(&self, reach: &[f32]) -> Option<u8> {
        let mut levels = [0u8; 8];
        let (mut owned, mut bright) = (0usize, 0usize);
        let mut samples = Vec::new();
        for (k, level) in levels.iter_mut().enumerate() {
            samples.clear();
            let left = self.word.x + self.word.w * k / 8;
            let right = self.word.x + self.word.w * (k + 1) / 8;
            let mut light = 0;
            for y in 0..self.size.h {
                for x in left..right {
                    let i = y * self.size.w + x;
                    if self.tone[i] > 90 {
                        light += 1;
                        owned += usize::from(self.marked[i] != 0);
                    }
                    if f64::from(reach[i]) >= 2.45 {
                        samples.push(self.tone[i]);
                    }
                }
            }
            let area = ((right - left) * self.size.h) as f64;
            if (samples.len() as f64) < 12f64.max(0.056 * area)
                || light as f64 <= 0.026 * area
                || light as f64 >= 0.51 * area
            {
                return None;
            }
            samples.sort_unstable();
            let quantile = |q: f64| samples[((samples.len() - 1) as f64 * q).round() as usize];
            if quantile(0.9) > 22 {
                return None;
            }
            *level = quantile(0.5);
            bright += light;
        }
        levels.sort_unstable();
        (levels[7] - levels[0] <= 6 && owned as f64 >= 0.8 * bright as f64).then_some(levels[4])
    }

    fn parts(&self, ink: &mut [u8]) -> Option<Vec<Part>> {
        let mut parts = Vec::new();
        scan(ink, self.size.w, Neighbors::Eight, 1, |p, runs| {
            if parts.len() >= 32768 {
                return None;
            }
            let count = ink_pixels(runs).filter(|&i| self.marked[i] != 0).count();
            parts.push(Part {
                p,
                coverage: count as f64 / p.area as f64,
                runs: runs.to_vec(),
            });
            Some(())
        })?;
        Some(parts)
    }

    fn complete(&self, output: &mut [u8]) -> Option<Option<u8>> {
        let mut ink = plane(self.tone.len())?;
        for (bit, &v) in ink.iter_mut().zip(self.tone) {
            *bit = u8::from(v > 90);
        }
        let Some(level) = self.sample(&distances(&ink, self.size.w)?) else {
            return Some(None);
        };
        let parts = self.parts(&mut ink)?;
        let protected = emblems(&parts, self.word, self.size.w)?;
        let mut core = plane(ink.len())?;
        let mut dashes = Vec::new();
        let mut keep = plane(ink.len())?;
        let mut count = 0;
        for (i, part) in parts.iter().enumerate() {
            if protected[i] {
                part.paint(&mut keep);
                continue;
            }
            match part.kind(self.word, self.size.h) {
                Kind::Letter => {
                    count += part.p.area;
                    part.paint(&mut core);
                }
                Kind::Dash => dashes.push(part),
                Kind::Conflict => return Some(None),
                Kind::Outside => {}
            }
        }
        if count < 38 {
            return Some(None);
        }
        pair_dashes(&mut core, &dashes, self.word)?;
        let dist = distances(&core, self.size.w)?;
        let excluded = distances(&keep, self.size.w)?;
        for (i, bit) in output.iter_mut().enumerate() {
            *bit = u8::from(
                excluded[i] > 4.5
                    && (f64::from(dist[i]) <= 3.9 || self.marked[i] != 0 && dist[i] <= 8.),
            );
        }
        Some(Some(level))
    }
}
enum Kind {
    Letter,
    Dash,
    Conflict,
    Outside,
}
struct Part {
    p: Component,
    coverage: f64,
    runs: Vec<Run>,
}

impl Part {
    fn paint(&self, mask: &mut [u8]) {
        for run in &self.runs {
            mask[run.range()].fill(1);
        }
    }
    fn kind(&self, r: Rect, h: usize) -> Kind {
        let p = self.p;
        let near = p.left + 3 >= r.x && p.right <= r.x + r.w + 3;
        if self.coverage > 0.42 || self.coverage > 0.05 && p.area < 18 && near {
            let limit = (2.8 * r.h as f64).max(0.125 * r.w as f64);
            if p.width() as f64 > limit || p.top == 0 || p.bottom >= h {
                return Kind::Conflict;
            }
            return Kind::Letter;
        }
        if self.dash(r, h) {
            return Kind::Dash;
        }
        if self.coverage > 0.05 || p.left >= r.x && p.right <= r.x + r.w && p.area > 5 {
            Kind::Conflict
        } else {
            Kind::Outside
        }
    }
    fn mid(&self) -> f64 {
        (self.p.top + self.p.bottom) as f64 * 0.5
    }
    fn dash(&self, r: Rect, height: usize) -> bool {
        let p = self.p;
        let h = r.h as f64;
        let w = p.width() as f64;
        p.height() as f64 <= 3f64.max(0.2 * h)
            && w >= 0.26 * h
            && w <= 1.2 * h
            && (self.mid() - height as f64 / 2.).abs() < 0.22 * h
            && p.left as f64 > r.x as f64 - 1.2 * h
            && (p.left as f64) < (r.x + r.w) as f64 + 1.2 * h
            && (p.right <= r.x + 2 || p.left + 2 >= r.x + r.w)
    }
    fn solid(&self, stride: usize) -> Option<bool> {
        let p = self.p;
        let w = p.width() + 2;
        let mut mask = plane(w * (p.height() + 2))?;
        mask.fill(1);
        for i in ink_pixels(&self.runs) {
            mask[(i / stride - p.top + 1) * w + i % stride - p.left + 1] = 0;
        }
        let limit = 4f64.max(0.23 * p.width() as f64);
        Some(distances(&mask, w)?.iter().any(|&v| f64::from(v) >= limit))
    }
}

fn emblems(parts: &[Part], rect: Rect, width: usize) -> Option<Vec<bool>> {
    let mut glyphs: Vec<_> = parts
        .iter()
        .enumerate()
        .filter_map(|(i, part)| {
            let p = part.p;
            (p.height() as f64 >= 0.48 * rect.h as f64
                && p.area >= 12
                && p.left + 3 >= rect.x
                && p.right <= rect.x + rect.w + 3)
                .then_some(i)
        })
        .collect();
    let mut protected = vec![false; parts.len()];
    if glyphs.len() < 5 {
        return Some(protected);
    }
    // The host orders components by area before its stable x sort.
    glyphs.sort_by_key(|&i| (parts[i].p.left, std::cmp::Reverse(parts[i].p.area)));
    for g in glyphs.windows(3) {
        let (a, p, b) = (parts[g[0]].p, parts[g[1]].p, parts[g[2]].p);
        let gap = 0.43 * rect.h as f64;
        if p.left.saturating_sub(a.right) as f64 > gap
            && b.left.saturating_sub(p.right) as f64 > gap
            && p.top + 2 <= a.top.min(b.top)
            && p.bottom >= a.bottom.max(b.bottom)
            && p.area as f64 > 0.53 * p.width() as f64 * p.height() as f64
            && parts[g[1]].solid(width)?
        {
            protected[g[1]] = true;
        }
    }
    Some(protected)
}

fn pair_dashes(core: &mut [u8], dashes: &[&Part], r: Rect) -> Option<()> {
    if dashes.len() > 1024 {
        return None;
    }
    for a in dashes.iter().filter(|p| p.p.left < r.x) {
        for b in dashes.iter().filter(|p| p.p.left + 2 >= r.x + r.w) {
            let (x, y) = (a.p.width() as f64, b.p.width() as f64);
            if (a.mid() - b.mid()).abs() <= 2.1 && x > 0.55 * y && x < 1.82 * y {
                a.paint(core);
                b.paint(core);
            }
        }
    }
    Some(())
}

fn neutral(page: Frame<'_>, word: Rect, rows: Range<usize>) -> bool {
    let limit = 0.018 * rows.len() as f64 * word.w as f64;
    let mut colored = 0;
    for y in rows {
        for x in word.x..word.x + word.w {
            let &[b, g, r, _] = page.pixel(x, y);
            colored += usize::from(b.max(g).max(r) - b.min(g).min(r) > 6);
        }
    }
    colored as f64 <= limit
}

pub fn stock(
    width: usize,
    bitmap: &[u8],
    gray: &[u8],
    marked: &[u8],
    plan: &[u32],
    out: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    let size = Size::from_plane(gray.len(), width)?;
    let (&stride, target) = plan.split_first()?;
    let word = Rect::read(target)?;
    let page = Frame::view(bitmap, stride as usize, width, gray.len())?;
    if word.h < 7
        || word.h > 75
        || word.w < 74
        || !word.inside(width, page.h)
        || gray.len() != marked.len()
        || out.len() != gray.len()
        || stats.len() != 3
    {
        return None;
    }
    for inverse in [false, true] {
        let inverted;
        let tone = if inverse {
            inverted = gray.iter().map(|&v| 255 - v).collect::<Vec<_>>();
            inverted.as_slice()
        } else {
            gray
        };
        let Some(rows) = find(size, tone, word) else {
            continue;
        };
        let range = rows.start * width..rows.end * width;
        let field = Field {
            size: Size {
                w: width,
                h: rows.len(),
            },
            word,
            tone: &tone[range.clone()],
            marked: &marked[range.clone()],
        };
        let Some(level) = field.complete(&mut out[..range.len()])? else {
            continue;
        };
        if !neutral(page, word, rows.clone()) {
            return Some(0);
        }
        let value = if inverse { 255 - level } else { level };
        stats.copy_from_slice(&[rows.start as u32, rows.len() as u32, u32::from(value)]);
        return Some(1);
    }
    Some(0)
}
