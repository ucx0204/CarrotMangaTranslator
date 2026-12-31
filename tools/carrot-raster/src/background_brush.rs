//! Read long, broken pen strokes behind foreground figures. The detector
//! operates on rows and columns of one crop and accepts the first compatible
//! live track. The order in which those tracks expire matters for layout.
use crate::{Rect, ownership::length, rgba::Image};

const LIMIT: usize = 2_000_000;
const MAX_TRACKS: usize = 140;

pub fn sample(width: usize, data: &[u8], frame: &[u32], gray: &mut [u8]) -> Option<usize> {
    let page = Image::new(width, data)?;
    let rect = Rect::read(frame)?;
    if frame.len() != 4
        || !rect.inside(width, page.height)
        || rect.w.min(rect.h) < 70
        || rect.pixels()? != gray.len()
        || gray.len() > LIMIT
    {
        return None;
    }
    let (mut dark, mut light, mut color) = (0, 0, 0);
    let full = page.full();
    let n = gray.len() as f64;
    for (y, row) in rect.rows().zip(gray.chunks_exact_mut(rect.w)) {
        for (&[r, g, b, a], v) in page.pixels[full.row(y, rect)].iter().zip(row) {
            if a != 255 {
                return Some(0);
            }
            *v = ((u16::from(r) + u16::from(g) * 2 + u16::from(b)) >> 2) as u8;
            dark += usize::from(*v < 70);
            light += usize::from(*v >= 183);
            color += usize::from(r.max(g).max(b) - r.min(g).min(b) > 24);
        }
        if color as f64 > 0.035 * n {
            return Some(0);
        }
    }
    Some(usize::from(
        dark as f64 >= 0.026 * n && light as f64 >= 0.44 * n,
    ))
}

fn height(w: usize, pixels: usize) -> Option<usize> {
    if w < 70 || pixels > LIMIT || !pixels.is_multiple_of(w) || pixels / w < 70 {
        return None;
    }
    Some(pixels / w)
}

/// Guards must still contribute their original tones to the row and
/// column counts. Only whiten them after detecting continuous panel rules.
pub fn rules(w: usize, gray: &mut [u8], protected: &mut [u8]) -> Option<usize> {
    let h = height(w, gray.len())?;
    if protected.len() != gray.len() {
        return None;
    }
    let mut columns = vec![0u32; w];
    let mut rows = vec![false; h];
    for (row, ruled) in gray.chunks_exact(w).zip(&mut rows) {
        let mut count = 0;
        for (&v, c) in row.iter().zip(&mut columns) {
            let ink = u32::from(v < 100);
            count += ink;
            *c += ink;
        }
        *ruled = f64::from(count) >= 0.77 * w as f64;
    }
    let columns: Vec<_> = columns
        .into_iter()
        .map(|c| u8::from(f64::from(c) >= 0.77 * h as f64))
        .collect();
    for ((row, mask), ruled) in gray
        .chunks_exact_mut(w)
        .zip(protected.chunks_exact_mut(w))
        .zip(rows)
    {
        if ruled {
            row.fill(255);
            mask.fill(1);
            continue;
        }
        for ((v, p), &c) in row.iter_mut().zip(mask).zip(&columns) {
            *p |= c;
            if *p != 0 {
                *v = 255
            }
        }
    }
    Some(1)
}

#[derive(Clone, Copy)]
struct Run {
    t: usize,
    left: usize,
    span: usize,
}
impl Run {
    fn twice_center(self) -> usize {
        self.left * 2 + self.span - 1
    }
    fn center(self) -> f64 {
        self.twice_center() as f64 * 0.5
    }
    fn follows(self, track: &[Run]) -> bool {
        let previous = track[track.len() - 1];
        let first = track[0];
        self.t != previous.t
            && self.twice_center().abs_diff(previous.twice_center()) <= 5 * (self.t - previous.t)
            && self.span.abs_diff(previous.span) as f64
                <= 3f64.max(self.span.min(previous.span) as f64 * 0.34)
            && self.span.abs_diff(first.span) as f64
                <= 4f64.max(self.span.min(first.span) as f64 * 0.4)
    }
}

struct Axis<'a> {
    gray: &'a [u8],
    rows: usize,
    columns: usize,
    row_step: usize,
    col_step: usize,
    min: usize,
    vertical: bool,
}

