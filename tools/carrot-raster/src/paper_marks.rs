//! Detached punctuation on pale dialogue paper. All evidence must be
//! collected before changing a single output pixel.
use crate::{
    Component, Neighbors, Rect,
    components::{MAX_PIXELS, Run, scan},
    stroke::ink_pixels,
};

type Pixel = [u8; 4];
type Bgr = [u8; 3];
struct Page<'a> {
    bitmap: &'a [Pixel],
    width: usize,
    height: usize,
}
impl<'a> Page<'a> {
    fn read(data: &'a [u8], w: usize) -> Option<Self> {
        let (bitmap, tail) = data.as_chunks::<4>();
        if !tail.is_empty()
            || w == 0
            || bitmap.is_empty()
            || !bitmap.len().is_multiple_of(w)
            || bitmap.len() > u32::MAX as usize
        {
            return None;
        }
        Some(Self {
            bitmap,
            width: w,
            height: bitmap.len() / w,
        })
    }
    fn surrounded(&self, r: Rect) -> bool {
        r.x > 0 && r.y > 0 && r.x + r.w < self.width && r.y + r.h < self.height
    }
    fn paper(&self, r: Rect) -> Option<Bgr> {
        if !self.surrounded(r) {
            return None;
        }
        let mut bins = [[0u32; 256]; 3];
        let mut n = 0usize;
        for y in r.y - 1..=r.y + r.h {
            for x in r.x - 1..=r.x + r.w {
                if r.contains(x, y, 0) {
                    continue;
                }
                let p = self.bitmap[y * self.width + x];
                for k in 0..3 {
                    bins[k][p[k] as usize] += 1;
                }
                n += 1;
            }
        }
        let mut result = [0; 3];
        for (k, values) in bins.iter().enumerate() {
            let at = |index: usize| {
                let mut total = 0usize;
                values.iter().position(|&count| {
                    total += count as usize;
                    total > index
                })
            };
            let lo = at((n as f64 * 0.15).floor() as usize)?;
            let hi = at((n as f64 * 0.85).ceil() as usize)?;
            if lo < 185 || hi - lo > 26 {
                return None;
            }
            result[k] = at(n / 2)? as u8;
        }
        Some(result)
    }

    fn detached(&self, word: Rect) -> Option<Vec<(Component, Vec<Run>)>> {
        let mut work = Vec::with_capacity(word.pixels()?);
        for y in word.rows() {
            let start = y * self.width + word.x;
            for &[b, g, r, _] in &self.bitmap[start..start + word.w] {
                work.push(u8::from(b.max(g).max(r) < 138));
            }
        }
        let mut parts = Vec::new();
        scan(&mut work, word.w, Neighbors::Eight, 3, |p, runs| {
            if p.width() <= 28 && p.height() <= 56 {
                parts.push((p, runs.to_vec()));
            }
            Some(())
        })?;
        parts.sort_by_key(|(p, _)| std::cmp::Reverse(p.area));
        Some(parts)
    }
}

fn is_dot(p: Component, h: usize) -> bool {
    let span = p.width().max(p.height());
    p.top as f64 >= h as f64 * 0.65
        && span <= 7
        && span as f64 <= 1.75 * p.width().min(p.height()) as f64
}
fn paired(dot: Component, stroke: Component) -> bool {
    let center = (stroke.left + stroke.right).abs_diff(dot.left + dot.right) as f64 / 2.;
    stroke.height() as f64 >= 2.5 * dot.height() as f64
        && stroke.height() <= 8 * dot.height()
        && stroke.width() <= 4 * dot.width()
        && stroke.bottom <= dot.top
        && ((dot.top - stroke.bottom) as f64) < 2.8 * dot.height() as f64
        && center < 1.9 * dot.width() as f64
}

fn patch(bounds: Rect, owner: Rect, data: &[u8], paper: Bgr, out: &mut [u8]) -> Option<()> {
    let n = bounds.pixels()?;
    let (bits, pixels) = out.get_mut(..4 * n)?.split_at_mut(n);
    bits.fill(0);
    pixels.fill(0);
    if let Some(section) = bounds.intersection(owner) {
        for y in section.rows() {
            let row = &data[owner.row(y, section)];
            for (&on, i) in row.iter().zip(bounds.row(y, section)) {
                if on == 0 {
                    continue;
                }
                bits[i] = 1;
                pixels[3 * i..3 * i + 3].copy_from_slice(&paper);
            }
        }
    }
    Some(())
}

