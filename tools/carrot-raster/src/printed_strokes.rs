//! Optical measurements for printed dialogue and marginal titles. Keep
//! decisions about applying them to manual or stale edits in the host.
use crate::{
    components::{Neighbors, Run, plane, scan},
    font_ink::median,
    pattern::rows,
    rgba::Pixel,
    white_halo::range,
};

mod margin;

const OUTLINE: u8 = 1;
const FILL: u8 = 2;
const ENCLOSED: u8 = 4;

struct Print<'a> {
    width: usize,
    height: usize,
    face: f64,
    pitch: usize,
    pixels: &'a [Pixel],
    labels: Vec<u8>,
}

impl Print<'_> {
    fn row(&self, y: usize) -> &[Pixel] {
        let start = y * self.pitch;
        &self.pixels[start..start + self.width]
    }

    // Only a four-connected cavity completely surrounded by the chosen
    // outline can contain foreground. Run order does not affect extrema.
    fn cavities(
        &mut self,
        scratch: &mut [u8],
        boundary: u8,
        mut visit: impl FnMut(&[Run], &mut [u8]),
    ) -> Option<()> {
        for (dst, &label) in scratch.iter_mut().zip(&self.labels) {
            *dst = u8::from(label & boundary == 0);
        }
        let (w, h) = (self.width, self.height);
        scan(scratch, w, Neighbors::Four, 1, |part, runs| {
            if part.interior(w, h) {
                visit(runs, &mut self.labels);
            }
            Some(())
        })
    }
}

fn mark(labels: &mut [u8], runs: &[Run]) {
    for r in runs {
        for v in &mut labels[r.range()] {
            if *v == FILL {
                *v |= ENCLOSED;
            }
        }
    }
}

struct Bounds {
    x0: usize,
    x1: usize,
    y0: usize,
    y1: usize,
    count: usize,
}

impl Bounds {
    fn measure(width: usize, mask: u8, runs: &[Run], labels: &[u8]) -> Option<Self> {
        let mut b = Self {
            x0: width,
            y0: usize::MAX,
            x1: 0,
            y1: 0,
            count: 0,
        };
        for run in runs {
            let r = run.range();
            let y = r.start / width;
            let col = r.start - y * width;
            let mut n = 0;
            for (i, &v) in labels[r].iter().enumerate() {
                if v & mask != 0 {
                    n += 1;
                    b.x0 = b.x0.min(col + i);
                    b.x1 = b.x1.max(col + i);
                }
            }
            if n != 0 {
                b.y0 = b.y0.min(y);
                b.y1 = b.y1.max(y);
                b.count += n;
            }
        }
        (b.count > 0).then_some(b)
    }
    fn span(&self) -> f64 {
        (1 + (self.x1 - self.x0).max(self.y1 - self.y0)) as f64
    }
    fn area(&self) -> f64 {
        ((self.x1 - self.x0 + 1) * (self.y1 - self.y0 + 1)) as f64
    }
}

