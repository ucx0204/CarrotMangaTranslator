//! A caption can arrive as a borrowed BGRA crop and a detector in page
//! coordinates, or as two already projected planes from an older caller.
use crate::{
    Rect,
    components::Run,
    pattern::{Frame, rounded_luma},
    white_paper::Region,
};

#[derive(Clone, Copy)]
enum Tone<'a> {
    Gray(&'a [u8]),
    Color(Frame<'a>),
}

pub(crate) struct Print<'a> {
    source: Tone<'a>,
    pub(super) bounds: Rect,
    pub(super) mask: Region<'a>,
}

impl<'a> Print<'a> {
    pub(super) fn new(width: usize, gray: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        if width == 0
            || gray.is_empty()
            || !gray.len().is_multiple_of(width)
            || gray.len() > 2_000_000
            || gray.len() != mask.len()
        {
            return None;
        }
        let bounds = Rect {
            x: 0,
            y: 0,
            w: width,
            h: gray.len() / width,
        };
        Some(Self {
            source: Tone::Gray(gray),
            bounds,
            mask: Region { bounds, data: mask },
        })
    }

    pub(crate) fn page(
        bitmap: &'a [u8],
        stride: usize,
        bounds: Rect,
        mask: Region<'a>,
    ) -> Option<Self> {
        let view = Frame::view(bitmap, stride, bounds.w, bounds.pixels()?)?;
        Some(Self {
            source: Tone::Color(view),
            bounds,
            mask,
        })
    }

    /// Threshold into the scan buffer. Only the local support rings need
    /// actual luminance samples after the connected component pass.
    pub(crate) fn seeds(&self, out: &mut [u8], include: impl Fn(u8) -> bool) {
        match self.source {
            Tone::Gray(gray) => {
                for (pixel, &tone) in out.iter_mut().zip(gray) {
                    *pixel = u8::from(include(tone));
                }
            }
            Tone::Color(view) => {
                for (row, line) in out.chunks_exact_mut(view.w).zip(view.lines()) {
                    for (pixel, bgra) in row.iter_mut().zip(line) {
                        *pixel = u8::from(include(rounded_luma(bgra)));
                    }
                }
            }
        }
    }

    pub(super) fn count(&self, seeds: &[u8]) -> usize {
        let Some(area) = self.bounds.intersection(self.mask.bounds) else {
            return 0;
        };
        let mut total = 0;
        for y in area.rows() {
            let row = &seeds[self.bounds.row(y, area)];
            let region = &self.mask.data[self.mask.bounds.row(y, area)];
            total += row
                .iter()
                .zip(region)
                .filter(|&(&dark, &owned)| dark != 0 && owned != 0)
                .count();
        }
        total
    }

    pub(super) fn overlap(&self, runs: &[Run]) -> usize {
        self.mask.overlap_runs(self.bounds, runs)
    }

    pub(super) fn level(&self, x: usize, y: usize) -> u8 {
        match self.source {
            Tone::Gray(values) => values[y * self.bounds.w + x],
            Tone::Color(view) => rounded_luma(view.pixel(x, y)),
        }
    }
}
