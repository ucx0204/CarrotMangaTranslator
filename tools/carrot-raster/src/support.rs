//! Support glyphs for the cross-script font matcher. Keep binary cells
//! until sampling is complete. A page with many lines still materialises
//! at most eight 96x96 float images.
use crate::{Grayscale, Neighbors, Rect, components::scan, dilate_disk, mask_bounds};

const SIDE: usize = 96;
const CELLS: usize = 8;
const TARGET: usize = 73;
const PLANE: usize = SIDE * SIDE;
const MAX_AREA: usize = 2_000_000;

struct Page<'a> {
    bytes: &'a [u8],
    w: usize,
    h: usize,
}

struct Cell {
    pixels: Vec<u8>,
    width: usize,
    bounds: Rect,
    w: usize,
    h: usize,
}

#[derive(Clone, Copy)]
struct Tap {
    a: usize,
    b: usize,
    t: f64,
}

// The reference clamps the first index before selecting the second,
// while retaining the fraction of the unclamped position.
fn taps(start: usize, count: usize, size: usize) -> Vec<Tap> {
    (0..size)
        .map(|i| {
            let p = start as f64 + (i as f64 + 0.5) * count as f64 / size as f64 - 0.5;
            let end = start + count - 1;
            let a = (p.floor() as usize).clamp(start, end);
            Tap {
                a,
                b: (a + 1).min(end),
                t: p - p.floor(),
            }
        })
        .collect()
}

impl Cell {
    fn prepare(mask: &[u8], stride: usize, frame: Rect, check_ratio: bool) -> Option<Self> {
        let mut data = Vec::with_capacity(frame.w * frame.h);
        for y in frame.rows() {
            let p = y * stride + frame.x;
            data.extend_from_slice(&mask[p..p + frame.w]);
        }
        if check_ratio {
            let fraction =
                data.iter().map(|&v| v as usize).sum::<usize>() as f64 / data.len() as f64;
            if !(0.008..=0.62).contains(&fraction) {
                return None;
            }
        }
        let bounds = mask_bounds(
            &data,
            frame.w,
            Rect {
                x: 0,
                y: 0,
                w: frame.w,
                h: frame.h,
            },
        )??;
        let scale = (TARGET as f64 / bounds.w as f64).min(TARGET as f64 / bounds.h as f64);
        let w = ((bounds.w as f64 * scale).round() as usize).max(1);
        let h = ((bounds.h as f64 * scale).round() as usize).max(1);
        let cell = Self {
            pixels: data,
            width: frame.w,
            bounds,
            w,
            h,
        };
        // Downsampling can miss a very thin isolated mark. Drop the empty
        // cell before selecting the eight evenly spaced representatives.
        if w < bounds.w || h < bounds.h {
            let xs = taps(bounds.x, bounds.w, w);
            let ys = taps(bounds.y, bounds.h, h);
            if !ys
                .iter()
                .any(|&y| xs.iter().any(|&x| cell.sample(x, y) > 0.))
            {
                return None;
            }
        }
        Some(cell)
    }

    fn sample(&self, x: Tap, y: Tap) -> f32 {
        let row = |v: usize| {
            let start = v * self.width;
            f64::from(self.pixels[start + x.a]) * (1. - x.t)
                + f64::from(self.pixels[start + x.b]) * x.t
        };
        (row(y.a) * (1. - y.t) + row(y.b) * y.t) as f32
    }

    fn render(&self, out: &mut [f32], scratch: &mut [f32]) -> bool {
        let xs = taps(self.bounds.x, self.bounds.w, self.w);
        let ys = taps(self.bounds.y, self.bounds.h, self.h);
        let x0 = (SIDE - self.w) / 2;
        let y0 = (SIDE - self.h) / 2;
        out.fill(0.);
        for (v, &y) in ys.iter().enumerate() {
            let start = (y0 + v) * SIDE + x0;
            for (dst, &x) in out[start..].iter_mut().zip(&xs) {
                *dst = self.sample(x, y);
            }
        }
        // 73 pixels of ink on a 96 pixel square always leaves a zero border.
        // Thus neither of the two blur passes reaches a reflected image edge.
        let edge = (-1.0_f64 / (2. * 0.55 * 0.55)).exp();
        let scale = 1. + 2. * edge;
        let a = edge / scale;
        let b = 1. / scale;
        let blur = |s: &[f32], i: usize, d: usize| {
            (f64::from(s[i - d]) * a + f64::from(s[i]) * b + f64::from(s[i + d]) * a) as f32
        };
        scratch.fill(0.);
        for v in y0..y0 + self.h {
            let start = v * SIDE + x0 - 1;
            for (j, p) in scratch[start..start + self.w + 2].iter_mut().enumerate() {
                *p = blur(out, start + j, 1);
            }
        }
        let mut max = 0.0_f32;
        for v in y0 - 1..=y0 + self.h {
            let start = v * SIDE + x0 - 1;
            for (j, p) in out[start..start + self.w + 2].iter_mut().enumerate() {
                *p = blur(scratch, start + j, SIDE);
                max = max.max(*p);
            }
        }
        if max == 0. {
            return false;
        }
        for v in out {
            *v /= max;
        }
        true
    }
}