impl Print<'_> {
    fn dark_cores(&mut self) -> Option<bool> {
        let (w, h, face) = (self.width, self.height, self.face);
        let n = self.labels.len();
        let mut work = plane(n)?;
        let (mut total, mut largest, mut first, mut last) = (0, 0, n, 0);
        self.cavities(&mut work, OUTLINE, |runs, labels| {
            let Some(b) = Bounds::measure(w, FILL, runs, labels) else {
                return;
            };
            if (b.count as f64) < 0.04 * face * face
                || b.span() < 0.48 * face
                || b.count as f64 > 0.8 * b.area()
            {
                return;
            }
            total += b.count;
            largest = largest.max(b.count);
            let (lo, hi) = if w > h { (b.x0, b.x1) } else { (b.y0, b.y1) };
            first = first.min(lo);
            last = last.max(hi);
            mark(labels, runs);
        })?;
        if (total as f64) < 0.04 * n as f64
            || largest as f64 > 0.8 * total as f64
            || ((last + 1 - first) as f64) < 0.45 * w.max(h) as f64
        {
            return Some(false);
        }
        // A white stroke inside a double outline can enclose black
        // pigment too. Inspect only the innermost counters of accepted ink.
        let mut nested = 0;
        self.cavities(&mut work, ENCLOSED, |runs, labels| {
            if let Some(b) = Bounds::measure(w, OUTLINE, runs, labels)
                && b.count as f64 > 0.022 * face * face
                && b.span() > 0.4 * face
            {
                nested += b.count;
            }
        })?;
        Some(nested as f64 <= 0.28 * total as f64)
    }

    fn rim(&self) -> Option<f64> {
        let (w, h) = (self.width, self.height);
        let (along, across) = if h >= w { (w, 1) } else { (1, w) };
        let (length, breadth) = (w.max(h), w.min(h));
        let reach = (0.22 * self.face).ceil() as usize;
        let mut widths = Vec::with_capacity(length);
        for y in 0..length {
            let label = |x: usize| self.labels[y * along + x * across];
            let core = |x: &usize| label(*x) & ENCLOSED != 0;
            let Some(a) = (0..breadth).find(core) else {
                continue;
            };
            let b = (a..breadth).rfind(core)?;
            let measure = |x: usize, step: isize| {
                let mut width = 0;
                for k in 1..=reach {
                    let pos = x.wrapping_add_signed(step * k as isize);
                    if pos >= breadth {
                        break;
                    }
                    let v = label(pos);
                    if v == OUTLINE {
                        width += 1;
                    } else if k > 1 || v & FILL != 0 {
                        break;
                    }
                }
                width
            };
            let thickness = measure(a, -1).min(measure(b, 1)) as f64;
            if thickness >= 1f64.max(0.022 * self.face) {
                widths.push(thickness);
            }
        }
        (widths.len() as f64 >= 0.35 * length as f64).then(|| median(&mut widths))
    }
}

fn classify(lo: u8, hi: u8, margin: bool) -> u8 {
    match (margin, hi - lo) {
        (true, 0..=28) if hi < 105 => OUTLINE,
        (true, 0..=18) if lo > 214 => FILL,
        (false, 0..=40) if lo >= 181 => OUTLINE,
        (false, 0..=40) if hi <= 111 => FILL,
        _ => 0,
    }
}

/// Dialogue returns just the measured rim in slot 3. Marginal captions
/// return center, terminal inset, slope and relative thickness. Zero
/// thickness indicates a verified plain caption without a closed outline.
pub fn caption_outlines(
    stride: usize,
    page: &[u8],
    shape: &[u32],
    size: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let (&[w, h, mode], &[face]) = (shape, size) else {
        return None;
    };
    let (width, height) = (w as usize, h as usize);
    let n = width.checked_mul(height)?;
    if mode > 1
        || out.len() != 4
        || !(1.0..=4096.).contains(&face)
        || n > 262144
        || (mode == 1 && 1.5 * face > height as f64)
    {
        return None;
    }
    rows(page, stride, width, n)?;
    let pixels = page.as_chunks::<4>().0;
    let mut labels = plane(n)?;
    let mut ink = 0;
    for (row, target) in pixels.chunks(stride).zip(labels.chunks_exact_mut(width)) {
        for (p, dst) in row.iter().zip(target) {
            if p[3] != 255 {
                return Some(0);
            }
            let (lo, hi) = range(p);
            *dst = classify(lo, hi, mode == 1);
            ink += usize::from(*dst == OUTLINE);
        }
    }
    if ink == 0 {
        return Some(0);
    }
    let mut field = Print {
        width,
        height,
        face,
        pitch: stride,
        pixels,
        labels,
    };
    let reading = if mode == 1 {
        field.margin_axis(ink)?
    } else if field.dark_cores()? {
        field.rim().map(|v| [0., 0., 0., v])
    } else {
        None
    };
    let Some(values) = reading else {
        return Some(0);
    };
    out.copy_from_slice(&values);
    Some(1)
}