pub fn stop(
    w: usize,
    bitmap: &[u8],
    owner: &[u8],
    config: &[u32],
    info: &mut [u32],
    out: &mut [u8],
) -> Option<usize> {
    let page = Page::read(bitmap, w)?;
    let word = Rect::read(config)?;
    let region = Rect::read(config.get(4..)?)?;
    if word.pixels()? > 45_000
        || !word.inside(w, page.height)
        || config.len() != 8
        || owner.len() != region.pixels()?
    {
        return None;
    }
    let parts = page.detached(word)?;
    for &(dot, _) in &parts {
        if !is_dot(dot, word.h) {
            continue;
        }
        let Some((_, runs)) = parts.iter().find(|(p, _)| paired(dot, *p)) else {
            continue;
        };
        if word.x + dot.left < 3 || word.y + dot.top < 3 {
            continue;
        }
        let bounds = Rect {
            x: word.x + dot.left - 2,
            y: word.y + dot.top - 2,
            w: dot.width() + 4,
            h: dot.height() + 4,
        };
        let Some(paper) = page.paper(bounds) else {
            continue;
        };
        let mut length = 4;
        for i in ink_pixels(runs) {
            *info.get_mut(length)? = word.index(i, w) as u32;
            length += 1;
        }
        info[4..length].sort_unstable();
        info[..4].copy_from_slice(&[
            bounds.x as u32,
            bounds.y as u32,
            bounds.w as u32,
            bounds.h as u32,
        ]);
        patch(bounds, region, owner, paper, out)?;
        return Some(length);
    }
    Some(0)
}

fn surviving(
    page: &Page<'_>,
    original: &[u8],
    mask: &[u8],
    frame: Rect,
    data: &[u8],
) -> Option<Rect> {
    let old = original.as_chunks::<4>().0;
    let (mut left, mut top, mut right, mut end) = (frame.w, frame.h, 0, 0);
    let (mut count, mut erased) = (0, 0);
    for (i, &bit) in data.iter().enumerate() {
        if bit == 0 {
            continue;
        }
        let k = frame.index(i, page.width);
        let a = old[k][1];
        let b = page.bitmap[k][1];
        if a < 155 && b > 225 && mask[k] != 0 {
            erased += 1;
        }
        if a >= 202 || b >= 202 {
            continue;
        }
        count += 1;
        let (x, y) = (i % frame.w, i / frame.w);
        left = left.min(x);
        top = top.min(y);
        right = right.max(x);
        end = end.max(y);
    }
    if count < 3
        || erased < 12 * count
        || right - left >= 4
        || end - top >= 4
        || left < 2
        || top < 2
        || right + 2 >= frame.w
        || end + 2 >= frame.h
    {
        return None;
    }
    let tip = Rect {
        x: frame.x + left - 2,
        y: frame.y + top - 2,
        w: right - left + 5,
        h: end - top + 5,
    };
    for y in tip.rows() {
        let row = &data[frame.row(y, tip)];
        for (x, &v) in row.iter().enumerate() {
            let k = y * page.width + tip.x + x;
            if page.bitmap[k][1] < 229 && (v == 0 || old[k][1] >= 229) {
                return None;
            }
        }
    }
    Some(tip)
}

fn near_white([b, g, r]: Bgr) -> bool {
    let min = b.min(g).min(r);
    min >= 248 && b.max(g).max(r) - min <= 3
}
fn targets(
    page: &Page<'_>,
    rect: Rect,
    region: Rect,
    bits: &[u8],
    spread: u8,
    paper: Bgr,
) -> Option<Vec<usize>> {
    let mut spots = Vec::new();
    for y in rect.rows() {
        let row = &bits[region.row(y, rect)];
        for (x, &bit) in row.iter().enumerate() {
            if bit == 0 {
                continue;
            }
            let pos = y * page.width + rect.x + x;
            let [b, g, r, a] = page.bitmap[pos];
            let hi = b.max(g).max(r);
            if a != 255 || hi - b.min(g).min(r) > spread {
                return None;
            }
            if hi < paper[1] - 1 {
                spots.push(pos);
            }
        }
    }
    Some(spots)
}

pub fn restore(
    w: usize,
    bits: &[u8],
    original: &[u8],
    params: &[u32],
    result: &mut [u8],
    changed: &mut [u8],
) -> Option<usize> {
    let page = Page::read(result, w)?;
    let frame = Rect::read(params)?;
    if params.len() != 5
        || !page.surrounded(frame)
        || frame.pixels()? != bits.len()
        || bits.len() > MAX_PIXELS
        || changed.len() != page.bitmap.len()
        || (original.len() != 1 && original.len() != result.len())
    {
        return None;
    }
    let spread = u8::try_from(params[4]).ok()?;
    let mut rect = frame;
    let mut color = page.paper(rect).filter(|p| near_white(*p));
    if color.is_none() && original.len() == result.len() {
        let Some(tip) = surviving(&page, original, changed, frame, bits) else {
            return Some(0);
        };
        rect = tip;
        color = page.paper(rect).filter(|p| near_white(*p));
    }
    let Some(paper) = color else { return Some(0) };
    let Some(spots) = targets(&page, rect, frame, bits, spread, paper) else {
        return Some(0);
    };
    let pixels = result.as_chunks_mut::<4>().0;
    for pos in spots {
        changed[pos] = 1;
        pixels[pos][..3].copy_from_slice(&paper);
    }
    Some(1)
}
