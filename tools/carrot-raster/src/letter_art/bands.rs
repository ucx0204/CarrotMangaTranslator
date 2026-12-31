//! Title and caption bands. Collect an ink field from the printed
//! interiors or a stable, contrast-ranked pair for a coloured plate.
use crate::{
    Rect,
    rgba::{Image, Pixel},
};
use std::ops::Range;

#[derive(Default, Clone, Copy)]
struct Span {
    left: usize,
    right: usize,
    top: usize,
    bottom: usize,
    count: usize,
}
impl Span {
    fn save(self, frame: Rect, lines: &mut Vec<Self>) {
        let width = self.right - self.left;
        let height = self.bottom - self.top;
        if height as f64 >= 5_f64.max(frame.h as f64 * 0.018)
            && width as f64 >= frame.w as f64 * 0.16
        {
            lines.push(self);
        }
    }
    fn row(&mut self, y: usize, left: usize, right: usize, count: usize) {
        if self.count == 0 {
            self.left = left;
            self.top = y;
        }
        self.left = self.left.min(left);
        self.right = self.right.max(right);
        self.bottom = y + 1;
        self.count += count;
    }
}

fn select(lines: &[Span], w: usize, ink: &mut [u8], rows: &mut [u32]) -> Option<usize> {
    if lines.len() < 2 || lines.len() > 9 {
        return Some(0);
    }
    if rows.len() < lines.len() * 5 {
        return None;
    }
    let mut total = 0;
    let mut at = 0;
    for (line, record) in lines.iter().zip(rows.as_chunks_mut::<5>().0) {
        let &Span {
            left,
            right,
            top,
            bottom,
            count,
        } = line;
        *record = [left, top, right - left, bottom - top, count].map(|n| n as u32);
        ink[at..top * w].fill(0);
        for row in ink[top * w..bottom * w].chunks_exact_mut(w) {
            row[..left].fill(0);
            row[right..].fill(0);
            // Low-ink rows between two strong rows contribute to the final
            // occupancy test but not the count attached to the title line.
            total += row[left..right]
                .iter()
                .map(|&v| usize::from(v))
                .sum::<usize>();
        }
        at = bottom * w;
    }
    ink[at..].fill(0);
    let fraction = ink.len() as f64;
    if total as f64 > fraction * 0.34 || (total as f64) < fraction * 0.023 {
        return Some(0);
    }
    Some(lines.len())
}

/// BGRA and RGBA are interchangeable for the chroma criterion. The
/// returned mask includes the small source readings, while the caller
/// still assigns spoken lines and selects the headline from the spans.
pub fn title_projection(
    w: usize,
    src: &[u8],
    words: &[u32],
    ink: &mut [u8],
    rows: &mut [u32],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let frame = Rect::read(words)?;
    if words.len() != 4
        || !frame.inside(w, image.height)
        || frame.pixels()? != ink.len()
        || ink.len() > 1_800_000
    {
        return None;
    }
    let gap = ((frame.h as f64 * 0.006).round() as usize).max(2);
    let minimum = 3_f64.max(frame.w as f64 * 0.005);
    let mut lines = Vec::with_capacity(10);
    let mut line = Span::default();
    for (y, row) in ink.chunks_exact_mut(frame.w).enumerate() {
        let base = (y + frame.y) * w + frame.x;
        let (mut left, mut right, mut count) = (frame.w, 0, 0);
        for (x, (dst, &[r, g, b, a])) in row
            .iter_mut()
            .zip(&image.pixels[base..base + frame.w])
            .enumerate()
        {
            let high = r.max(g).max(b);
            *dst = u8::from(a == 255 && high > 100 && high - r.min(g).min(b) >= 27);
            if *dst != 0 {
                left = left.min(x);
                right = x + 1;
                count += 1;
            }
        }
        if (count as f64) < minimum {
            continue;
        }
        if y > line.bottom + gap {
            line.save(frame, &mut lines);
            if lines.len() > 9 {
                return Some(0);
            }
            line = Span::default();
        }
        line.row(y, left, right, count);
    }
    line.save(frame, &mut lines);
    select(&lines, frame.w, ink, rows)
}

pub(crate) fn light(p: &Pixel) -> usize {
    p[0] as usize + 2 * p[1] as usize + p[2] as usize
}

/// The reference sorts by integer luminance, with source scan order
/// breaking ties. Prefix offsets give each pixel its exact rank in two
/// linear passes, without a sorted copy of the entire strip.
struct Tint {
    ranks: Range<usize>,
    channels: [u64; 3],
}

impl Tint {
    fn new(n: usize, start: f64, end: f64) -> Self {
        Self {
            ranks: (n as f64 * start).floor() as usize..(n as f64 * end).ceil() as usize,
            channels: [0; 3],
        }
    }
    fn add(&mut self, rank: usize, p: &Pixel) {
        if self.ranks.contains(&rank) {
            for (sum, &c) in self.channels.iter_mut().zip(p) {
                *sum += u64::from(c);
            }
        }
    }
    fn rgb(&self) -> [f64; 3] {
        self.channels
            .map(|v| (v as f64 / self.ranks.len() as f64).round())
    }
}

