//! Pair opposite edges of original lettering. The low-contrast background
//! samples are read directly from the PNG; only selected stroke samples
//! cross the boundary to the palette and layout stages.
use crate::{
    Rect,
    rgba::{Image, Pixel, Rgb, gray_block, percentile, spread},
};

fn rgb(p: &Pixel) -> Rgb {
    [p[0], p[1], p[2]]
}
fn packed(p: &Pixel) -> u32 {
    u32::from_be_bytes([0, p[0], p[1], p[2]])
}
fn hue(p: &Pixel) -> i32 {
    let [r, g, b] = rgb(p).map(f64::from);
    let top = r.max(g).max(b);
    let low = r.min(g).min(b);
    let range = top - low;
    if low >= 200. && top > 228. {
        return -1;
    }
    if range < 38. {
        return if top + low > 425. {
            -1
        } else if top + low < 115. {
            -2
        } else {
            -3
        };
    }
    let sector = if top == r {
        (g - b) / range
    } else if top == g {
        2. + (b - r) / range
    } else {
        4. + (r - g) / range
    };
    (sector * 6. + 36.).round() as i32 % 36
}

fn frame(img: Image) -> Rect {
    let w = img.width;
    let h = img.height;
    let reference = rgb(&img.pixels[0]);
    let changed = |p: &Pixel| spread(p, reference) > 5;
    let Some(first) = img.pixels.iter().position(changed) else {
        return img.full();
    };
    let last = img.pixels.iter().rposition(changed).unwrap_or(first);
    let top = first / w;
    let bottom = last / w + 1;
    if (bottom - top) as f64 / h as f64 >= 0.91 {
        return img.full();
    }
    let (mut left, mut right) = (w, 0);
    for row in img.pixels[top * w..bottom * w].chunks_exact(w) {
        if let Some(x) = row[..left].iter().position(changed) {
            left = x;
        }
        if let Some(x) = row[right..].iter().rposition(changed) {
            right += x + 1;
        }
    }
    let centered = (left + right).abs_diff(w) <= 4 && (top + bottom).abs_diff(h) <= 4;
    let span = ((right - left) as f64 / w as f64).max((bottom - top) as f64 / h as f64);
    if centered && span > 0.85 && span < 0.91 {
        Rect {
            x: left,
            y: top,
            w: right - left,
            h: bottom - top,
        }
    } else {
        img.full()
    }
}

struct Print<'a> {
    img: Image<'a>,
    frame: Rect,
}
impl Print<'_> {
    fn gap<const GRAY: bool>(a: &Pixel, b: &Pixel) -> u8 {
        if GRAY {
            a[0].abs_diff(b[0])
        } else {
            spread(a, rgb(b))
        }
    }
    fn contrast<const GRAY: bool>(&self, i: usize, j: usize) -> u8 {
        Self::gap::<GRAY>(&self.img.pixels[i], &self.img.pixels[j])
    }
    fn index(&self, x: usize, y: usize) -> usize {
        (self.frame.y + y) * self.img.width + self.frame.x + x
    }
    fn gradient(&self, i: usize) -> u8 {
        self.contrast::<false>(i, i - 1)
            .max(self.contrast::<false>(i, i - self.img.width))
    }
    fn outer(&self, paper: Rgb, stride: usize) -> u8 {
        let f = self.frame;
        let edge = (f.w.min(f.h) as f64 * 0.045).ceil() as usize;
        let mut hist = [0; 256];
        let (mut varied, mut sharp, mut count) = (0, 0, 0);
        for y in (0..f.h).step_by(stride) {
            for x in (0..f.w).step_by(stride) {
                if x.min(y).min(f.w - 1 - x).min(f.h - 1 - y) >= edge {
                    continue;
                }
                let i = self.index(x, y);
                let delta = spread(&self.img.pixels[i], paper);
                hist[delta as usize] += 1;
                count += 1;
                varied += usize::from(delta >= 32);
                sharp += usize::from(x > 0 && y > 0 && self.gradient(i) > 25);
            }
        }
        if varied as f64 > 0.26 * count as f64 && sharp as f64 > 0.035 * count as f64 {
            percentile(&hist, 0.92)
        } else {
            0
        }
    }
    fn middle(&self, vertical: bool) -> u8 {
        let f = self.frame;
        let (long, short) = if vertical { (f.h, f.w) } else { (f.w, f.h) };
        if (long as f64) < 1.4 * short as f64 {
            return 0;
        }
        let mut hist = [0; 256];
        let (mut edges, mut sharp, mut n) = (0, 0, 0);
        for y in (1..f.h).step_by(2) {
            for x in (1..f.w).step_by(2) {
                let coord = if vertical { y } else { x };
                if (coord as f64 / long as f64 - 0.5).abs() > 0.15 {
                    continue;
                }
                let delta = self.gradient(self.index(x, y));
                hist[delta as usize] += 1;
                edges += usize::from(delta > 30);
                sharp += usize::from(delta > 85);
                n += 1;
            }
        }
        if edges as f64 > n as f64 * 0.18 && sharp as f64 > n as f64 * 0.07 {
            percentile(&hist, 0.95)
        } else {
            0
        }
    }
    fn tinted(&self, paper: Rgb) -> bool {
        let f = self.frame;
        if paper.iter().any(|&v| v < 170) || f.w.max(f.h) < 2 * f.w.min(f.h) {
            return false;
        }
        let mut colors = 0;
        for y in (0..f.h).step_by(4) {
            for x in (0..f.w).step_by(4) {
                let [r, g, b] = rgb(&self.img.pixels[self.index(x, y)]);
                let hi = r.max(g).max(b);
                let lo = r.min(g).min(b);
                colors += usize::from(hi < 220 && hi - lo > 55);
            }
        }
        (colors * 16) as f64 > (f.w * f.h) as f64 * 0.022
    }

    fn evidence(&self, paper: Rgb, axis: u8, subtitle: bool, cleared: bool) -> Option<[f64; 3]> {
        let mut outer = self.outer(paper, 2);
        let retry =
            outer == 0 && subtitle && self.frame.w >= 8 * self.frame.h && !self.tinted(paper);
        if retry {
            outer = self.outer(paper, 1);
        }
        let noise = if outer != 0 || axis == 0 {
            outer
        } else {
            self.middle(axis == 1)
        };
        if !cleared && noise == 0 && !self.tinted(paper) {
            return None;
        }
        Some([
            f64::from(noise),
            f64::from(u8::from(outer == 0 && noise > 0)),
            f64::from(u8::from(retry)),
        ])
    }
}

