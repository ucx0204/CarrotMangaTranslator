//! Coordinates shared by the print and lettering passes. A local stroke is
//! always rasterized from its own connected runs, never the entire bounding
//! box (other strokes inside a counter must remain separate).
use crate::{
    Component, Rect,
    components::{Run, plane},
    fill_enclosed,
};

impl Component {
    pub(crate) fn rect(self) -> Rect {
        Rect {
            x: self.left,
            y: self.top,
            w: self.width(),
            h: self.height(),
        }
    }

    pub(crate) fn margin(self, w: usize, h: usize) -> usize {
        self.left
            .min(self.top)
            .min(w - self.right)
            .min(h - self.bottom)
    }

    pub(crate) fn padded(self, w: usize, h: usize, pad: usize) -> Rect {
        let x = self.left.saturating_sub(pad);
        let y = self.top.saturating_sub(pad);
        Rect {
            x,
            y,
            w: (self.right + pad).min(w) - x,
            h: (self.bottom + pad).min(h) - y,
        }
    }
}

impl Rect {
    #[inline]
    pub(crate) fn index(self, local: usize, stride: usize) -> usize {
        (self.y + local / self.w) * stride + self.x + local % self.w
    }
    pub(crate) fn contains(self, x: usize, y: usize, pad: usize) -> bool {
        x + pad >= self.x
            && y + pad >= self.y
            && x < self.x + self.w + pad
            && y < self.y + self.h + pad
    }

    pub(crate) fn raster(self, runs: &[Run], stride: usize) -> Option<Vec<u8>> {
        let mut out = plane(self.pixels()?)?;
        self.paint_runs(runs, stride, &mut out)?;
        Some(out)
    }

    pub(crate) fn paint_runs(self, runs: &[Run], stride: usize, out: &mut [u8]) -> Option<()> {
        for run in runs {
            let range = run.range();
            let start = (range.start / stride - self.y) * self.w + range.start % stride - self.x;
            out.get_mut(start..start + range.len())?.fill(1);
        }
        Some(())
    }

    pub(crate) fn merge(self, data: &[u8], out: &mut [u8], stride: usize) {
        for (y, row) in self.rows().zip(data.chunks_exact(self.w)) {
            let start = y * stride + self.x;
            for (pixel, &bit) in out[start..start + self.w].iter_mut().zip(row) {
                if bit != 0 {
                    *pixel = 1;
                }
            }
        }
    }
}

pub(crate) fn enclosed(data: &[u8], width: usize) -> Option<Vec<u8>> {
    let mut filled = plane(data.len())?;
    fill_enclosed(data, width, &mut filled).then_some(filled)
}

#[inline]
pub(crate) fn contour(mask: &[u8], w: usize, i: usize) -> bool {
    i < w
        || i + w >= mask.len()
        || i.is_multiple_of(w)
        || (i + 1).is_multiple_of(w)
        || mask[i - 1] == 0
        || mask[i + 1] == 0
        || mask[i - w] == 0
        || mask[i + w] == 0
}

pub(crate) fn threshold(gray: &[u8], cutoff: u8) -> Option<Vec<u8>> {
    let mut out = plane(gray.len())?;
    for (dst, &v) in out.iter_mut().zip(gray) {
        *dst = u8::from(v < cutoff);
    }
    Some(out)
}

pub(crate) fn frames(width: usize, len: usize, words: &[u32]) -> Option<(Rect, Rect)> {
    let window = Rect::read(words)?;
    let selection = Rect::read(words.get(4..)?)?;
    (window.w == width && window.pixels()? == len && words.len() == 8)
        .then_some((window, selection))
}

pub(crate) fn ink_pixels(runs: &[Run]) -> impl Iterator<Item = usize> + '_ {
    runs.iter().flat_map(|run| run.range())
}