// This reference histogram is weighted by raw counts. It differs from the
// OpenCV epsilon-based classifier used for the other font image views.
fn threshold(hist: &[usize; 256], n: usize) -> u8 {
    let sum = hist.iter().enumerate().map(|(i, &v)| i * v).sum::<usize>();
    let mut weight = 0;
    let mut subtotal = 0;
    let mut maximum = -1.;
    let mut best = 0;
    for (i, &count) in hist.iter().enumerate() {
        weight += count;
        if weight == 0 {
            continue;
        }
        if weight == n {
            break;
        }
        subtotal += i * count;
        let gap = subtotal as f64 / weight as f64 - (sum - subtotal) as f64 / (n - weight) as f64;
        let score = weight as f64 * (n - weight) as f64 * gap * gap;
        if score > maximum {
            maximum = score;
            best = i as u8;
        }
    }
    best
}

impl Page<'_> {
    fn clip(&self, [left, top, right, bottom]: [f64; 4]) -> Option<Rect> {
        let x = ((left.floor() - 2.) as usize).min(self.w - 1);
        let y = ((top.floor() - 2.) as usize).min(self.h - 1);
        let w = ((right.ceil() + 2.) as usize).clamp(x + 1, self.w) - x;
        let h = ((bottom.ceil() + 2.) as usize).clamp(y + 1, self.h) - y;
        (w >= 2 && h >= 2).then_some(Rect { x, y, w, h })
    }

    fn binary(&self, crop: Rect, remaining: &mut usize) -> Option<Vec<u8>> {
        let n = crop.pixels()?;
        *remaining = remaining.checked_sub(n)?;
        let mut gray = Vec::with_capacity(n);
        let mut hist = [0; 256];
        for y in crop.rows() {
            let i = 4 * (y * self.w + crop.x);
            for &[b, g, r, _] in self.bytes[i..i + 4 * crop.w].as_chunks::<4>().0 {
                let v = Grayscale::OpenCv.convert(&[r, g, b]);
                hist[v as usize] += 1;
                gray.push(v);
            }
        }
        let cut = threshold(&hist, n);
        for v in &mut gray {
            *v = u8::from(*v <= cut);
        }
        Some(gray)
    }
}

fn split(mask: &[u8], crop: Rect, vertical: bool, count: usize, cells: &mut Vec<Cell>) {
    if count < 2 {
        return;
    }
    let axis = if vertical { crop.h } else { crop.w };
    let start = |i: usize| ((axis * i) as f64 / count as f64).round() as usize;
    for i in 0..count {
        let at = start(i);
        let length = start(i + 1) - at;
        if length == 0 {
            continue;
        }
        let frame = if vertical {
            Rect {
                x: 0,
                y: at,
                w: crop.w,
                h: length,
            }
        } else {
            Rect {
                x: at,
                y: 0,
                w: length,
                h: crop.h,
            }
        };
        if let Some(cell) = Cell::prepare(mask, crop.w, frame, true) {
            cells.push(cell);
        }
    }
}

fn evenly(i: usize, n: usize) -> usize {
    if n <= CELLS {
        return i % n;
    }
    ((i * (n - 1)) as f64 / (CELLS - 1) as f64).round() as usize
}

fn fallback(mask: &[u8], crop: Rect, output: &mut Vec<Cell>) -> Option<()> {
    let (w, h) = (crop.w, crop.h);
    let mut expanded = vec![0; mask.len()];
    if !dilate_disk(mask, w, 1, &mut expanded) {
        return None;
    }
    let mut closed = vec![0; mask.len()];
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            closed[i] =
                expanded[i] & expanded[i - 1] & expanded[i + 1] & expanded[i - w] & expanded[i + w];
        }
    }
    let area = mask.len() as f64;
    let minimum = 4.max((area * 0.00045).round() as usize);
    let mut candidates = Vec::new();
    scan(&mut closed, w, Neighbors::Eight, minimum, |p, _| {
        if p.area as f64 <= area * 0.28
            && p.width().min(p.height()) >= 2
            && p.width().max(p.height()) <= 7 * p.width().min(p.height())
            && (p.interior(w, h) || p.area as f64 <= area * 0.02)
        {
            candidates.push(p);
        }
        Some(())
    })?;
    candidates.sort_by_key(|p| (std::cmp::Reverse(p.area), p.top, p.left));
    candidates.truncate(2 * CELLS);
    candidates.sort_by_key(|p| (p.top, p.left));
    if candidates.is_empty()
        && let Some(cell) = Cell::prepare(mask, w, Rect { x: 0, y: 0, w, h }, false)
    {
        output.push(cell);
    }
    for i in 0..CELLS.min(candidates.len()) {
        let p = candidates[evenly(i, candidates.len())];
        let frame = Rect {
            x: p.left,
            y: p.top,
            w: p.width(),
            h: p.height(),
        };
        if let Some(cell) = Cell::prepare(mask, w, frame, false) {
            output.push(cell);
        }
    }
    Some(())
}