fn fraction(v: f64) -> f64 {
    v.clamp(0., 1.)
}

enum Output<'a> {
    Palette(&'a mut [[f64; 9]]),
    // Title layout reads RGB directly from the source at the three indices.
    // Store only centre, span, direction, hue and full-precision confidence.
    Columns(&'a mut [[u32; 2]], &'a mut [f64]),
    // The printed brush takes only rays centred in the erased strokes.
    Brush(&'a [u8], &'a mut Vec<Stroke>),
}

pub(crate) struct Stroke {
    pub center: u32,
    pub span: u16,
    pub vertical: bool,
    pub weight: f64,
}
struct Samples<'a> {
    output: Output<'a>,
    count: usize,
}
impl Samples<'_> {
    fn push(&mut self, img: Image, start: usize, span: usize, step: usize, weight: f64) {
        let i = start + (span / 2) * step;
        let n = self.count;
        self.count += 1;
        let pixels = img.pixels;
        match &mut self.output {
            Output::Palette(rows) => {
                if let Some(dst) = rows.get_mut(n) {
                    *dst = [
                        (i % img.width) as f64,
                        (i / img.width) as f64,
                        span as f64,
                        step as f64,
                        f64::from(packed(&pixels[i])),
                        f64::from(packed(&pixels[start - 2 * step])),
                        f64::from(packed(&pixels[start + (span + 2) * step])),
                        f64::from(hue(&pixels[i])),
                        weight,
                    ];
                }
            }
            Output::Columns(rows, weights) => {
                if let Some(dst) = rows.get_mut(n) {
                    let tone = (hue(&pixels[i]) + 3) as u32;
                    let axis = u32::from(step != 1);
                    *dst = [i as u32, (span as u32) << 8 | axis << 7 | tone];
                    weights[n] = weight;
                }
            }
            Output::Brush(mask, strokes) => {
                if n < 12000 && mask[i] != 0 {
                    strokes.push(Stroke {
                        center: i as u32,
                        span: span as u16,
                        vertical: step != 1,
                        weight,
                    });
                }
            }
        }
    }
}
impl Print<'_> {
    fn agreement<const GRAY: bool>(&self, i: usize, step: usize, width: f64) -> f64 {
        let across = if step == 1 { self.img.width } else { 1 };
        let delta = |d: usize| {
            f64::from(
                self.contrast::<GRAY>(i, i + d)
                    .max(self.contrast::<GRAY>(i, i - d)),
            )
        };
        let inner = delta((width * 0.23) as usize * step);
        let spread = delta((width * 0.31) as usize * step);
        let tangent = delta(across);
        fraction(1. - inner / 65.) * fraction(1. - spread / 40.) * fraction(1. - tangent / 32.)
    }
    fn sample<const GRAY: bool>(
        &self,
        list: &mut Samples,
        start: usize,
        width: usize,
        step: usize,
        scale: f64,
    ) {
        let i = start + (width / 2) * step;
        let lo = start - 2 * step;
        let hi = start + (width + 2) * step;
        let depth = f64::from(
            self.contrast::<GRAY>(i, lo)
                .min(self.contrast::<GRAY>(i, hi)),
        );
        let split = f64::from(self.contrast::<GRAY>(lo, hi));
        if depth <= 60. || split >= depth * 0.85 {
            return;
        }
        let opposite = fraction((depth - 1.15 * split) / 90.) * fraction((depth - 40.) / 92.);
        let sharp = f64::from(
            self.contrast::<GRAY>(lo, lo + 4 * step)
                .min(self.contrast::<GRAY>(hi, hi - 4 * step)),
        );
        let length = width as f64;
        let flat = self.agreement::<GRAY>(i, step, length);
        let support = (length / 8.).min(4.).sqrt() * fraction((length - 2.) / scale);
        let weight = opposite
            * flat
            * fraction((sharp - 44.) / 115.)
            * fraction(1. - split / 110.)
            * support;
        if weight <= 0.075 {
            return;
        }
        list.push(self.img, start, width, step, weight);
    }
    // Gradient at position t compares t-1 with t+1. On a plateau retain
    // its first peak, including when the preceding peak was too narrow.
    fn line<const GRAY: bool>(
        &self,
        result: &mut Samples,
        base: usize,
        step: usize,
        gradients: &[u8],
    ) {
        let short = self.frame.w.min(self.frame.h);
        let longest = (short as f64 * 0.28) as usize;
        let mut last = 0;
        let scale = 5f64.min(0.03 * short as f64);
        for (j, p) in gradients.windows(3).enumerate() {
            if p[1] >= 40 && p[1] >= p[2] && p[1] > p[0] {
                let width = j + 1 - last;
                if last >= 2 && (3..=longest).contains(&width) {
                    self.sample::<GRAY>(result, base + last * step, width, step, scale);
                }
                last = j + 1;
            }
        }
    }
    fn paired(&self, result: &mut Samples) -> bool {
        if gray_block(self.img.pixels) {
            self.planes::<true>(result)
        } else {
            self.planes::<false>(result)
        }
    }
    fn planes<const GRAY: bool>(&self, result: &mut Samples) -> bool {
        const N: usize = 8;
        let f = self.frame;
        let w = self.img.width;
        let first = f.y * w + f.x;
        let h = f.h - 1;
        let mut scratch = vec![0u8; (f.w - 1).max(N * h)];
        let grad = &mut scratch[..f.w - 1];
        for y in 1..f.h - 1 {
            let base = first + y * w;
            let row = &self.img.pixels[base..base + f.w];
            for ((dst, a), b) in grad[1..].iter_mut().zip(row).zip(&row[2..]) {
                *dst = Self::gap::<GRAY>(a, b);
            }
            self.line::<GRAY>(result, base, 1, grad);
            if result.count > 12000 {
                return false;
            }
        }
        // Read neighbouring columns together, then emit in column order.
        // The frame is at least 24 px wide. At its last partial strip
        // re-read the preceding pixels but skip their already emitted rays.
        for x in (1..f.w - 1).step_by(N) {
            let begin = x.min(f.w - 1 - N);
            let base = first + begin;
            for y in 1..h {
                let i = base + (y - 1) * w;
                let a = &self.img.pixels[i..i + N];
                let b = &self.img.pixels[i + 2 * w..i + 2 * w + N];
                for lane in 0..N {
                    scratch[lane * h + y] = Self::gap::<GRAY>(&a[lane], &b[lane]);
                }
            }
            for lane in x - begin..N {
                let grad = &mut scratch[lane * h..(lane + 1) * h];
                grad[0] = 0;
                self.line::<GRAY>(result, base + lane, w, grad);
                if result.count > 12000 {
                    return false;
                }
            }
        }
        result.count >= 48
    }
}

