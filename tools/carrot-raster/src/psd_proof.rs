//! Separate disjoint transparent text layers without one full Chromium
//! capture per layer. Each layer participates in a distinct set of exactly
//! k captures. A visible pixel shared by two layers would occur in more
//! than k captures, even when both colours are identical. Reject the batch
//! on any ambiguous pixel, invisible RGB, or inconsistent repeated paint.
use crate::{Rect, ocr::shape, rgba::Pixel, scanlines::restore};

const MAX_LAYERS: usize = 70;
const MAX_PIXELS: usize = 16 << 20;

fn shots(n: usize) -> Option<usize> {
    match n {
        5..=6 => Some(4),
        7..=10 => Some(5),
        11..=20 => Some(6),
        21..=35 => Some(7),
        36..=70 => Some(8),
        _ => None,
    }
}

/// Equal-weight code words form an antichain. Enumerate once in layer
/// order so a page with the same inputs always has the same capture plan.
pub fn plan(n: usize, words: &mut [u8]) -> Option<usize> {
    let count = shots(n)?;
    if words.len() != n {
        return None;
    }
    let mut at = 0;
    for code in 1u16..1 << count {
        if code.count_ones() as usize != count / 2 {
            continue;
        }
        words[at] = code as u8;
        at += 1;
        if at == n {
            return Some(count);
        }
    }
    None
}

struct Canvas<'a> {
    marks: &'a mut [u8],
    colors: &'a mut [Pixel],
    bit: u8,
}

impl Canvas<'_> {
    fn row(&mut self, offset: usize, data: &[u8]) -> bool {
        let pixels = data.as_chunks::<4>().0;
        let range = offset..offset + pixels.len();
        let marks = &mut self.marks[range.clone()];
        let colors = &mut self.colors[range];
        for ((value, mark), record) in pixels.iter().zip(marks).zip(colors) {
            if value[3] == 0 {
                if *value != [0; 4] {
                    return false;
                }
                continue;
            }
            if *mark == 0 {
                *record = *value;
            } else if *record != *value || *mark & self.bit != 0 {
                return false;
            }
            *mark |= self.bit;
        }
        true
    }
}

/// Most of a transparent capture is empty. Keep only two decoded lines.
/// Rows with a zero residual against a zero predecessor need no expansion.
/// A rejected call may have written scratch, never a published layer.
pub fn capture(
    w: usize,
    rows: &[u8],
    bit: &[u8],
    marks: &mut [u8],
    rgba: &mut [u8],
) -> Option<usize> {
    let &[bit] = bit else {
        return None;
    };
    let h = shape(marks.len(), w)?;
    let stride = w * 4;
    if marks.len() > MAX_PIXELS
        || rgba.len() != 4 * marks.len()
        || rows.len() != (stride + 1) * h
        || !bit.is_power_of_two()
        || rows.chunks_exact(stride + 1).any(|row| row[0] > 4)
    {
        return None;
    }
    let mut state = Canvas {
        marks,
        colors: rgba.as_chunks_mut::<4>().0,
        bit,
    };
    let mut last = vec![0u8; stride];
    let mut current = vec![0u8; stride];
    let mut blank = true;
    for (y, line) in rows.chunks_exact(stride + 1).enumerate() {
        let kind = line[0];
        let source = &line[1..];
        if (blank || kind <= 1) && all_zero(source) {
            blank = true;
            continue;
        }
        let prev = if blank { &[][..] } else { &last[..] };
        restore::<4, 4>(kind, source, prev, &mut current);
        blank = all_zero(&current);
        if !blank && !state.row(y * w, &current) {
            return Some(0);
        }
        std::mem::swap(&mut current, &mut last);
    }
    Some(1)
}

pub(crate) fn all_zero(bytes: &[u8]) -> bool {
    let (chunks, tail) = bytes.as_chunks::<16>();
    chunks.iter().all(|v| *v == [0; 16]) && tail.iter().all(|&b| b == 0)
}

struct Codebook {
    slots: [u8; 256],
}