impl Axis<'_> {
    fn row(&self, t: usize, mut accept: impl FnMut(Run)) {
        let bytes = &self.gray[t * self.row_step..];
        let tolerance = ((self.min as f64 * 0.25).round() as usize).max(1) + 1;
        let upper = self.columns.min(self.rows) as f64 * 0.35;
        let mut x = 0;
        while x < self.columns {
            if bytes[x * self.col_step] > 133 {
                x += 1;
                continue;
            }
            let left = x;
            let mut last = x;
            x += 1;
            while x < self.columns && x - last <= tolerance {
                if bytes[x * self.col_step] <= 133 {
                    last = x
                }
                x += 1;
            }
            let span = last + 1 - left;
            if span >= self.min && span as f64 <= upper {
                accept(Run { t, left, span })
            }
        }
    }

    fn grain(&self, track: &[Run]) -> Option<f64> {
        let flank = 2.max((self.min as f64 * 0.4).round() as usize);
        let (mut dark, mut count, mut pale, mut scratches) = (0usize, 0usize, 0usize, 0usize);
        for &Run { t, left, span } in track {
            let at = |x: usize| self.gray[t * self.row_step + x * self.col_step];
            let pad = 1.max((0.15 * span as f64) as usize);
            let mut min = u8::MAX;
            let mut max = 0;
            for x in left + pad..left + span - pad {
                let v = at(x);
                dark += usize::from(v < 48);
                min = min.min(v);
                max = max.max(v);
                count += 1;
            }
            pale += usize::from(left >= flank && at(left - flank) >= 168);
            let right = left + span + flank - 1;
            pale += usize::from(right < self.columns && at(right) >= 168);
            scratches += usize::from(max - min > 40);
        }
        let n = track.len() as f64;
        (dark as f64 >= count as f64 * 0.44 && pale as f64 >= n * 1.36)
            .then_some(scratches as f64 / n)
    }

    fn fit(&self, track: &[Run]) -> Option<[f64; 6]> {
        let n = track.len() as f64;
        if n < 10f64.max(self.min as f64 * 1.6) {
            return None;
        }
        let (mut x, mut y, mut thickness) = (0., 0., 0.);
        for r in track {
            x += r.t as f64;
            y += r.center();
            thickness += r.span as f64;
        }
        x /= n;
        y /= n;
        thickness /= n;
        let (mut cross, mut variance) = (0., 0.);
        for r in track {
            let dx = r.t as f64 - x;
            cross += dx * (r.center() - y);
            variance += dx * dx;
        }
        let slope = cross / variance;
        let width = thickness / length(1., slope);
        if slope.abs() > 1.25 || n < 1.17 * width {
            return None;
        }
        let error = track
            .iter()
            .map(|r| (r.center() - y - (r.t as f64 - x) * slope).abs())
            .sum::<f64>();
        if error > n * 0.9f64.max(thickness * 0.07) {
            return None;
        }
        if self.vertical {
            std::mem::swap(&mut x, &mut y)
        }
        Some([x, y, n, width, slope, self.grain(track)?])
    }
}

// Index live tracks in eight-pixel strips. A missing line is tolerated,
// so the farthest possible continuation is five pixels from the last tip.
// The smallest matching index reproduces the original stable first match.
#[derive(Default)]
struct Tracks {
    active: Vec<Vec<Run>>,
    spare: Vec<Vec<Run>>,
    bins: Vec<Vec<usize>>,
}

impl Tracks {
    fn start_row(&mut self) {
        for bin in &mut self.bins {
            bin.clear()
        }
        for (i, track) in self.active.iter().enumerate() {
            let last = track[track.len() - 1];
            self.bins[last.twice_center() / 16].push(i);
        }
    }
    fn extend(&mut self, run: Run) {
        let c = run.twice_center();
        let left = c.saturating_sub(10) / 16;
        let right = ((c + 10) / 16).min(self.bins.len() - 1);
        let next = self.bins[left..=right]
            .iter()
            .flatten()
            .copied()
            .filter(|&i| run.follows(&self.active[i]))
            .min();
        if let Some(i) = next {
            self.active[i].push(run);
        } else {
            let mut track = self.spare.pop().unwrap_or_default();
            track.push(run);
            self.active.push(track);
        }
    }
    fn retire(&mut self, t: usize, axis: &Axis<'_>, output: &mut [f64], n: &mut usize) {
        self.active.retain_mut(|track| {
            if t - track[track.len() - 1].t < 2 {
                return true;
            }
            if *n < MAX_TRACKS + 1
                && let Some(stroke) = axis.fit(track)
            {
                if *n < MAX_TRACKS {
                    output[*n * 6..][..6].copy_from_slice(&stroke)
                }
                *n += 1;
            }
            track.clear();
            // Long stems are rare. Avoid keeping their storage on a noisy page.
            if track.capacity() <= 128 {
                self.spare.push(std::mem::take(track))
            }
            false
        })
    }
}

/// Return (x, y, length, width, slope, scratch fraction) in retirement order.
/// A scene with more than 140 candidates is deliberately rejected as texture.
pub fn strokes(w: usize, gray: &[u8], options: &[u32], out: &mut [f64]) -> Option<usize> {
    let h = height(w, gray.len())?;
    let &[minimum, orientation] = options else {
        return None;
    };
    if !(4..=1024).contains(&minimum) || orientation > 1 || out.len() != MAX_TRACKS * 6 {
        return None;
    }
    let vertical = orientation == 1;
    let (rows, columns, row_step, col_step) = if vertical { (h, w, w, 1) } else { (w, h, 1, w) };
    let axis = Axis {
        gray,
        rows,
        columns,
        row_step,
        col_step,
        min: minimum as usize,
        vertical,
    };
    let mut live = Tracks {
        bins: vec![vec![]; columns.div_ceil(8)],
        ..Default::default()
    };
    let mut count = 0;
    for t in 0..rows + 2 {
        if t < rows {
            live.start_row();
            axis.row(t, |run| live.extend(run));
        }
        live.retire(t, &axis, out, &mut count);
        if count > MAX_TRACKS {
            return Some(0);
        }
    }
    Some(count)
}
