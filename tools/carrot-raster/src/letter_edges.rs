//! Pair opposite edges of original lettering. The low-contrast background
//! samples are read directly from the PNG; only selected stroke samples
//! cross the boundary to the palette and layout stages.
use crate::{
    Rect,
    rgba::{Image, Pixel, Rgb, percentile, spread},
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
    paper: Rgb,
}
impl Print<'_> {
    fn contrast(&self, i: usize, j: usize) -> u8 {
        spread(&self.img.pixels[i], rgb(&self.img.pixels[j]))
    }
    fn index(&self, x: usize, y: usize) -> usize {
        (self.frame.y + y) * self.img.width + self.frame.x + x
    }
    fn gradient(&self, i: usize) -> u8 {
        self.contrast(i, i - 1)
            .max(self.contrast(i, i - self.img.width))
    }
    fn outer(&self, stride: usize) -> u8 {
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
                let delta = spread(&self.img.pixels[i], self.paper);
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
    fn tinted(&self) -> bool {
        let f = self.frame;
        if self.paper.iter().any(|&v| v < 170) || f.w.max(f.h) < 2 * f.w.min(f.h) {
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

    fn evidence(&self, axis: u8, subtitle: bool, cleared: bool) -> Option<[f64; 3]> {
        let mut outer = self.outer(2);
        let retry = outer == 0 && subtitle && self.frame.w >= 8 * self.frame.h && !self.tinted();
        if retry {
            outer = self.outer(1);
        }
        let noise = if outer != 0 || axis == 0 {
            outer
        } else {
            self.middle(axis == 1)
        };
        if !cleared && noise == 0 && !self.tinted() {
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

struct Samples<'a> {
    rows: &'a mut [[f64; 9]],
    count: usize,
}
impl Samples<'_> {
    fn push(&mut self, sample: [f64; 9]) {
        if let Some(dst) = self.rows.get_mut(self.count) {
            *dst = sample;
        }
        self.count += 1;
    }
}
impl Print<'_> {
    fn agreement(&self, i: usize, step: usize, width: f64) -> f64 {
        let across = if step == 1 { self.img.width } else { 1 };
        let delta = |d: usize| f64::from(self.contrast(i, i + d).max(self.contrast(i, i - d)));
        let inner = delta((width * 0.23) as usize * step);
        let spread = delta((width * 0.31) as usize * step);
        let tangent = delta(across);
        fraction(1. - inner / 65.) * fraction(1. - spread / 40.) * fraction(1. - tangent / 32.)
    }
    fn sample(&self, list: &mut Samples, start: usize, width: usize, step: usize, scale: f64) {
        let i = start + (width / 2) * step;
        let lo = start - 2 * step;
        let hi = start + (width + 2) * step;
        let depth = f64::from(self.contrast(i, lo).min(self.contrast(i, hi)));
        let split = f64::from(self.contrast(lo, hi));
        if depth <= 60. || split >= depth * 0.85 {
            return;
        }
        let opposite = fraction((depth - 1.15 * split) / 90.) * fraction((depth - 40.) / 92.);
        let sharp = f64::from(
            self.contrast(lo, lo + 4 * step)
                .min(self.contrast(hi, hi - 4 * step)),
        );
        let width = width as f64;
        let flat = self.agreement(i, step, width);
        let support = (width / 8.).min(4.).sqrt() * fraction((width - 2.) / scale);
        let weight = opposite
            * flat
            * fraction((sharp - 44.) / 115.)
            * fraction(1. - split / 110.)
            * support;
        if weight <= 0.075 {
            return;
        }
        let p = self.img.pixels;
        list.push([
            (i % self.img.width) as f64,
            (i / self.img.width) as f64,
            width,
            step as f64,
            f64::from(packed(&p[i])),
            f64::from(packed(&p[lo])),
            f64::from(packed(&p[hi])),
            f64::from(hue(&p[i])),
            weight,
        ]);
    }
    fn line(&self, result: &mut Samples, base: usize, len: usize, step: usize, short: usize) {
        let mut peak = self.contrast(base, base + 2 * step);
        let mut previous = 0;
        let mut last = 0;
        let scale = 5f64.min(0.03 * short as f64);
        for t in 2..len - 1 {
            let pos = base + t * step;
            let next = self.contrast(pos - step, pos + step);
            if peak >= 40 && peak >= next && peak > previous {
                let width = t - 1 - last;
                if last >= 2 && width >= 3 && width as f64 <= short as f64 * 0.28 {
                    self.sample(result, base + last * step, width, step, scale);
                }
                last = t - 1;
            }
            previous = peak;
            peak = next;
        }
    }
    fn paired(&self, result: &mut Samples) -> bool {
        let f = self.frame;
        let w = self.img.width;
        let first = f.y * w + f.x;
        let short = f.w.min(f.h);
        for (step, across, count, len) in [(1, w, f.h, f.w), (w, 1, f.w, f.h)] {
            for line in 1..count - 1 {
                self.line(result, first + line * across, len, step, short);
                if result.count > 12000 {
                    return false;
                }
            }
        }
        result.count >= 48
    }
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
    let &[axis, subtitle, cleared] = config else {
        return None;
    };
    let (rows, extra) = records.as_chunks_mut::<9>();
    if axis > 2 || header.len() != 10 || !extra.is_empty() {
        return None;
    }
    let img = Image::new(width, src)?;
    let f = frame(img);
    if f.w.min(f.h) < 24 {
        return Some(0);
    }
    let (paper, _) = img.background();
    let print = Print {
        img,
        frame: f,
        paper,
    };
    let Some(info) = print.evidence(axis, subtitle != 0, cleared != 0) else {
        return Some(0);
    };
    let mut samples = Samples { rows, count: 0 };
    if !print.paired(&mut samples) {
        return Some(0);
    }
    header[..4].copy_from_slice(&[f.x, f.y, f.w, f.h].map(|v| v as f64));
    header[4..7].copy_from_slice(&paper.map(f64::from));
    header[7..].copy_from_slice(&info);
    Some(samples.count)
}

#[cfg(test)]
mod tests {
    use super::*;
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
