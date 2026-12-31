//! Classify the 8 by 8 JPEG cells before checking quantization and ownership.
//! Positions are aligned to the original scan, not the cropped word.
use crate::{pattern::Frame, stroke::frames, windows::Rect};

fn gray(&[b, g, r, a]: &[u8; 4]) -> Option<u8> {
    (a == 255 && b == g && r == g).then_some(g)
}

pub fn monochrome(
    stride: usize,
    bitmap: &[u8],
    data: &[u8],
    ink: &[u8],
    pixels: &[u8],
    plan: &[u32],
) -> Option<usize> {
    let (b, word) = frames(*plan.get(2)? as usize, data.len(), plan)?;
    if b.pixels()? > 4_000_000
        || data.len() != ink.len()
        || pixels.len() != 3 * data.len()
        || b.intersection(word) != Some(word)
    {
        return None;
    }
    let page = Frame::view(bitmap, stride, b.w, data.len())?;
    let (mut dark, mut halo) = (0usize, 0usize);
    let rgb = pixels.as_chunks::<3>().0;
    for y in word.rows() {
        for i in b.row(y, word) {
            let Some(g) = gray(page.at(i)) else {
                return Some(0);
            };
            if data[i] != 0 && rgb[i].iter().any(|&v| v < 253) {
                return Some(0);
            }
            dark += usize::from(g < 150 && ink[i] == 1);
            halo += usize::from(data[i] == 0 && g < 247);
        }
    }
    Some(usize::from(dark >= 100 && halo >= 30))
}

pub fn surround(stride: usize, bitmap: &[u8], plan: &[u32]) -> Option<usize> {
    let &[w, h, mode] = plan else {
        return None;
    };
    let (w, h) = (w as usize, h as usize);
    if w == 0 || h == 0 || w.max(h) > 65535 || mode > 1 {
        return None;
    }
    let page = Frame::view(bitmap, stride, w + 14, (w + 14) * (h + 14))?;
    let mut white = 0usize;
    let mut count = 0usize;
    for (y, row) in page.lines().enumerate() {
        let middle = y >= 7 && y < h + 7;
        let left = if middle { 7 } else { row.len() };
        let right = if middle { 7 + w } else { row.len() };
        for &[b, g, r, a] in row[..left].iter().chain(&row[right..]) {
            if mode == 1 && a != 255 {
                return Some(0);
            }
            let threshold = if mode == 1 { 247 } else { 255 };
            white += usize::from(a == 255 && b.min(g).min(r) >= threshold);
            count += 1;
        }
    }
    Some(usize::from(
        white as f64 >= count as f64 * if mode == 1 { 0.975 } else { 0.94 },
    ))
}

struct Grid<'a> {
    page: Frame<'a>,
    bounds: Rect,
    word: Rect,
    data: &'a [u8],
    residual: &'a [u8],
    ink: &'a [u8],
}
enum Class {
    Skip,
    Paper,
    Frame,
    Verify,
    Print,
    Reject,
}

fn inset(outer: Rect, inner: Rect, pad: usize) -> bool {
    inner.x >= outer.x + pad
        && inner.y >= outer.y + pad
        && inner.x + inner.w + pad <= outer.x + outer.w
        && inner.y + inner.h + pad <= outer.y + outer.h
}

