//! Evidence from the unscaled source, the preview and the saved edit mask.
//! Cropped images use local coordinates. Mask samples stay in full page
//! coordinates, including on pages whose selection touches the last row.
use crate::{
    Component, Rect,
    brush_layers::points,
    components::{Neighbors, Run, plane, scan},
    rgba::{Image, Pixel, Rgb, spread},
};

pub(crate) struct Snapshot<'a> {
    pub(crate) rect: Rect,
    width: usize,
    mask: &'a [u8],
    pub(crate) before: &'a [Pixel],
    pub(crate) after: &'a [Pixel],
}

impl<'a> Snapshot<'a> {
    pub(crate) fn read(
        width: usize,
        src: &'a [u8],
        preview: &'a [u8],
        mask: &'a [u8],
        box_words: &[u32],
    ) -> Option<Self> {
        let rect = Rect::read(box_words)?;
        if width == 0
            || box_words.len() != 4
            || !mask.len().is_multiple_of(width)
            || !rect.inside(width, mask.len() / width)
            || src.len() != preview.len()
            || rect.pixels()? > 1_500_000
        {
            return None;
        }
        let image = Image::new(rect.w, src)?;
        if image.height != rect.h {
            return None;
        }
        Some(Self {
            rect,
            width,
            mask,
            before: image.pixels,
            after: preview.as_chunks::<4>().0,
        })
    }
    pub(crate) fn selected(&self, index: usize) -> bool {
        self.mask[self.rect.index(index, self.width)] != 0
    }
    fn changes(&self, part: &Mark) -> (f64, f64) {
        let mut changed = 0;
        let mut intact = 0;
        for i in points(&part.runs) {
            let delta = self.before[i][1].abs_diff(self.after[i][1]);
            if delta > 28 && self.selected(i) {
                changed += 1
            }
            if delta < 10 {
                intact += 1
            }
        }
        let n = part.bounds.area as f64;
        (changed as f64 / n, intact as f64 / n)
    }

    // Clipped ambient lines can be retained without invalidating an erasure.
    // A compact, completely intact neighbouring stroke vetoes re-use.
    fn dark(&self) -> Option<usize> {
        let frame = self.rect;
        let n = frame.pixels()? as f64;
        if n > 500_000. {
            return Some(0);
        }
        let parts = marks(self.before, frame.w, 115, 26f64.max(n * 0.002))?;
        let mut cleared = Vec::new();
        let mut remaining = Vec::new();
        let mut area = 0;
        let mut joined = false;
        for m in &parts {
            let (changed, intact) = self.changes(m);
            let b = m.bounds;
            if changed > 0.62 && intact < 0.2 {
                if (b.width() as f64) < 0.78 * frame.w as f64
                    && (b.height() as f64) < 0.78 * frame.h as f64
                {
                    area += b.area;
                    cleared.push(b);
                } else if b.area as f64 > 0.06 * n {
                    joined = true;
                }
            } else if intact > 0.4 && m.retained(frame.w, frame.h)? {
                remaining.push(m)
            }
        }
        if cleared.len() < 2 || (area as f64) < 0.01 * n {
            let dominant = parts.iter().find(|p| {
                let b = p.bounds;
                b.area as f64 > 0.24 * frame.w as f64 * frame.h as f64
                    && b.width() as f64 > 0.68 * frame.w as f64
                    && b.height() as f64 > 0.68 * frame.h as f64
            });
            if let Some(mark) = dominant
                && self.backing(&[mark])?
            {
                return Some(1);
            }
            // Connected lettering may still have independent printed screens.
            return Some(if joined && remaining.is_empty() { 2 } else { 0 });
        }
        remaining.retain(|m| cleared.iter().any(|b| m.near(*b)));
        Some(usize::from(
            remaining.is_empty() || self.backing(&remaining)?,
        ))
    }