fn glyph_size([x, y, right, bottom, n]: [f64; 5], vertical: bool) -> f64 {
    let w = (right - x).max(1.);
    let h = (bottom - y).max(1.);
    if vertical {
        w.min(h / n.max(1.))
    } else {
        h.min(w / n.max(1.))
    }
}

fn valid_count(count: f64) -> bool {
    (0.0..=512.).contains(&count) && count.fract() == 0.
}

/// The first six request values are direction, fallback count, and the
/// normalized [x,y,w,h] block. Subsequent lines are [x1,y1,x2,y2,count]
/// on the original page. Some(false) means no glyphs survived extraction.
pub fn glyph_support(
    bytes: &[u8],
    width: usize,
    geometry: &[f64],
    out: &mut [f32],
) -> Option<bool> {
    if width == 0
        || bytes.is_empty()
        || !bytes.len().is_multiple_of(width.checked_mul(4)?)
        || out.len() != CELLS * PLANE
        || !geometry.iter().all(|v| v.is_finite())
    {
        return None;
    }
    let page = Page {
        bytes,
        w: width,
        h: bytes.len() / 4 / width,
    };
    let (&[direction, count, x, y, w, h], rows) = geometry.split_at_checked(6)? else {
        return None;
    };
    let (lines, extra) = rows.as_chunks::<5>();
    if !extra.is_empty()
        || lines.len() > 128
        || !valid_count(count)
        || !matches!(direction, 0.0 | 1.0)
        || lines.iter().any(|line| !valid_count(line[4]))
    {
        return None;
    }
    let vertical = direction == 1.;
    let mut remaining = MAX_AREA;
    let mut cells = Vec::new();
    let largest = lines
        .iter()
        .map(|&line| glyph_size(line, vertical))
        .fold(0., f64::max);
    for &line in lines {
        if glyph_size(line, vertical) < largest * 0.65 || line[4] < 2. {
            continue;
        }
        let Some(rect) = page.clip([line[0], line[1], line[2], line[3]]) else {
            continue;
        };
        let binary = page.binary(rect, &mut remaining)?;
        split(&binary, rect, vertical, line[4] as usize, &mut cells);
    }
    let minimum = (count as usize).min(3);
    if cells.len() < minimum {
        cells.clear();
        let Some(rect) = page.clip([
            x / 1000. * width as f64,
            y / 1000. * page.h as f64,
            (x + w) / 1000. * width as f64,
            (y + h) / 1000. * page.h as f64,
        ]) else {
            return Some(false);
        };
        let binary = page.binary(rect, &mut remaining)?;
        split(&binary, rect, vertical, count as usize, &mut cells);
        if cells.len() < minimum {
            cells.clear();
            fallback(&binary, rect, &mut cells)?;
        }
    }
    if cells.is_empty() {
        return Some(false);
    }
    let mut scratch = vec![0.; PLANE];
    for i in 0..CELLS.min(cells.len()) {
        let cell = &cells[evenly(i, cells.len())];
        if !cell.render(&mut out[i * PLANE..(i + 1) * PLANE], &mut scratch) {
            return None;
        }
    }
    for i in cells.len()..CELLS {
        let from = (i % cells.len()) * PLANE;
        out.copy_within(from..from + PLANE, i * PLANE);
    }
    Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn supports_sparse_cells_and_repeats_in_order() {
        let mut bytes = vec![255; 4 * 160 * 48];
        for x in [24, 63, 74, 110, 140] {
            for y in 12..35 {
                bytes[4 * (y * 160 + x)..4 * (y * 160 + x + 4)].fill(0);
            }
        }
        let request = [0., 4., 0., 0., 1000., 1000., 1., 2., 158., 46., 4.];
        let mut out = vec![0.; CELLS * PLANE];
        assert_eq!(glyph_support(&bytes, 160, &request, &mut out), Some(true));
        assert_eq!(&out[..PLANE], &out[4 * PLANE..5 * PLANE]);
        assert!(out.as_chunks::<PLANE>().0.iter().all(|p| p.contains(&1.)));
        assert_eq!(glyph_support(&bytes, 160, &request[..8], &mut out), None);
        assert_eq!(
            glyph_support(&bytes, 160, &request[..6], &mut out),
            Some(true)
        );
        bytes.fill(255);
        assert_eq!(glyph_support(&bytes, 160, &request, &mut out), Some(false));
    }
    #[test]
    fn uneven_sampling_uses_both_endpoints() {
        assert_eq!(
            (0..8).map(|i| evenly(i, 12)).collect::<Vec<_>>(),
            [0, 2, 3, 5, 6, 8, 9, 11]
        );
    }
}
