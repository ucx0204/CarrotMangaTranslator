//! Vertical action lines can run through lettering. Bridge only sustained
//! vertical gaps to measure paper. A compact foreground island (like the
//! face of a speaker) still separates an unprinted interior from the sky.
use crate::{
    Component,
    brush_layers::{Background, paint, points, shrink},
    components::{Neighbors, Run, plane, scan},
    masks::expand_chamfer,
};

struct Stock {
    thin: Vec<u8>,
    border: Vec<u8>,
    sky: Vec<u8>,
}

impl Background<'_> {
    fn bridge(&self) -> Option<(Vec<u8>, Vec<u8>)> {
        let mut paper: Vec<_> = self.gray.iter().map(|&v| u8::from(v >= 172)).collect();
        let mut thin = plane(paper.len())?;
        let limit = (0.33 * self.nib).round().max(2.) as usize;
        for (row, mask) in paper
            .chunks_exact(self.w)
            .zip(thin.chunks_exact_mut(self.w))
        {
            let mut previous = None;
            for (x, &white) in row.iter().enumerate() {
                if white == 0 {
                    continue;
                }
                if let Some(p) = previous
                    && x > p + 1
                    && x - p <= limit + 1
                {
                    mask[p + 1..x].fill(1);
                }
                previous = Some(x);
            }
        }

        // Walk in row order to avoid a column-strided read of every pixel.
        let mut starts = vec![self.h; self.w];
        let minimum = 1.4 * self.nib;
        for y in 0..=self.h {
            for (x, top) in starts.iter_mut().enumerate() {
                if y < self.h && thin[y * self.w + x] != 0 {
                    *top = (*top).min(y);
                } else if *top != self.h {
                    let value = u8::from((y - *top) as f64 >= minimum);
                    for k in *top..y {
                        let i = k * self.w + x;
                        paper[i] = value;
                        thin[i] = value;
                    }
                    *top = self.h;
                }
            }
        }
        Some((paper, thin))
    }

    fn background(&self) -> Option<Option<Stock>> {
        let n = self.nib;
        let r = 1.5f64.max(n * 0.28);
        let (paper, thin) = self.bridge()?;
        let mut parts = shrink(paper, self.w, r)?;
        let mut air = plane(thin.len())?;
        let mut front = plane(thin.len())?;
        let (mut total, mut count) = (0usize, 0usize);
        scan(
            &mut parts,
            self.w,
            Neighbors::Eight,
            (2. * n * n).round() as usize,
            |part, runs| {
                let traces = points(runs).filter(|&i| thin[i] != 0).count();
                if traces as f64 > part.area as f64 * 0.022 {
                    total += part.area;
                    count += traces;
                    paint(&mut air, runs)
                } else if part.area as f64 >= 11. * n * n {
                    paint(&mut front, runs)
                }
                Some(())
            },
        )?;
        if (total as f64) < 0.33 * thin.len() as f64 || (count as f64) < 0.015 * thin.len() as f64 {
            return Some(None);
        }
        Some(Some(Stock {
            thin,
            border: expand_chamfer(&front, self.w, r + 0.6 * n)?,
            sky: expand_chamfer(&air, self.w, r)?,
        }))
    }

    // A component becomes either a main glyph or a nearby short mark. Keep
    // scanline runs only for parts which can pass one of these two tests.
    fn components(&self) -> Option<Vec<Part>> {
        let n = self.nib;
        let r = (n / 3.).round() - 0.1;
        let dark: Vec<_> = self.gray.iter().map(|&v| u8::from(v < 130)).collect();
        let mut thick = expand_chamfer(&shrink(dark, self.w, r)?, self.w, r)?;
        let mut result = Vec::new();
        scan(
            &mut thick,
            self.w,
            Neighbors::Eight,
            (0.65 * n * n).floor() as usize,
            |bounds, runs| {
                let w = bounds.width() as f64;
                let h = bounds.height() as f64;
                let is_cell = bounds.area as f64 > 12. * n * n
                    && w >= 5. * n
                    && h >= 8. * n
                    && w <= 17. * n
                    && h <= 23. * n
                    && w <= 1.25 * h;
                let side = w.max(h);
                if is_cell || (side > 1.8 * n && side < 5.4 * n) {
                    result.push(Part {
                        bounds,
                        is_cell,
                        runs: runs.to_vec(),
                    })
                }
                Some(())
            },
        )?;
        Some(result)
    }

    fn trace_arm(&self, letter: &mut [u8], arm: [f64; 5]) {
        let [x, y, length, width, slope] = arm;
        let start = (x - length / 2.).floor() as usize;
        let end = self.w.min((x + length / 2.).ceil() as usize);
        let radius = 0.57 * width;
        for col in start..end {
            let mid = y + (col as f64 - x) * slope;
            let top = (mid - radius).ceil() as usize;
            let bottom = self.h.min((mid + radius).ceil() as usize);
            for row in top..bottom {
                let i = row * self.w + col;
                if self.gray[i] < 143 {
                    letter[i] = 1
                }
            }
        }
    }

    fn rasterize(
        &self,
        parts: &[Part],
        row: &Row,
        stock: &Stock,
        bars: &[[f64; 5]],
        ink: &mut [u8],
        open: &mut [u8],
    ) -> Option<()> {
        let n = self.nib;
        let mut letter = plane(ink.len())?;
        for p in parts {
            let b = p.bounds;
            if p.is_cell
                || row.cells.iter().any(|c| {
                    (c.x - b.left as f64 - b.width() as f64 / 2.).abs() < n * 8.
                        && (c.y - b.top as f64 - b.height() as f64 / 2.).abs() < n * 8.
                })
            {
                paint(&mut letter, &p.runs);
            }
        }
        for &arm in bars {
            if row
                .cells
                .iter()
                .any(|c| (c.x - arm[0]).abs() < n * 6.4 && (c.y - arm[1]).abs() < n * 2.2)
            {
                self.trace_arm(&mut letter, arm)
            }
        }
        let near = expand_chamfer(&letter, self.w, 0.32 * n)?;
        for (i, v) in letter.iter_mut().enumerate() {
            let extend = stock.thin[i] == 0 && near[i] != 0 && self.gray[i] < 155;
            *v = u8::from(stock.border[i] == 0 && (*v != 0 || extend));
        }
        let expanded = expand_chamfer(&letter, self.w, 1.5)?;
        for i in 0..ink.len() {
            let safe = u8::from(stock.border[i] == 0 && self.protected[i] == 0);
            ink[i] = expanded[i] & safe;
            open[i] = (expanded[i] | stock.sky[i]) & safe;
        }
        Some(())
    }
}