    fn backing(&self, strokes: &[&Mark]) -> Option<bool> {
        let Rect { w, h, .. } = self.rect;
        let pieces = marks(self.after, w, 145, 48f64.max(0.00045 * w as f64 * h as f64))?;
        for (index, plate) in pieces.iter().enumerate() {
            let b = plate.bounds;
            if (b.area as f64) < 0.008 * w as f64 * h as f64 || !plausible(b) {
                continue;
            }
            let bitmap = b.rect().raster(&plate.runs, w)?;
            if !strokes.iter().all(|p| p.carried_by(b, &bitmap, w))
                || !solid(&bitmap, b.width(), b.height())
                || !self.repainted(b, &bitmap)?
            {
                continue;
            }
            for (i, part) in pieces.iter().enumerate() {
                let c = part.bounds;
                if i != index
                    && c.area as f64 > 0.12 * c.width() as f64 * c.height() as f64
                    && part.retained(w, h)?
                    && self.changes(part).1 > 0.4
                {
                    return Some(false);
                }
            }
            return Some(true);
        }
        Some(false)
    }

    fn plate_color(&self, b: Component, plate: &[u8], letters: &mut [u8]) -> Option<Rgb> {
        let mut n = 0usize;
        let mut sum = [0usize; 3];
        let mut light = 0usize;
        for (i, &v) in plate.iter().enumerate() {
            if v == 0 {
                continue;
            }
            let j = b.rect().index(i, self.rect.w);
            let (a, z) = (&self.before[j], &self.after[j]);
            if a[3] != 255 || z[3] != 255 {
                return None;
            }
            if !self.selected(j) {
                if spread(a, [z[0], z[1], z[2]]) > 2 {
                    return None;
                }
                for k in 0..3 {
                    sum[k] += z[k] as usize
                }
                n += 1;
            }
            if a[0].min(a[1]).min(a[2]) < 181 || !inset(plate, b.width(), i) {
                continue;
            }
            if a[1].saturating_sub(z[1]) < 65 {
                return None;
            }
            letters[i] = 1;
            light += 1;
        }
        let area = b.area as f64;
        if (n as f64) < 0.18 * area || (light as f64) < 0.08 * area || light as f64 > 0.52 * area {
            return None;
        }
        Some(sum.map(|v| (v as f64 / n as f64).round() as u8))
    }

    fn repainted(&self, b: Component, plate: &[u8]) -> Option<bool> {
        let mut letters = plane(plate.len())?;
        let Some(color) = self.plate_color(b, plate, &mut letters) else {
            return Some(false);
        };
        let (w, h) = (b.width(), b.height());
        if !reverse_letters(letters.clone(), w, h)? {
            return Some(false);
        }
        let mut stable = 0usize;
        let mut specks = plane(plate.len())?;
        for (i, &v) in plate.iter().enumerate() {
            if v == 0 {
                continue;
            }
            let delta = spread(&self.after[b.rect().index(i, self.rect.w)], color);
            if letters[i] != 0 && delta > 14 {
                return Some(false);
            }
            stable += usize::from(delta <= 8);
            if delta > 19 && inside(plate, w, i) {
                specks[i] = 1
            }
        }
        if (stable as f64) < 0.92 * b.area as f64 {
            return Some(false);
        }
        let mut clean = true;
        scan(&mut specks, w, Neighbors::Eight, 4, |_, _| {
            clean = false;
            Some(())
        })?;
        Some(clean)
    }
}

struct Mark {
    bounds: Component,
    runs: Vec<Run>,
}
fn marks(image: &[Pixel], w: usize, threshold: u8, min: f64) -> Option<Vec<Mark>> {
    let mut mask: Vec<_> = image.iter().map(|p| u8::from(p[1] < threshold)).collect();
    let mut parts = vec![];
    scan(
        &mut mask,
        w,
        Neighbors::Eight,
        min.ceil() as usize,
        |bounds, runs| {
            parts.push(Mark {
                bounds,
                runs: runs.to_vec(),
            });
            Some(())
        },
    )?;
    // Stable for equal areas. Both the dominant plate and the first
    // verified backing are chosen in this order by the page editor.
    parts.sort_by_key(|p| std::cmp::Reverse(p.bounds.area));
    Some(parts)
}

