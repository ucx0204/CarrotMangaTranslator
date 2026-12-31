//! Ordered JPEG fringe detection shared by the unconditional pass and
//! the host's additional per-cell ownership review.
use super::{Field, neutral};
use crate::Rect;

impl Field<'_> {
    pub(super) fn fringe(
        &self,
        ink: impl Fn(usize, usize) -> bool,
        x: usize,
        y: usize,
        paper: [u8; 3],
    ) -> bool {
        let w = self.bounds.w;
        let p = 4 * (y * self.stride + x);
        let pixels = self.bitmap;
        let level = pixels[p + 1];
        if level < 224
            || paper[1] < 247
            || level > paper[1] - 6
            || x < 8
            || y < 8
            || x + 8 >= w
            || y + 8 >= self.bounds.h
            || !neutral([pixels[p], level, pixels[p + 2]], 4)
            || !neutral(paper, 4)
        {
            return false;
        }
        let mut blank = 0;
        let mut darker = 0;
        for v in y - 2..=y + 2 {
            for u in x - 2..=x + 2 {
                if ink(u, v) {
                    continue;
                }
                let offset = 4 * (v * self.stride + u);
                let g = pixels[offset + 1];
                if g < 224 || pixels[offset + 3] != 255 {
                    return false;
                }
                blank += usize::from(g.abs_diff(paper[1]) <= 3);
                darker += usize::from(g <= paper[1] - 6);
            }
        }
        if blank < 8 || darker > 7 {
            return false;
        }
        for step in [1, self.stride - 1, self.stride, self.stride + 1] {
            if (1..=8).any(|gap| {
                let d = 4 * gap * step;
                pixels[p + 1 - d] == level && pixels[p + 1 + d] == level
            }) {
                return false;
            }
        }
        let dark = |u: usize, v: usize| ink(u, v) && pixels[4 * (v * self.stride + u) + 1] < 188;
        if (y - 5..=y + 5).any(|v| (x - 5..=x + 5).any(|u| dark(u, v))) {
            return true;
        }
        // Only the gradient path can visit an occupied JPEG cell.
        // The 8px inset above proves the complete page-aligned cell is local.
        let x0 = x - ((self.bounds.x + x) % 8);
        let y0 = y - ((self.bounds.y + y) % 8);
        (y0..y0 + 8).any(|v| (x0..x0 + 8).any(|u| dark(u, v)))
    }
}

pub(crate) struct Fringe<'a> {
    field: Field<'a>,
    ink: &'a [u8],
    pixels: &'a [u8],
}

impl<'a> Fringe<'a> {
    pub(crate) fn read(
        stride: usize,
        bitmap: &'a [u8],
        ink: &'a [u8],
        pixels: &'a [u8],
        frames: &[u32],
        n: usize,
    ) -> Option<Self> {
        let bounds = Rect::read(frames)?;
        let word = Rect::read(frames.get(4..)?)?;
        if n > 260_000
            || frames.len() != 8
            || !word.inside(bounds.w, bounds.h)
            || bounds.x + bounds.w > stride
            || bounds.pixels()? != n
            || ink.len() != n
            || (pixels.len() != 3 && pixels.len() != 3 * n)
        {
            return None;
        }
        crate::pattern::rows(bitmap, stride, bounds.w, n)?;
        Some(Self {
            field: Field {
                bitmap,
                stride,
                bounds,
                word,
                chroma: 4,
            },
            ink,
            pixels,
        })
    }

    /// A faint tone is at least 224 and at least six below the paper.
    /// Skip the eight-pixel rim and whole blank runs before checking the
    /// surrounding pixels. The remaining order is still row-major.
    pub(crate) fn visit(
        &self,
        mut check: impl FnMut(usize, usize, usize) -> Option<()>,
    ) -> Option<()> {
        let Field {
            bounds,
            word,
            stride,
            bitmap,
            ..
        } = self.field;
        let left = word.x.max(8);
        let right = (word.x + word.w).min(bounds.w.saturating_sub(8));
        if left >= right {
            return Some(());
        }
        for y in word.y.max(8)..(word.y + word.h).min(bounds.h.saturating_sub(8)) {
            let base = 4 * y * stride;
            let source = bitmap[base + 4 * left..base + 4 * right].as_chunks::<4>().0;
            for (col, group) in source.chunks(8).enumerate() {
                if group == [[255; 4]; 8] {
                    continue;
                }
                for (j, p) in group.iter().enumerate() {
                    if !(224..=249).contains(&p[1]) {
                        continue;
                    }
                    let x = left + 8 * col + j;
                    check(y * bounds.w + x, x, y)?;
                }
            }
        }
        Some(())
    }

    pub(crate) fn faint(&self, i: usize, x: usize, y: usize) -> bool {
        let p = if self.pixels.len() == 3 { 0 } else { 3 * i };
        self.field.fringe(
            |u, v| self.ink[v * self.field.bounds.w + u] != 0,
            x,
            y,
            [self.pixels[p], self.pixels[p + 1], self.pixels[p + 2]],
        )
    }
}