struct Part {
    bounds: Component,
    is_cell: bool,
    runs: Vec<Run>,
}
struct Cell {
    x: f64,
    y: f64,
    bounds: Component,
}
struct Row {
    cells: Vec<Cell>,
    pitch: f64,
}

impl Row {
    fn fit(parts: &[Part], w: usize, n: f64, diagonals: &[[f64; 2]]) -> Option<Self> {
        let mut cells: Vec<_> = parts
            .iter()
            .filter(|p| p.is_cell)
            .map(|p| {
                let b = p.bounds;
                Cell {
                    x: b.left as f64 + b.width() as f64 / 2.,
                    y: b.top as f64 + b.height() as f64 * 0.4,
                    bounds: b,
                }
            })
            .collect();
        if !(4..=22).contains(&cells.len()) {
            return None;
        }
        cells.sort_by(|a, b| a.x.total_cmp(&b.x));
        let first = cells.first()?;
        let last = cells.last()?;
        let span = last.x - first.x;
        if span < (w as f64) * 0.52 || (last.y - first.y).abs() > span * 0.32 {
            return None;
        }
        let pitch = span / (cells.len() - 1) as f64;
        if pitch < n * 5. || pitch > n * 17. {
            return None;
        }
        let slope = (last.y - first.y) / span;
        let mut known = 0usize;
        for (i, c) in cells.iter().enumerate() {
            if (c.y - first.y - (c.x - first.x) * slope).abs() > n * 3.2
                || (i != 0 && (c.x - cells[i - 1].x - pitch).abs() > pitch * 0.66)
            {
                return None;
            }
            if diagonals
                .iter()
                .any(|&[x, y]| (x - c.x).abs() < pitch * 0.5 && (y - c.y).abs() < n * 7.)
            {
                known += 1;
            }
        }
        (known >= 3 && known * 2 >= cells.len()).then_some(Self { cells, pitch })
    }
}

/// Reject noisy and irregular rows before preparing a placement guide.
/// Preserve the measured slopes for the app's original angle calculation.
pub fn lines(
    w: usize,
    gray: &[u8],
    guard: &[u8],
    geometry: &[f64],
    ink: &mut [u8],
    open: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    let (&[nib, bars], values) = geometry.split_first_chunk::<2>()?;
    let f = Background::new(w, gray, guard, nib)?;
    if w < f.h * 2
        || w < 248
        || nib < 6.
        || nib > f.h as f64 * 0.12
        || !(4.0..=140.0).contains(&bars)
        || bars.fract() != 0.
        || values.len() > 140 * 7
        || !values.iter().all(|v| v.is_finite() && v.abs() <= 65535.)
        || open.len() != gray.len()
        || ink.len() != gray.len()
        || stats.len() != 1 + 22 * 8
    {
        return None;
    }
    let (bars, diagonals) = values.split_at_checked(bars as usize * 5)?;
    let (diagonals, tail) = diagonals.as_chunks::<2>();
    if !tail.is_empty() || !(3..=140).contains(&diagonals.len()) {
        return None;
    }
    let Some(stock) = f.background()? else {
        return Some(0);
    };
    let parts = f.components()?;
    let Some(row) = Row::fit(&parts, w, nib, diagonals) else {
        return Some(0);
    };
    f.rasterize(&parts, &row, &stock, bars.as_chunks::<5>().0, ink, open)?;
    let boxes: Vec<_> = row
        .cells
        .iter()
        .map(|c| {
            let b = c.bounds;
            let width = (b.width() as f64 + nib * 1.6).min(row.pitch * 1.08);
            [c.x - width / 2., b.top as f64, width, b.height() as f64]
        })
        .collect();
    let mut exposure = [0.; 44];
    f.measure(open, &boxes, &mut exposure);
    stats[0] = row.pitch;
    for (i, c) in row.cells.iter().enumerate() {
        let b = c.bounds;
        let visible = exposure[2 * i];
        if visible < 0.36 {
            return Some(0);
        }
        stats[1 + 8 * i..][..8].copy_from_slice(&[
            c.x,
            c.y,
            b.left as f64,
            b.top as f64,
            b.width() as f64,
            b.height() as f64,
            visible,
            exposure[2 * i + 1],
        ]);
    }
    Some(row.cells.len())
}