/// The erased foreground establishes the original print even on uniform
/// stock. Preserve the 48..12000 evidence test on the *unfiltered* count.
pub(crate) fn printed_strokes(img: Image, mask: &[u8]) -> Option<Vec<Stroke>> {
    let frame = frame(img);
    if frame.w.min(frame.h) < 24 || mask.len() != img.pixels.len() {
        return None;
    }
    let mut strokes = Vec::new();
    let print = Print { img, frame };
    let mut samples = Samples {
        output: Output::Brush(mask, &mut strokes),
        count: 0,
    };
    print.paired(&mut samples).then_some(strokes)
}

/// The return value is the number of rows required. The host can retry
/// a small initial buffer without retaining a maximum-sized allocation.
pub fn measure(
    width: usize,
    src: &[u8],
    config: &[u8],
    header: &mut [f64],
    records: &mut [f64],
) -> Option<usize> {
    let (rows, extra) = records.as_chunks_mut::<9>();
    if !extra.is_empty() {
        return None;
    }
    scan(width, src, config, header, Output::Palette(rows))
}

/// A fixed-size column record avoids retrying the paired-edge scan and
/// constructing full palette objects just to discard the surrounding tones.
pub fn title_points(
    width: usize,
    src: &[u8],
    config: &[u8],
    records: &mut [u32],
    weights: &mut [f64],
) -> Option<usize> {
    let (rows, extra) = records.as_chunks_mut::<2>();
    if !extra.is_empty() || weights.len() != rows.len() {
        return None;
    }
    scan(
        width,
        src,
        config,
        &mut [0.; 10],
        Output::Columns(rows, weights),
    )
}