impl Mark {
    fn near(&self, b: Component) -> bool {
        let a = self.bounds;
        let gap = b.width().max(b.height());
        a.left < b.right + gap
            && b.left < a.right + gap
            && a.top < b.bottom + gap
            && b.top < a.bottom + gap
            && a.area as f64 >= 0.15 * b.area as f64
    }
    fn carried_by(&self, b: Component, pixels: &[u8], w: usize) -> bool {
        let r = self.bounds;
        if r.left < b.left || r.right > b.right || r.top < b.top || r.bottom > b.bottom {
            return false;
        }
        let covered = points(&self.runs)
            .filter(|&i| pixels[(i / w - b.top) * b.width() + (i % w - b.left)] != 0)
            .count();
        covered as f64 >= 0.985 * r.area as f64
    }

    /// A single short contact on the side of a bent arm can be a remaining
    /// letter. A rule crossing the frame or touching a corner cannot.
    fn retained(&self, w: usize, h: usize) -> Option<bool> {
        let b = self.bounds;
        let (left, top) = (b.left == 0, b.top == 0);
        let (right, bottom) = (b.right == w, b.bottom == h);
        let edges = [left, right, top, bottom]
            .into_iter()
            .filter(|&v| v)
            .count();
        if edges == 0 {
            return Some(true);
        }
        let area = (b.width() * b.height()) as f64;
        if edges != 1 || (b.area as f64) < area * 0.09 || b.area as f64 > area * 0.6 {
            return Some(false);
        }
        let vertical = left || right;
        let (span, depth) = if vertical {
            (b.height(), b.width())
        } else {
            (b.width(), b.height())
        };
        if span < 12 || (depth as f64) < 6f64.max(span as f64 * 0.24) {
            return Some(false);
        }
        let data = b.rect().raster(&self.runs, w)?;
        let at = |along: usize, into: usize| {
            let j = if left || top { into } else { depth - 1 - into };
            data[if vertical {
                along * b.width() + j
            } else {
                j * b.width() + along
            }] != 0
        };
        let first = (0..span).find(|&k| at(k, 0))?;
        let last = (first..span).rfind(|&k| at(k, 0))?;
        if (first as f64) < span as f64 * 0.18
            || last as f64 >= span as f64 * 0.82
            || (last - first + 1) as f64 > span as f64 * 0.14
        {
            return Some(false);
        }
        Some((0..(depth as f64 * 0.28).ceil() as usize).all(|i| !at(0, i) && !at(span - 1, i)))
    }
}

fn plausible(b: Component) -> bool {
    let (w, h) = (b.width(), b.height());
    let minor = w.min(h);
    minor >= 24
        && w.max(h) as f64 >= 1.8 * minor as f64
        && b.area as f64 >= 0.58 * w as f64 * h as f64
}

fn solid(data: &[u8], w: usize, h: usize) -> bool {
    let across = w.min(h);
    for j in 0..w.max(h) {
        let at = |k: usize| data[if w >= h { k * w + j } else { j * w + k }] != 0;
        let Some(first) = (0..across).find(|&k| at(k)) else {
            return false;
        };
        let mut end = first + 1;
        while end < across && at(end) {
            end += 1
        }
        if (first + end).abs_diff(across) as f64 > 0.14 * across as f64 || (end..across).any(at) {
            return false;
        }
    }
    true
}

fn inside(data: &[u8], w: usize, i: usize) -> bool {
    i >= w
        && i + w < data.len()
        && !i.is_multiple_of(w)
        && i % w < w - 1
        && data[i - 1] != 0
        && data[i + 1] != 0
        && data[i - w] != 0
        && data[i + w] != 0
}
fn inset(data: &[u8], w: usize, i: usize) -> bool {
    inside(data, w, i)
        && [i - 1, i + 1, i - w, i + w]
            .iter()
            .all(|&j| inside(data, w, j))
}

fn reverse_letters(mut cells: Vec<u8>, w: usize, h: usize) -> Option<bool> {
    let minor = w.min(h) as f64;
    let mut first = usize::MAX;
    let mut last = 0;
    let minimum = 16f64.max(0.025 * minor * minor).ceil() as usize;
    scan(&mut cells, w, Neighbors::Eight, minimum, |b, _| {
        if b.margin(w, h) > 0
            && b.width().min(b.height()) as f64 > 0.12 * minor
            && b.width().max(b.height()) as f64 > 0.28 * minor
        {
            let center = if w >= h {
                b.left + b.right
            } else {
                b.top + b.bottom
            };
            first = first.min(center);
            last = last.max(center);
        }
        Some(())
    })?;
    Some(last.saturating_sub(first) as f64 * 0.5 > 0.44 * w.max(h) as f64)
}

