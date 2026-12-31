//! Sampling geometry for the editorial print matcher. Keep the Otsu
//! threshold, final OpenCV resize and model-specific scoring with the worker.
use crate::{
    components::{Neighbors, scan},
    rgba::{Histogram, order_index},
};
use std::ops::Range;

mod imprint;
mod strokes;
pub use imprint::impressions;
pub use strokes::strokes;

const ANCHORS: [(f64, f64); 6] = [
    (0.12, 1.35),
    (0.38, 1.35),
    (0.65, 1.35),
    (0.88, 1.35),
    (0.25, 2.4),
    (0.75, 2.4),
];
const HEADER: usize = ANCHORS.len() * 4 + 1;
const RECORD: usize = 5;

// NumPy's linear percentile interpolates from the nearer endpoint. Preserve
// that evaluation order, including when a value lands on a resize boundary.
fn linear<T>(count: usize, q: f64, value: impl Fn(usize) -> T) -> f64
where
    T: Copy + Into<f64> + std::ops::Sub<Output = T>,
{
    let offset = (count - 1) as f64 * q;
    let index = offset as usize;
    let t = offset - index as f64;
    let a = value(index);
    let b = value((index + 1).min(count - 1));
    // Subtract in the source dtype. The distance samples are f32.
    let diff: f64 = (b - a).into();
    if t < 0.5 {
        a.into() + diff * t
    } else {
        b.into() - diff * (1.0 - t)
    }
}

struct Crop<'a> {
    width: usize,
    height: usize,
    mask: &'a [u8],
    rows: Vec<u32>,
    columns: Vec<u32>,
}

impl<'a> Crop<'a> {
    fn new(width: usize, mask: &'a [u8]) -> Option<Self> {
        let height = crate::ocr::shape(mask.len(), width)?;
        if width.max(height) > 8192 || mask.len() > crate::font_ink::MAX_CROP {
            return None;
        }
        let mut columns = vec![0; width];
        let mut rows = vec![0; height];
        for (count, row) in rows.iter_mut().zip(mask.chunks_exact(width)) {
            for (column, &v) in columns.iter_mut().zip(row) {
                let hit = u32::from(v != 0);
                *count += hit;
                *column += hit;
            }
        }
        Some(Self {
            width,
            height,
            mask,
            rows,
            columns,
        })
    }

    fn face(&self, letters: usize) -> Option<f64> {
        let mut size = (self.mask.len() as f64 / letters as f64).sqrt();
        let mut major = Vec::new();
        let range = 0.35 * size..=1.7 * size;
        scan(
            &mut self.mask.to_vec(),
            self.width,
            Neighbors::Eight,
            1,
            |part, _| {
                let side = part.width().max(part.height());
                if range.contains(&(side as f64)) {
                    major.push(side as u16);
                }
                Some(())
            },
        )?;
        if major.len() >= 2 {
            major.sort_unstable();
            size = (size * linear(major.len(), 0.8, |i| f64::from(major[i])).max(5.)).sqrt();
        }
        Some(size.clamp(7., (self.height.min(self.width) as f64 * 1.25).max(8.)))
    }

    // Locate six foreground ranks without allocating and lexsorting one
    // coordinate pair per pixel. Ties always advance along the shorter axis.
    fn anchor(&self, mut rank: usize) -> Option<(usize, usize)> {
        let by_row = self.height >= self.width;
        let profile = if by_row { &self.rows } else { &self.columns };
        for (i, &count) in profile.iter().enumerate() {
            if rank >= count as usize {
                rank -= count as usize;
                continue;
            }
            if by_row {
                let start = i * self.width;
                let x = (0..self.width)
                    .filter(|x| self.mask[start + x] != 0)
                    .nth(rank)?;
                return Some((x, i));
            }
            let y = (0..self.height)
                .filter(|y| self.mask[y * self.width + i] != 0)
                .nth(rank)?;
            return Some((i, y));
        }
        None
    }

    fn patches(&self, letters: usize, out: &mut [u32]) -> Option<()> {
        let face = self.face(letters)?;
        let ink = self.rows.iter().sum::<u32>() as usize;
        for (rect, (q, scale)) in out.as_chunks_mut::<4>().0.iter_mut().zip(ANCHORS) {
            let (x, y) = if ink == 0 {
                (self.width / 2, self.height / 2)
            } else {
                self.anchor((q * (ink - 1) as f64) as usize)?
            };
            let side = ((scale * face).round_ties_even() as usize).max(8);
            let x0 = x
                .saturating_sub(side / 2)
                .min(self.width.saturating_sub(side));
            let y0 = y
                .saturating_sub(side / 2)
                .min(self.height.saturating_sub(side));
            rect.copy_from_slice(&[
                x0 as u32,
                y0 as u32,
                self.width.min(x0 + side) as u32,
                self.height.min(y0 + side) as u32,
            ]);
        }
        Some(())
    }