impl Codebook {
    fn read(words: &[u8]) -> Option<Self> {
        let bits = shots(words.len())?;
        let mut slots = [u8::MAX; 256];
        for (id, &code) in words.iter().enumerate() {
            let entry = &mut slots[code as usize];
            if code.count_ones() as usize != bits / 2
                || code as usize >= 1 << bits
                || *entry != u8::MAX
            {
                return None;
            }
            *entry = id as u8;
        }
        Some(Self { slots })
    }

    fn layer(&self, mark: u8) -> Option<usize> {
        let index = self.slots[mark as usize];
        (index != u8::MAX).then_some(index as usize)
    }
}

#[derive(Clone, Copy)]
struct Bounds {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    visible: usize,
}

impl Bounds {
    fn empty() -> Self {
        Self {
            left: usize::MAX,
            top: usize::MAX,
            right: 0,
            bottom: 0,
            visible: 0,
        }
    }
    fn include(&mut self, x: usize, y: usize) {
        self.left = self.left.min(x);
        self.top = self.top.min(y);
        self.right = self.right.max(x + 1);
        self.bottom = y + 1;
        self.visible += 1;
    }
    fn write(self, row: &mut [u32; 4]) -> usize {
        if self.visible == 0 {
            row.fill(0);
            return 0;
        }
        let width = self.right - self.left;
        let height = self.bottom - self.top;
        *row = [
            self.left as u32,
            self.top as u32,
            width as u32,
            height as u32,
        ];
        width * height
    }
}

/// A successful result is one plus the cropped pixel count. A zero
/// status asks the host to render the layers individually, including
/// layers that legitimately cover every pixel of the canvas.
pub fn bounds(w: usize, words: &[u8], marks: &[u8], out: &mut [u32]) -> Option<usize> {
    shape(marks.len(), w)?;
    let book = Codebook::read(words)?;
    if marks.len() > MAX_PIXELS || out.len() != words.len() * 4 {
        return None;
    }
    let mut boxes = [Bounds::empty(); MAX_LAYERS];
    for (y, row) in marks.chunks_exact(w).enumerate() {
        if all_zero(row) {
            continue;
        }
        for (x, &code) in row.iter().enumerate() {
            if code == 0 {
                continue;
            }
            let Some(which) = book.layer(code) else {
                return Some(0);
            };
            boxes[which].include(x, y);
        }
    }
    let mut area = 0;
    for (b, rect) in boxes.iter().zip(out.as_chunks_mut::<4>().0) {
        if b.visible == marks.len() {
            return Some(0);
        }
        area += b.write(rect);
    }
    if area > marks.len() * 2 {
        return Some(0);
    }
    Some(area + 1)
}

/// Pack only the non-empty bounding rectangles. Two rectangles can
/// overlap (e.g. nested quotes). Only the matching code owns each pixel.
pub fn pack(
    w: usize,
    words: &[u8],
    marks: &[u8],
    rgba: &[u8],
    bounds: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let h = shape(marks.len(), w)?;
    Codebook::read(words)?;
    if marks.len() > MAX_PIXELS
        || rgba.len() != 4 * marks.len()
        || bounds.len() != words.len() * 4
        || !out.len().is_multiple_of(4)
        || out.len() > marks.len() * 8
    {
        return None;
    }
    let mut count = 0;
    for row in bounds.as_chunks::<4>().0 {
        if *row == [0; 4] {
            continue;
        }
        let rect = Rect::read(row)?;
        if !rect.inside(w, h) {
            return None;
        }
        count += rect.pixels()?;
    }
    if count * 4 != out.len() {
        return None;
    }
    let pixels = rgba.as_chunks::<4>().0;
    let mut target = out.as_chunks_mut::<4>().0.iter_mut();
    for (&code, row) in words.iter().zip(bounds.as_chunks::<4>().0) {
        if *row == [0; 4] {
            continue;
        }
        let rect = Rect::read(row)?;
        for y in rect.rows() {
            let start = y * w + rect.x;
            let range = start..start + rect.w;
            for (&mark, &px) in marks[range.clone()].iter().zip(&pixels[range]) {
                *target.next()? = if mark == code { px } else { [0; 4] };
            }
        }
    }
    Some(1)
}
