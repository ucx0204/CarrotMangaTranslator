//! Compare the original printed strokes to an edit. The detector mask is narrow
//! and can split a glyph, so label the original ink, then check its overlap.
//! Measure both ink and paper: a dark replacement behind the whole reading
//! must not be mistaken for a surviving dark glyph.
use crate::{
    Rect,
    components::{Component, Neighbors, Run, plane, scan},
    mask_bounds,
    pattern::rows,
};

const MAX_GLYPH: usize = 68;

struct Reading<'a> {
    before: &'a [[u8; 4]],
    after: &'a [[u8; 4]],
    stencil: &'a [u8],
    width: usize,
    height: usize,
}

#[derive(Default)]
struct Print {
    area: u32,
    dark: u32,
    pale: u32,
    kept: u32,
    bright: u32,
    selected: u32,
    mass: u32,
    matches: u32,
    retained: u32,
}

impl Print {
    fn write(&self, out: &mut [u32]) {
        out.copy_from_slice(&[
            self.area,
            self.dark,
            self.pale,
            self.kept,
            self.bright,
            self.selected,
            self.mass,
            self.matches,
            self.retained,
        ]);
    }
}

impl Reading<'_> {
    fn marked(&self, owner: &[u8], bounds: Rect) -> Option<Print> {
        let mut s = Print::default();
        for y in bounds.rows() {
            let start = y * self.width + bounds.x;
            for i in start..start + bounds.w {
                if self.stencil[i] == 0 {
                    continue;
                }
                let &[b, g, r, a] = &self.before[i];
                if owner[i] == 0 || b != g || g != r || a != 255 {
                    return None;
                }
                s.area += 1;
                if g < 105 {
                    s.dark += 1;
                    s.kept += u32::from(self.after[i][1] < 131);
                } else if g >= 221 {
                    s.pale += 1;
                    s.bright += u32::from(self.after[i][1] >= 195);
                }
            }
        }
        Some(s)
    }

    fn margin(&self, part: Component) -> (usize, usize) {
        // Pixels above 219 cannot belong to the dark component. This counts
        // holes and gaps without allocating a rectangle for every island.
        let mut prior = 0;
        let mut both = 0;
        for y in part.top - 2..part.bottom + 2 {
            let row = y * self.width;
            for i in row + part.left - 2..row + part.right + 2 {
                if self.before[i][1] > 219 {
                    prior += 1;
                    both += usize::from(self.after[i][1] > 185);
                }
            }
        }
        (prior, both)
    }

    fn glyph(&self, part: Component, bounds: Rect, runs: &[Run], stats: &mut Print) {
        let part = part.in_frame(bounds);
        let w = part.width();
        let h = part.height();
        if w.min(h) < 2
            || !(6..=MAX_GLYPH).contains(&w.max(h))
            || part.left < 3
            || part.top < 3
            || part.right + 3 > self.width
            || part.bottom + 3 > self.height
            || part.area * 40 < 3 * w * h
        {
            return;
        }
        let (mut selected, mut dark, mut matched, mut error) = (0, 0, 0, 0);
        for &run in runs {
            let (y, span) = bounds.run_span(run);
            for x in span {
                let i = y * self.width + x;
                let old = self.before[i][1];
                let new = self.after[i][1];
                selected += usize::from(self.stencil[i] != 0);
                if old < 105 {
                    dark += 1;
                    matched += usize::from(new < 147);
                }
                error += usize::from(new.abs_diff(old));
            }
        }
        if selected * 25 < 22 * part.area || dark * 5 < 2 * part.area {
            return;
        }
        let (prior, both) = self.margin(part);
        let background = (w + 4) * (h + 4) - part.area;
        if prior * 25 < 14 * background {
            return;
        }
        stats.selected += 1;
        stats.mass += part.area as u32;
        if matched * 100 >= 69 * dark && both * 20 >= 13 * prior && error <= 68 * part.area {
            stats.matches += 1;
            stats.retained += part.area as u32;
        }
    }
}