fn scan(
    width: usize,
    src: &[u8],
    config: &[u8],
    header: &mut [f64],
    output: Output<'_>,
) -> Option<usize> {
    let &[axis, subtitle, cleared] = config else {
        return None;
    };
    if axis > 2 || header.len() != 10 {
        return None;
    }
    let img = Image::new(width, src)?;
    let f = frame(img);
    if f.w.min(f.h) < 24 {
        return Some(0);
    }
    let print = Print { img, frame: f };
    let context = if cleared == 0 || matches!(output, Output::Palette(_)) {
        let (paper, _) = img.background();
        let Some(info) = print.evidence(paper, axis, subtitle != 0, cleared != 0) else {
            return Some(0);
        };
        Some((paper, info))
    } else {
        None
    };
    let mut samples = Samples { output, count: 0 };
    if !print.paired(&mut samples) {
        return Some(0);
    }
    if let Some((paper, info)) = context {
        header[..4].copy_from_slice(&[f.x, f.y, f.w, f.h].map(|v| v as f64));
        header[4..7].copy_from_slice(&paper.map(f64::from));
        header[7..].copy_from_slice(&info);
    }
    Some(samples.count)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn last_partial_strip_never_repeats_or_skips_a_column() {
        for width in 24..41 {
            let mut img = vec![255u8; 4 * width * 60];
            for y in 0..60 {
                for x in 0..width {
                    let i = 4 * (y * width + x);
                    img[i..i + 3].fill(if y % 14 < 6 { 22 } else { 241 });
                    img[i + 3] = (x + y) as u8;
                }
            }
            let src = Image::new(width, &img).unwrap();
            let mask = vec![1; src.pixels.len()];
            let strokes = printed_strokes(src, &mask).unwrap();
            let columns = strokes
                .iter()
                .map(|s| s.center as usize % width)
                .collect::<Vec<_>>();
            assert!(columns.windows(2).all(|p| p[0] <= p[1]));
            let per_column = columns.iter().take_while(|&&x| x == 1).count();
            assert!(per_column > 0);
            assert_eq!(columns.len(), (width - 2) * per_column);
            for (j, column) in columns.chunks_exact(per_column).enumerate() {
                assert!(column.iter().all(|&x| x == j + 1));
            }
        }
    }

    #[test]
    fn keeps_centered_matte_and_strong_strokes_in_plane_order() {
        let w = 128;
        let mut img = vec![255; w * w * 4];
        for y in 8..120 {
            for x in 8..120 {
                let i = 4 * (y * w + x);
                img[i..i + 3].fill(if x % 19 < 8 { 18 } else { 201 });
            }
        }
        let mut info = [0.; 10];
        let mut ray = [0.; 9];
        let count = measure(w, &img, &[0, 0, 1], &mut info, &mut ray).unwrap();
        assert!(count >= 48);
        assert_eq!(&info[..4], &[8., 8., 112., 112.]);
        let mut full = vec![0.; 9 * count];
        assert_eq!(
            measure(w, &img, &[0, 0, 1], &mut info, &mut full),
            Some(count)
        );
        assert_eq!(ray, full[..9]);
    }
}