pub fn dark_strokes(
    w: usize,
    before: &[u8],
    after: &[u8],
    mask: &[u8],
    rect: &[u32],
) -> Option<usize> {
    Snapshot::read(w, before, after, mask, rect)?.dark()
}

/// Retry a visibly intact, detached mark only on predominantly white paper.
pub fn retained(w: usize, before: &[u8], after: &[u8]) -> Option<usize> {
    let a = Image::new(w, before)?;
    let z = Image::new(w, after)?;
    if a.height != z.height || a.pixels.len() > 240_000 {
        return None;
    }
    let n = a.pixels.len();
    let mut white = 0;
    let mut ink = plane(n)?;
    for (i, &[_, v, _, _]) in z.pixels.iter().enumerate() {
        white += usize::from(v > 247);
        ink[i] = u8::from(v < 128 && a.pixels[i][1] < 128);
    }
    if white as f64 <= 0.65 * n as f64 {
        return Some(0);
    }
    let mut found = false;
    scan(
        &mut ink,
        w,
        Neighbors::Eight,
        24f64.max(0.008 * n as f64).ceil() as usize,
        |bounds, runs| {
            if !found {
                found = Mark {
                    bounds,
                    runs: runs.to_vec(),
                }
                .retained(w, a.height)?
            }
            Some(())
        },
    )?;
    Some(usize::from(found))
}

// Direction samples can come from opposite-polarity edges. Keep both
// directions for the shape test but check only the dominant signed change.
const SPAN: usize = 2;

fn level(&[a, b, c, _]: &Pixel) -> i16 {
    (i16::from(a) + 2 * i16::from(b) + i16::from(c)) >> 2
}

struct Evidence {
    removed: Vec<u8>,
    retained: Vec<u8>,
    directions: Vec<u8>,
    width: usize,
}

fn count_letters(mask: &mut [u8], w: usize, directions: &[u8]) -> Option<usize> {
    let h = mask.len() / w;
    let mut found = 0;
    scan(mask, w, Neighbors::Eight, 36, |b, runs| {
        if b.left <= SPAN
            || b.top <= SPAN
            || b.right >= w
            || b.bottom >= h
            || b.width().min(b.height()) < 5
            || (b.area as f64) < 0.19 * b.width() as f64 * b.height() as f64
        {
            return Some(());
        }
        let mut across = 0;
        let mut down = 0;
        for i in points(runs) {
            across += usize::from(directions[i] & 1);
            down += usize::from(directions[i] >> 1);
        }
        if across.min(down) >= 36 {
            found += 1
        }
        Some(())
    })?;
    Some(found)
}
impl Evidence {
    fn cleared(&mut self) -> Option<bool> {
        Some(
            count_letters(&mut self.removed, self.width, &self.directions)? >= 12
                && count_letters(&mut self.retained, self.width, &self.directions)? == 0,
        )
    }
    fn white(&mut self, frame: &Snapshot<'_>) -> Option<bool> {
        let (mut white, mut cleared, mut tinted) = (0usize, 0usize, 0usize);
        for (i, &[a, b, c, _]) in frame.before.iter().enumerate() {
            let bright = a.min(b).min(c) >= 216;
            self.removed[i] = u8::from(bright);
            self.retained[i] = 0;
            if !bright {
                continue;
            }
            white += 1;
            let [r, g, b, _] = frame.after[i];
            let low = r.min(g).min(b);
            if !frame.selected(i) || low >= 184 {
                self.retained[i] = 1;
                continue;
            }
            cleared += 1;
            tinted += usize::from(r.max(g).max(b) - low >= 32)
        }
        let white = white as f64;
        Some(
            white >= 0.035 * frame.rect.w as f64 * frame.rect.h as f64
                && cleared as f64 >= 0.94 * white
                && tinted as f64 >= 0.6 * white
                && self.cleared()?,
        )
    }