/// Nine counters, without materializing any component bitmaps across the ABI.
/// Zero is a legitimate veto for colour or out-of-ownership ink.
pub fn read(
    width: usize,
    original: &[u8],
    pixels: &[u8],
    stencil: &[u8],
    owner: &[u8],
    out: &mut [u32],
) -> Option<usize> {
    let n = stencil.len();
    if n > 1_048_576 || owner.len() != n || out.len() != 9 || pixels.len() != original.len() {
        return None;
    }
    let (height, _) = rows(original, width, width, n)?;
    let field = Reading {
        before: original.as_chunks::<4>().0,
        after: pixels.as_chunks::<4>().0,
        stencil,
        width,
        height,
    };
    let frame = Rect {
        x: 0,
        y: 0,
        w: width,
        h: height,
    };
    let Some(ink_bounds) = mask_bounds(stencil, width, frame)? else {
        out.fill(0);
        return Some(1);
    };
    let Some(mut stats) = field.marked(owner, ink_bounds) else {
        return Some(0);
    };
    if stats.kept >= 32 && stats.bright >= 16 {
        // Any component that reaches the cropped edge from a selected
        // pixel already exceeds the 68-pixel limit and cannot be counted.
        let x = ink_bounds.x.saturating_sub(MAX_GLYPH);
        let y = ink_bounds.y.saturating_sub(MAX_GLYPH);
        let bounds = Rect {
            x,
            y,
            w: (ink_bounds.x + ink_bounds.w + MAX_GLYPH).min(width) - x,
            h: (ink_bounds.y + ink_bounds.h + MAX_GLYPH).min(height) - y,
        };
        let mut ink = plane(bounds.w * bounds.h)?;
        for (y, row) in bounds.rows().zip(ink.chunks_exact_mut(bounds.w)) {
            for (bit, pixel) in row.iter_mut().zip(&field.before[frame.row(y, bounds)]) {
                *bit = u8::from(pixel[1] < 151);
            }
        }
        scan(&mut ink, bounds.w, Neighbors::Eight, 9, |part, runs| {
            field.glyph(part, bounds, runs, &mut stats);
            Some(())
        })?;
    }
    stats.write(out);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cropped_components_keep_unselected_continuations_and_global_margins() {
        let width = 341;
        let mut stencil = vec![0; width * 279];
        let mut src = vec![255; 4 * stencil.len()];
        for y in 117..159 {
            stencil[y * width + 141..y * width + 207].fill(9);
            for x in 141..197 {
                if (128..145).contains(&y) && x % 24 < 5 {
                    src[4 * (y * width + x)..4 * (y * width + x) + 3].fill(31);
                }
            }
        }
        let mut counts = [0; 9];
        let run = |buf: &[u8], stats: &mut [u32]| read(width, buf, buf, &stencil, &stencil, stats);
        assert_eq!(run(&src, &mut counts), Some(1));
        assert_eq!(&counts[5..], &[3, 255, 3, 255]);
        // The selected part of the middle glyph still has the same extent.
        // Its connection to a long line above the crop disqualifies it.
        for y in 5..128 {
            src[4 * (y * width + 170)..4 * (y * width + 170) + 3].fill(31);
        }
        assert_eq!(run(&src, &mut counts), Some(1));
        assert_eq!(&counts[5..], &[2, 170, 2, 170]);
        let empty = vec![0; stencil.len()];
        assert_eq!(
            read(width, &src, &src, &empty, &empty, &mut counts),
            Some(1)
        );
        assert_eq!(counts, [0; 9]);
    }
    #[test]
    fn matching_black_needs_matching_background() {
        let (w, h) = (92, 62);
        let n = w * h;
        let mut page = vec![255; 4 * n];
        let mut stencil = vec![0; n];
        for y in 9..42 {
            for x in 10..78 {
                let i = y * w + x;
                stencil[i] = 255;
                if x % 20 < 6 {
                    page[i * 4..i * 4 + 3].fill(0);
                }
            }
        }
        let mut out = [0; 9];
        assert_eq!(read(w, &page, &page, &stencil, &stencil, &mut out), Some(1));
        assert_eq!(out[7], 3);
        let mut dark = page.clone();
        for (i, &bit) in stencil.iter().enumerate() {
            if bit != 0 {
                dark[4 * i..4 * i + 3].fill(1);
            }
        }
        assert_eq!(read(w, &page, &dark, &stencil, &stencil, &mut out), Some(1));
        assert_eq!(out[7], 0);
        assert_eq!(
            read(w, &page, &dark, &stencil, &vec![0; n], &mut out),
            Some(0)
        );
        assert_eq!(
            read(w, &page, &dark, &stencil, &stencil, &mut out[..8]),
            None
        );
        assert_eq!(
            read(w, &page, &dark[..4 * n - 1], &stencil, &stencil, &mut out),
            None
        );
    }
}