fn plate_colors(src: Image<'_>, band: Rect, out: &mut [f64]) -> Option<usize> {
    let dx = (band.w as f64 * 0.04).ceil() as usize;
    let dy = (band.h as f64 * 0.16).ceil() as usize;
    if dx * 2 >= band.w || dy * 2 >= band.h || out.len() != 6 {
        return None;
    }
    let pixels = || {
        (band.y + dy..band.y + band.h - dy).flat_map(|y| {
            let start = y * src.width + band.x;
            &src.pixels[start + dx..start + band.w - dx]
        })
    };
    let mut offsets = [0_usize; 1021];
    for p in pixels() {
        offsets[light(p)] += 1;
    }
    let mut n = 0;
    for value in &mut offsets {
        let count = *value;
        *value = n;
        n += count;
    }
    let at = |q: f64| {
        let rank = (n as f64 * q).floor() as usize;
        offsets.partition_point(|&start| start <= rank) - 1
    };
    let mid = at(0.5);
    let dark = mid - at(0.04);
    let bright = at(0.96) - mid;
    let mut paper = Tint::new(n, 0.4, 0.65);
    let mut ink = if dark > bright {
        Tint::new(n, 0.012, 0.07)
    } else {
        Tint::new(n, 0.93, 0.988)
    };
    for p in pixels() {
        let rank = &mut offsets[light(p)];
        paper.add(*rank, p);
        ink.add(*rank, p);
        *rank += 1;
    }
    out[..3].copy_from_slice(&paper.rgb());
    if dark.max(bright) < 144 {
        out[3..].fill(if mid > 510 { 16. } else { 255. });
    } else {
        out[3..].copy_from_slice(&ink.rgb());
    }
    Some(1)
}

/// Resolve a frame-relative band and its palette. For unplated text
/// return the number of the pen bins plus one if the backing is pale.
pub fn title_colors(
    w: usize,
    src: &[u8],
    ink: &[u8],
    words: &[u32],
    out: &mut [f64],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let frame = Rect::read(words)?;
    let band = Rect::read(words.get(4..)?)?;
    let &[plate] = words.get(8..)? else {
        return None;
    };
    if !frame.inside(w, image.height)
        || !band.inside(frame.w, frame.h)
        || frame.pixels()? != ink.len()
        || plate > 1
    {
        return None;
    }
    let page_band = Rect {
        x: frame.x + band.x,
        y: frame.y + band.y,
        ..band
    };
    if plate == 1 {
        return plate_colors(image, page_band, out);
    }
    let count = band.w.min(36);
    if out.len() != 4 * count {
        return None;
    }
    out.fill(0.);
    let bins = out.as_chunks_mut::<4>().0;
    let (mut total, mut white) = (0, 0);
    for y in 0..band.h {
        let mark = (band.y + y) * frame.w + band.x;
        let source = (page_band.y + y) * w + page_band.x;
        for x in 0..band.w {
            let p = image.pixels[source + x];
            if ink[mark + x] == 0 {
                if (x | y) & 1 == 0 {
                    total += 1;
                    white += usize::from(p[1] > 224);
                }
                continue;
            }
            let [r, g, b, _] = p;
            let chroma = r.max(g).max(b) - r.min(g).min(b);
            let weight = f64::from(chroma).powi(4);
            let bin = &mut bins[x * count / band.w];
            bin[0] += weight;
            for (dst, v) in bin[1..].iter_mut().zip(p) {
                *dst += f64::from(v) * weight;
            }
        }
    }
    Some(count + usize::from(white as f64 > 0.7 * total as f64))
}

/// Composite only the plate and its trim under the translated ink. The
/// original inscription contributes colour, never glyph pixels.
pub fn title_plate(w: usize, words: &[u32], layer: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, layer)?;
    let plate = Rect::read(words)?;
    let &[paper, trim] = words.get(4..)?.as_chunks::<3>().0 else {
        return None;
    };
    if words.len() != 10 || !plate.inside(w, image.height) || words[4..].iter().any(|&c| c > 255) {
        return None;
    }
    let border = ((plate.h as f64 * 0.026).round() as usize).max(1);
    let offset = ((plate.h as f64 * 0.083).round() as usize).max(2);
    let pixels = layer.as_chunks_mut::<4>().0;
    for j in 0..plate.h {
        let dy = j.min(plate.h - 1 - j);
        let row = (plate.y + j) * w + plate.x;
        for i in 0..plate.w {
            let dx = i.min(plate.w - 1 - i);
            if dx < offset && dy < offset {
                continue;
            }
            let edge = dx < border || dy < border;
            if !edge && dy < offset {
                continue;
            }
            let color = if edge || dy < offset + border {
                trim
            } else {
                paper
            };
            let p = &mut pixels[row + i];
            let alpha = f64::from(p[3]) / 255.;
            for (c, v) in p.iter_mut().zip(color) {
                *c = (f64::from(*c) * alpha + f64::from(v) * (1. - alpha)).round() as u8;
            }
            p[3] = 255;
        }
    }
    Some(1)
}