    fn check(&mut self, frame: &Snapshot<'_>) -> Option<bool> {
        let Rect { x, y, w, h } = frame.rect;
        let (mut cleared, mut intact, mut outside) = (0usize, 0usize, 0usize);
        for row in SPAN..h {
            let start = (row + y) * frame.width + x;
            for col in SPAN..w {
                let i = row * w + col;
                let v = level(&frame.before[i]);
                let dx = v - level(&frame.before[i - SPAN]);
                let dy = v - level(&frame.before[i - SPAN * w]);
                let (contrast, step, offset) = if dx.abs() >= dy.abs() {
                    (dx, SPAN, SPAN)
                } else {
                    (dy, SPAN * w, SPAN * frame.width)
                };
                if contrast.abs() < 58 {
                    continue;
                }
                self.directions[i] = u8::from(dx.abs() >= 44) + 2 * u8::from(dy.abs() >= 44);
                let change = level(&frame.after[i]) - level(&frame.after[i - step]);
                if f64::from(change * contrast.signum()) > 0.42 * f64::from(contrast.abs()) {
                    self.retained[i] = 1;
                    intact += 1;
                } else if frame.mask[start + col] != 0 || frame.mask[start + col - offset] != 0 {
                    self.removed[i] = 1;
                    cleared += 1;
                } else {
                    outside += 1;
                }
            }
        }
        if (cleared as f64) < 0.02 * w as f64 * h as f64 || outside as f64 > 0.04 * cleared as f64 {
            return Some(false);
        }
        if intact as f64 <= 0.8 * cleared as f64 && self.cleared()? {
            return Some(true);
        }
        // Reuse both component planes for white type on a coloured plate.
        self.white(frame)
    }
}

pub fn printed(w: usize, before: &[u8], after: &[u8], mask: &[u8], rect: &[u32]) -> Option<usize> {
    let snapshot = Snapshot::read(w, before, after, mask, rect)?;
    let n = snapshot.before.len();
    if snapshot.rect.w.min(snapshot.rect.h) < 72 {
        return Some(0);
    }
    let mut evidence = Evidence {
        removed: plane(n)?,
        retained: plane(n)?,
        directions: plane(n)?,
        width: snapshot.rect.w,
    };
    Some(usize::from(evidence.check(&snapshot)?))
}

/// An editor receipt may not exist for a manually retouched SFX. Use the
/// first high-contrast channel in storage order; never mix polarities.
pub fn manual(w: usize, before: &[u8], after: &[u8]) -> Option<usize> {
    let a = Image::new(w, before)?;
    let z = Image::new(w, after)?;
    if a.height != z.height {
        return None;
    }
    let (mut edges, mut retained, mut uncovered) = (0usize, 0usize, 0usize);
    let mut edge = |i: usize, j: usize| {
        for k in 0..3 {
            let delta = i16::from(a.pixels[i][k]) - i16::from(a.pixels[j][k]);
            if delta.abs() < 56 {
                continue;
            }
            let change = i16::from(z.pixels[i][k]) - i16::from(z.pixels[j][k]);
            edges += 1;
            retained += usize::from(delta.signum() * change > 32);
            break;
        }
    };
    for i in 1..a.pixels.len() {
        uncovered += usize::from(a.pixels[i][1] < 128 && z.pixels[i][1] >= 160);
        if i >= w {
            edge(i, i - w)
        }
        if !i.is_multiple_of(w) {
            edge(i, i - 1)
        }
    }
    if edges >= 12 && retained as f64 <= 0.02 * edges as f64 {
        return Some(1);
    }
    Some(
        if uncovered as f64 >= 120f64.max(0.02 * w as f64 * a.height as f64) {
            2
        } else {
            0
        },
    )
}

pub fn background(w: usize, before: &[u8], after: &[u8], ink: &[u8]) -> Option<usize> {
    let a = Image::new(w, before)?;
    let z = Image::new(w, after)?;
    if a.height != z.height || ink.len() != a.pixels.len() {
        return None;
    }
    let mut letters = 0usize;
    let mut remaining = 0usize;
    for ((&bit, p), q) in ink.iter().zip(a.pixels).zip(z.pixels) {
        if bit == 0 || p[1] >= 128 {
            continue;
        }
        letters += 1;
        remaining += usize::from(q[1] < 160);
    }
    Some(usize::from(
        letters >= 120 && (remaining as f64) < 0.01 * letters as f64,
    ))
}
