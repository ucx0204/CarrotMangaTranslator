//! Estimate grayscale paper inside rounded balloons. A continuous ramp
//! needs evidence on every strip. Overlapping lobes instead need four
//! quiet banks, and restore the original phase of the printing screen.
use crate::{Rect, mask_distances, project_mask, rgba::order_index};

pub struct Plate<'a> {
    pub text: &'a mut [u8],
    pub border: &'a mut [u8],
    pub distance: &'a mut [f32],
    pub pixels: &'a mut [u8],
    pub residual: &'a mut [u8],
}

impl Plate<'_> {
    fn valid(&self, n: usize) -> bool {
        self.text.len() == n
            && self.border.len() == n
            && self.distance.len() == n
            && self.residual.len() == n
            && self.pixels.len() == n * 3
    }

    fn register(
        &mut self,
        frame: Rect,
        paper: (&[u8], Rect),
        ink: (&[u8], Rect),
        blocked: bool,
    ) -> Option<()> {
        self.text.fill(0);
        project_mask(paper.0, paper.1, frame, self.text).then_some(())?;
        if !blocked {
            for bit in self.text.iter_mut() {
                *bit ^= 1;
            }
        }
        mask_distances(self.text, frame.w, self.distance).then_some(())?;
        // All later tests of the border are against integer cutoffs of
        // three or four pixels. Reuse the float plane for the text instead
        // of retaining a second full distance transform on every attempt.
        for (dst, &value) in self.border.iter_mut().zip(self.distance.iter()) {
            *dst = value as u8;
        }
        self.text.fill(0);
        project_mask(ink.0, ink.1, frame, self.text).then_some(())?;
        mask_distances(self.text, frame.w, self.distance).then_some(())
    }
}

struct Samples<'a> {
    w: usize,
    gray: &'a [u8],
    border: &'a [u8],
    distance: &'a [f32],
}