    fn projection(&self, vertical: bool) -> (&[u32], usize) {
        if vertical {
            (&self.columns, self.height)
        } else {
            (&self.rows, self.width)
        }
    }

    fn band(&self, vertical: bool, span: Range<usize>) -> Vec<u32> {
        if vertical {
            self.mask
                .chunks_exact(self.width)
                .map(|row| row[span.clone()].iter().map(|&v| u32::from(v != 0)).sum())
                .collect()
        } else {
            let mut counts = vec![0; self.width];
            for row in
                self.mask[span.start * self.width..span.end * self.width].chunks_exact(self.width)
            {
                for (n, &v) in counts.iter_mut().zip(row) {
                    *n += u32::from(v != 0);
                }
            }
            counts
        }
    }

    fn candidates(&self, vertical: bool, out: &mut [u32]) -> Option<usize> {
        let (across, length) = self.projection(vertical);
        let mut count = 0;
        let minimum = (self.width.min(self.height) as f64 * 0.1).max(4.);
        for span in spans(across, length as f64 * 0.013) {
            let width = span.len() as f64;
            if width < minimum {
                continue;
            }
            let profile = self.band(vertical, span.clone());
            let mut chunks = spans(&profile, width * 0.032);
            let em = merge(&mut chunks, width);
            for row in chunks {
                let splits = if row.len() as f64 > 1.55 * em {
                    (row.len() as f64 / em).round_ties_even() as usize
                } else {
                    1
                };
                let step = row.len() as f64 / splits as f64;
                let mut y = row.start;
                for i in 1..=splits {
                    // linspace multiplies by the step, then adds the origin.
                    let z = if i == splits {
                        row.end
                    } else {
                        (i as f64 * step + row.start as f64).round_ties_even() as usize
                    };
                    let height = (z - y) as f64;
                    if (0.52..=1.65).contains(&(height / width)) {
                        let hits = profile[y..z].iter().sum::<u32>();
                        let density = f64::from(hits) / (height * width);
                        if density > 0.055 && density < 0.82 {
                            let (a, b) = (span.start, span.end);
                            let rect = if vertical { [a, y, b, z] } else { [y, a, z, b] };
                            let dst = out.get_mut(count * RECORD..(count + 1) * RECORD)?;
                            dst[..4].copy_from_slice(&rect.map(|v| v as u32));
                            dst[4] = hits;
                            count += 1;
                        }
                    }
                    y = z;
                }
            }
        }
        Some(count)
    }
}

fn spans(profile: &[u32], threshold: f64) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, &v) in profile.iter().chain([&0]).enumerate() {
        if f64::from(v) > threshold {
            start.get_or_insert(i);
        } else if let Some(from) = start.take() {
            out.push(from..i);
        }
    }
    out
}

fn merge(chunks: &mut Vec<Range<usize>>, width: f64) -> f64 {
    let mut thick: Vec<_> = chunks
        .iter()
        .map(Range::len)
        .filter(|&n| (0.6 * width..=1.5 * width).contains(&(n as f64)))
        .collect();
    let em = if thick.is_empty() {
        width
    } else {
        thick.sort_unstable();
        let n = thick.len();
        ((thick[(n - 1) / 2] + thick[n / 2]) / 2).max(4) as f64
    };
    chunks.dedup_by(|next, prev| {
        if ((next.end - prev.start) as f64) < em * 1.23
            && (next.start - prev.end) as f64 <= em * 0.18
        {
            prev.end = next.end;
            true
        } else {
            false
        }
    });
    em
}

/// Six clipped patch boxes, the vertical candidate count, then vertical
/// and horizontal (x0, y0, x1, y1, ink) records. Counts never include
/// padding. The worker discards both outputs on any declined crop.
pub fn regions(
    width: usize,
    mask: &[u8],
    gray: &[u8],
    plan: &[u32],
    boxes: &mut [u32],
    levels: &mut [f64],
) -> Option<usize> {
    let &[letters] = plan else {
        return None;
    };
    if letters == 0 || mask.len() != gray.len() || boxes.len() < HEADER || levels.len() != 4 {
        return None;
    }
    let crop = Crop::new(width, mask)?;
    let (header, cells) = boxes.split_at_mut(HEADER);
    crop.patches(letters as usize, &mut header[..HEADER - 1])?;
    let vertical = crop.candidates(true, cells)?;
    let horizontal = crop.candidates(false, &mut cells[vertical * RECORD..])?;
    header[HEADER - 1] = vertical as u32;
    let mut hist: Histogram = [0; 256];
    for &value in gray {
        hist[value as usize] += 1;
    }
    for (level, q) in levels.iter_mut().zip([0.02, 0.03, 0.90, 0.92]) {
        *level = linear(gray.len(), q, |i| f64::from(order_index(&hist, i)));
    }
    Some(vertical + horizontal)
}

#[cfg(test)]
mod tests;
