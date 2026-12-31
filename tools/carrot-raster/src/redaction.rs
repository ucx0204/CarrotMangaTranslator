//! Pixel protection after a crop, rescale, or reviewed patch. The covered
//! area is conservatively rounded outwards on both axes. File validation
//! and maximum page dimensions remain with the caller.
use crate::{Rect, edit_coverage::checked_pixels, rgba::Pixel};

struct Projection {
    origin: usize,
    span: usize,
    size: usize,
    lo: usize,
    hi: usize,
}
impl Projection {
    // Three pixels of context on all four sides are part of the application's
    // resampling policy, including pixels outside the source rectangle.
    fn new(origin: usize, span: usize, n: usize, size: usize) -> Option<Self> {
        if span == 0 || size == 0 || size > 65535 || n > 65535 || origin.checked_add(span)? > n {
            return None;
        }
        Some(Self {
            origin,
            span,
            size,
            lo: origin.saturating_sub(3),
            hi: n.min(origin + span + 3),
        })
    }
    fn start(&self, a: usize) -> usize {
        a.saturating_sub(self.origin + 3) * self.size / self.span
    }
    fn end(&self, b: usize) -> usize {
        ((b + 3 - self.origin) * self.size)
            .div_ceil(self.span)
            .min(self.size)
    }
}

struct Hidden<'a> {
    source: &'a [u8],
    width: usize,
    x: Projection,
    y: Projection,
}

impl<'a> Hidden<'a> {
    fn read(width: usize, source: &'a [u8], plan: &[u32]) -> Option<Self> {
        if width == 0 || !source.len().is_multiple_of(width) || plan.len() != 6 {
            return None;
        }
        let crop = Rect::read(plan)?;
        let x = Projection::new(crop.x, crop.w, width, plan[4] as usize)?;
        let y = Projection::new(crop.y, crop.h, source.len() / width, plan[5] as usize)?;
        Some(Self {
            source,
            width,
            x,
            y,
        })
    }
    fn row(&self, y: usize) -> &[u8] {
        &self.source[y * self.width + self.x.lo..y * self.width + self.x.hi]
    }
    fn first(&self) -> Option<usize> {
        (self.y.lo..self.y.hi).find(|&row| self.row(row).iter().any(|&v| v != 0))
    }
    fn paint(&self, first: usize, out: &mut [u8]) {
        for y in first..self.y.hi {
            let line = self.row(y);
            let top = self.y.start(y);
            let bottom = self.y.end(y + 1);
            let mut i = 0;
            while i < line.len() {
                if line[i] == 0 {
                    i += 1;
                    continue;
                }
                let left = self.x.start(self.x.lo + i);
                i += 1;
                while i < line.len() && line[i] != 0 {
                    i += 1
                }
                // Adjacent projected intervals overlap if fewer than seven
                // original pixels separate the two runs. Merge these writes.
                while i < line.len() {
                    let tail = (i + 7).min(line.len());
                    let Some(gap) = line[i..tail].iter().position(|&v| v != 0) else {
                        break;
                    };
                    i += gap + 1;
                    while i < line.len() && line[i] != 0 {
                        i += 1
                    }
                }
                let right = self.x.end(self.x.lo + i);
                for row in top..bottom {
                    let offset = row * self.x.size;
                    out[offset + left..offset + right].fill(255);
                }
            }
        }
    }
}

/// An empty source window should not force a full-page destination
/// allocation. Return a one-based row so the caller can distinguish it from
/// a mask touching row zero.
pub fn redaction_start(width: usize, mask: &[u8], words: &[u32]) -> Option<usize> {
    let plan = Hidden::read(width, mask, words)?;
    Some(plan.first().map_or(0, |y| y + 1))
}

/// Re-evaluate the first touched row on the same private view instead of
/// trusting an externally supplied row index.
pub fn redaction_crop(width: usize, mask: &[u8], words: &[u32], out: &mut [u8]) -> Option<usize> {
    let plan = Hidden::read(width, mask, words)?;
    if plan.x.size.checked_mul(plan.y.size)? != out.len() {
        return None;
    }
    let Some(first) = plan.first() else {
        return Some(0);
    };
    out.fill(0);
    plan.paint(first, out);
    Some(1)
}

fn replace<const WHITE: bool>(src: &[Pixel], mask: &[u8], dest: &mut [Pixel]) {
    let (groups, bits) = mask.as_chunks::<32>();
    let (before, tail) = src.as_chunks::<32>();
    let (after, last) = dest.as_chunks_mut::<32>();
    for ((marks, source), target) in groups.iter().zip(before).zip(after) {
        if *marks == [0; 32] {
            if WHITE {
                *target = *source
            }
            continue;
        }
        if *marks == [255; 32] || *marks == [1; 32] {
            if WHITE {
                target.fill([255; 4])
            } else {
                *target = *source
            }
            continue;
        }
        for ((&v, &old), pixel) in marks.iter().zip(source).zip(target) {
            if WHITE {
                *pixel = if v != 0 { [255; 4] } else { old }
            } else if v != 0 {
                *pixel = old
            }
        }
    }
    for ((&v, &old), pixel) in bits.iter().zip(tail).zip(last) {
        if WHITE {
            *pixel = if v != 0 { [255; 4] } else { old }
        } else if v != 0 {
            *pixel = old
        }
    }
}

/// Newly allocated preview. All channels underneath a hidden pixel are
/// replaced, irrespective of its former alpha.
pub fn redact_white(width: usize, source: &[u8], mask: &[u8], dest: &mut [u8]) -> Option<usize> {
    let src = checked_pixels(width, source, mask.len())?;
    if source.len() != dest.len() {
        return None;
    }
    replace::<true>(src, mask, dest.as_chunks_mut::<4>().0);
    Some(1)
}

/// Restore the exact hidden pixels of a page after local processing.
pub fn restore_hidden(width: usize, source: &[u8], mask: &[u8], dest: &mut [u8]) -> Option<usize> {
    let src = checked_pixels(width, source, mask.len())?;
    if source.len() != dest.len() {
        return None;
    }
    replace::<false>(src, mask, dest.as_chunks_mut::<4>().0);
    Some(1)
}