impl Samples<'_> {
    fn strip(&self, start: usize, step: usize, length: usize) -> Option<(u8, bool)> {
        let mut tones = [0u32; 256];
        let mut count = 0usize;
        for offset in 0..length {
            let i = start + step * offset;
            let v = self.gray[i];
            if self.border[i] >= 4 && self.distance[i] >= 2. && (50..=215).contains(&v) {
                tones[v as usize] += 1;
                count += 1;
            }
        }
        if count < 12 {
            return None;
        }
        let mid = order_index(&tones, count / 2);
        let k = mid as usize;
        let stable = f64::from(tones[k - 5..=k + 5].iter().sum::<u32>()) / count as f64;
        (stable >= 0.5).then_some((mid, stable >= 0.8))
    }

    fn ramp(&self, across: bool, levels: &mut [u8]) -> bool {
        let (length, rows, step) = if across {
            (self.w, self.gray.len() / self.w, 1)
        } else {
            (self.gray.len() / self.w, self.w, self.w)
        };
        let mut strong = 0usize;
        for row in 0..rows {
            let start = if across { row * self.w } else { row };
            let Some((mid, reliable)) = self.strip(start, step, length) else {
                return false;
            };
            if row > 0 && levels[row - 1].abs_diff(mid) > 5 {
                return false;
            }
            levels[row] = mid;
            strong += usize::from(reliable);
        }
        let base = f64::from(levels[0]);
        let rise = f64::from(levels[rows - 1]) - base;
        if (strong as f64) < 0.85 * rows as f64 || rise.abs() < 20. {
            return false;
        }
        levels[..rows]
            .iter()
            .enumerate()
            .all(|(i, &v)| (f64::from(v) - base - rise * i as f64 / (rows - 1) as f64).abs() <= 8.)
    }

    fn gradient(&self, pixels: &mut [u8], residual: &mut [u8]) -> bool {
        // The residual plane is unused until the final pass, so it can
        // hold the medians while we try the two directions.
        let across = self.ramp(true, residual);
        if !across && !self.ramp(false, residual) {
            return false;
        }
        let rows = if across {
            self.gray.len() / self.w
        } else {
            self.w
        };
        for row in 0..rows {
            let left = row.saturating_sub(1);
            let right = (row + 1).min(rows - 1);
            let sum = 2 * u16::from(residual[row])
                + u16::from(residual[left])
                + u16::from(residual[right]);
            let tone = ((sum + 2) / 4) as u8;
            if across {
                pixels[3 * row * self.w..3 * (row + 1) * self.w].fill(tone);
            } else {
                for line in pixels.chunks_exact_mut(3 * self.w) {
                    line[3 * row..3 * row + 3].fill(tone);
                }
            }
        }
        for (i, error) in residual.iter_mut().enumerate() {
            *error = self.gray[i].abs_diff(pixels[3 * i]);
        }
        true
    }

    fn banks(&self, bank: &mut [u8]) -> Option<u8> {
        let mut counts = [0usize; 4];
        let mut sums = [0.; 4];
        let mut squares = [0.; 4];
        for (i, bit) in bank.iter_mut().enumerate() {
            let clear = self.border[i] >= 4 && (7.0..=16.0).contains(&self.distance[i]);
            *bit = u8::from(clear);
            if !clear {
                continue;
            }
            // The second test divides the flattened raster in half,
            // including the central scan line for an odd height.
            let k =
                usize::from(2 * (i % self.w) >= self.w) + 2 * usize::from(2 * i >= self.gray.len());
            let v = f64::from(self.gray[i]);
            counts[k] += 1;
            sums[k] += v;
            squares[k] += v * v;
        }
        if counts.iter().any(|&n| n < 45) {
            return None;
        }
        let means = std::array::from_fn::<_, 4, _>(|i| sums[i] / counts[i] as f64);
        let level = (means.iter().sum::<f64>() / 4.).round();
        if !(135.0..=215.0).contains(&level) {
            return None;
        }
        for (k, &v) in means.iter().enumerate() {
            if (v - level).abs() > 2. || squares[k] / counts[k] as f64 - v * v > 49. {
                return None;
            }
        }
        let tone = level as u8;
        bank.iter()
            .zip(self.gray)
            .all(|(&b, &v)| b == 0 || v.abs_diff(tone) <= 22)
            .then_some(tone)
    }

    fn same_phase(&self, bank: &[u8], i: usize, level: u8) -> u8 {
        let x = i % self.w;
        for d in [8, 16, 24, 32] {
            if x >= d && bank[i - d] != 0 {
                return self.gray[i - d];
            }
            if x + d < self.w && bank[i + d] != 0 {
                return self.gray[i + d];
            }
            let jump = self.w * d;
            if i >= jump && bank[i - jump] != 0 {
                return self.gray[i - jump];
            }
            if i + jump < bank.len() && bank[i + jump] != 0 {
                return self.gray[i + jump];
            }
        }
        level
    }

    fn joined(&self, pixels: &mut [u8], residual: &mut [u8]) -> bool {
        let Some(level) = self.banks(residual) else {
            return false;
        };
        for (i, pixel) in pixels.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            pixel.fill(self.same_phase(residual, i, level));
        }
        // Compare the print to the mean paper, not to local grain.
        for (v, &gray) in residual.iter_mut().zip(self.gray) {
            *v = gray.abs_diff(level);
        }
        true
    }
}

pub fn measure(
    width: usize,
    gray: &[u8],
    paper: &[u8],
    ink: &[u8],
    plan: &[u32],
    mut plate: Plate<'_>,
) -> Option<usize> {
    let frame = Rect::read(plan)?;
    let owner = Rect::read(plan.get(4..)?)?;
    let text = Rect::read(plan.get(8..)?)?;
    let &[joined @ 0..=1, blocked @ 0..=1] = plan.get(12..)? else {
        return None;
    };
    let n = frame.pixels()?;
    if frame.w != width
        || n > if joined == 1 { 30_000 } else { 180_000 }
        || gray.len() != n
        || !plate.valid(n)
        || (blocked == 1 && owner != frame)
    {
        return None;
    }
    plate.register(frame, (paper, owner), (ink, text), blocked == 1)?;
    let s = Samples {
        w: width,
        gray,
        border: plate.border,
        distance: plate.distance,
    };
    Some(usize::from(if joined == 1 {
        s.joined(plate.pixels, plate.residual)
    } else {
        s.gradient(plate.pixels, plate.residual)
    }))
}