impl Grid<'_> {
    fn grouped(&self, i: usize) -> bool {
        [i + 1, i + self.bounds.w, i + self.bounds.w + 1]
            .iter()
            .filter(|&&j| self.residual[j] != 0 && self.page.at(j)[1] < 239)
            .count()
            >= 2
    }
    fn consistent(&self, cell: Rect) -> bool {
        let r = self.word;
        let (mut tail, mut signal) = (0u16, 0u16);
        for y in cell.rows() {
            for (x, i) in (cell.x..).zip(self.bounds.row(y, cell)) {
                let c = u16::from(255 - self.page.at(i)[1]);
                if self.residual[i] == 0 {
                    signal = signal.max(c);
                    continue;
                }
                if x < r.x + 11 || y < r.y + 11 || x + 11 >= r.x + r.w || y + 11 >= r.y + r.h {
                    continue;
                }
                tail = tail.max(c);
                if c > 16 && self.grouped(i) {
                    return false;
                }
            }
        }
        tail <= 3 || tail * tail <= 9 * signal
    }

    fn basic(&self, cell: Rect) -> Class {
        if !self.consistent(cell) {
            return Class::Reject;
        }
        let (mut hint, mut mark) = (false, false);
        for y in cell.rows() {
            for i in self.bounds.row(y, cell) {
                let Some(g) = gray(self.page.at(i)) else {
                    return Class::Skip;
                };
                if self.data[i] != 0 {
                    mark |= g < 247;
                    continue;
                }
                if g < 206 {
                    return Class::Skip;
                }
                hint |= self.residual[i] <= 4 && g < 253;
            }
        }
        if hint && mark {
            Class::Print
        } else {
            Class::Skip
        }
    }

    fn framed(&self, cell: Rect) -> Class {
        let (mut min, mut peak, mut letter, mut other, mut near, mut far) =
            (8, 0, 255, 255, 255, 255);
        for y in cell.rows() {
            for i in self.bounds.row(y, cell) {
                let Some(g) = gray(self.page.at(i)) else {
                    return Class::Reject;
                };
                let d = self.residual[i];
                min = min.min(d);
                peak = peak.max(255 - g);
                if self.ink[i] != 0 {
                    letter = letter.min(g);
                }
                if d == 0 {
                    continue;
                }
                other = other.min(g);
                if d <= 4 {
                    near = near.min(g);
                }
                if d >= 7 {
                    far = far.min(g);
                }
            }
        }
        if min >= 7 {
            if inset(self.word, cell, 8) {
                return if peak == 0 {
                    Class::Paper
                } else {
                    Class::Reject
                };
            }
            return if other < 206 {
                Class::Frame
            } else {
                Class::Skip
            };
        }
        if other < 206 {
            return Class::Reject;
        }
        if far < 255 || !self.consistent(cell) {
            return if peak <= 12 && min <= 2 {
                Class::Verify
            } else {
                Class::Reject
            };
        }
        if letter < 205 && near < 253 {
            Class::Print
        } else {
            Class::Skip
        }
    }
}
/// Pack potential print cells from the front and verification cells backwards
/// from the end. The host applies the same owner predicate to each candidate.
pub fn classify(
    stride: usize,
    bitmap: &[u8],
    data: &[u8],
    ink: &[u8],
    residual: &[u8],
    plan: &[u32],
    out: &mut [u32],
) -> Option<usize> {
    let (&mode, rects) = plan.split_first()?;
    let (bounds, word) = frames(*rects.get(2)? as usize, data.len(), rects)?;
    if stride > 65535
        || mode > 1
        || data.len() > 4_000_000
        || ink.len() != data.len()
        || residual.len() != data.len()
        || !inset(bounds, word, 7)
        || bounds.x + bounds.w > stride
        || bounds.y + bounds.h > 65535
    {
        return None;
    }
    let cols = (word.w + word.x % 8).div_ceil(8);
    let rows = (word.h + word.y % 8).div_ceil(8);
    if out.len() < cols * rows + 2 {
        return None;
    }
    let page = Frame::view(bitmap, stride, bounds.w, data.len())?;
    let grid = Grid {
        page,
        bounds,
        word,
        data,
        ink,
        residual,
    };
    let (mut count, mut banks, mut verify, mut enabled) = (0usize, 0usize, out.len(), false);
    for y in (word.y & !7..word.y + word.h).step_by(8) {
        for x in (word.x & !7..word.x + word.w).step_by(8) {
            let cell = Rect { x, y, w: 8, h: 8 };
            let class = if mode == 1 {
                grid.framed(cell)
            } else {
                grid.basic(cell)
            };
            let origin = (y * stride + x) as u32;
            match class {
                Class::Skip => {}
                Class::Reject => return Some(0),
                Class::Frame => enabled = true,
                Class::Paper => banks += 1,
                Class::Print => {
                    out[2 + count] = origin;
                    count += 1;
                }
                Class::Verify => {
                    verify -= 1;
                    out[verify] = origin;
                }
            }
        }
    }
    if mode == 1
        && (!enabled || (banks as f64) < 16f64.max(0.025 * word.w as f64 * word.h as f64 / 64.))
    {
        return Some(0);
    }
    out[0] = count as u32;
    out[1] = verify as u32;
    Some(1)
}

pub fn opaque(stride: usize, bitmap: &[u8], mask: &[u8], plan: &[u32]) -> Option<usize> {
    let &[width] = plan else {
        return None;
    };
    let page = Frame::view(bitmap, stride, width as usize, mask.len())?;
    for (row, bits) in page.lines().zip(mask.chunks_exact(page.w)) {
        let mut translucent = false;
        for (p, &bit) in row.iter().zip(bits) {
            translucent |= (bit != 0) & (p[3] != 255);
        }
        if translucent {
            return Some(0);
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opacity_only_checks_selected_pixels_inside_strided_crop() {
        let (stride, width, height) = (129, 117, 7);
        let mut page = vec![255; 4 * (stride * (height - 1) + width)];
        let mut mask = vec![1; width * height];
        for i in 0..height - 1 {
            page[4 * (i * stride + width) + 3] = 0;
        }
        let last = mask.len() - 1;
        *page.last_mut().unwrap() = 254;
        for (bit, valid) in [(0, 1), (1, 0), (2, 0), (255, 0)] {
            mask[last] = bit;
            assert_eq!(opaque(stride, &page, &mask, &[width as u32]), Some(valid));
        }
        *page.last_mut().unwrap() = 255;
        assert_eq!(opaque(stride, &page, &mask, &[width as u32]), Some(1));
    }
}
