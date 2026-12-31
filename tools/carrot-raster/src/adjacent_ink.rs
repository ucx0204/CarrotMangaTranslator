//! Preserve ink alongside a Flux selection. Work is confined to a narrow
//! band around each edge. Source and generated pixels have different row
//! strides, and only the requested write rectangle may be blended.
use crate::{
    Rect,
    pattern::Frame,
    rgba::{Pixel, spread},
    white_halo::range,
};

struct Edit<'a> {
    src: Frame<'a>,
    generated: &'a mut [Pixel],
    constraint: Option<&'a [u8]>,
    pitch: usize,
    write: Rect,
}

impl Edit<'_> {
    fn allowed(&self, x: usize, y: usize) -> bool {
        self.constraint
            .is_none_or(|mask| mask[y * self.pitch + x] != 0)
    }
    fn at(&self, x: usize, y: usize) -> &Pixel {
        &self.generated[y * self.src.w + x]
    }
    fn contrast(&self, x: usize, y: usize, source: bool) -> u8 {
        let read = |u, v| {
            if source {
                self.src.pixel(u, v)[1]
            } else {
                self.at(u, v)[1]
            }
        };
        let center = read(x, y);
        [
            read(x - 1, y),
            read(x + 1, y),
            read(x, y - 1),
            read(x, y + 1),
        ]
        .map(|v| v.abs_diff(center))
        .into_iter()
        .max()
        .unwrap_or_default()
    }
}

#[derive(Default)]
struct Evidence {
    marks: usize,
    occupied: usize,
    samples: usize,
    dark: usize,
    inner_color: usize,
}
impl Evidence {
    fn add(&mut self, edit: &Edit<'_>, x: usize, y: usize, depth: isize, gap: u8) {
        if depth >= 16 && gap >= 80 {
            let (lo, hi) = range(edit.src.pixel(x, y));
            if hi - lo > 140 {
                self.inner_color += 1;
            }
        }
        if depth > -2 || !edit.allowed(x, y) {
            return;
        }
        self.samples += 1;
        self.dark += usize::from(range(edit.at(x, y)).1 < 144);
        if gap < 70 {
            return;
        }
        let gradient = edit.contrast(x, y, true);
        if gradient >= 26 && u16::from(gradient) > u16::from(edit.contrast(x, y, false)) + 10 {
            self.marks += 1;
        }
    }
}

fn difference(a: &Pixel, b: &Pixel) -> u8 {
    spread(a, [b[0], b[1], b[2]])
}

struct Side {
    x: usize,
    y: usize,
    vertical: bool,
    sign: isize,
    count: usize,
    stride: usize,
    outside: usize,
}

impl Side {
    fn new(
        selection: Rect,
        size: (usize, usize),
        feather: usize,
        vertical: bool,
        far: bool,
    ) -> Option<Self> {
        let x = selection.x + if vertical && far { selection.w - 1 } else { 0 };
        let y = selection.y + if !vertical && far { selection.h - 1 } else { 0 };
        let (room, count, depth) = if vertical {
            (
                if far { size.0 - x - 1 } else { x },
                selection.h,
                selection.w,
            )
        } else {
            (
                if far { size.1 - y - 1 } else { y },
                selection.w,
                selection.h,
            )
        };
        let outside = feather.min(30).min(room.saturating_sub(1));
        if outside < 8 {
            return None;
        }
        let inside = (0.23 * depth as f64).floor() as usize;
        Some(Self {
            x,
            y,
            vertical,
            sign: if far { -1 } else { 1 },
            count,
            stride: outside + inside.min(outside) + 1,
            outside,
        })
    }
    fn position(&self, t: usize, i: usize) -> (usize, usize) {
        let v = (i as isize - self.outside as isize) * self.sign;
        if self.vertical {
            (self.x.wrapping_add_signed(v), self.y + t)
        } else {
            (self.x + t, self.y.wrapping_add_signed(v))
        }
    }
    fn crossing(&self, edit: &Edit<'_>, weights: &[f32]) -> bool {
        let start = self.outside - 3;
        let end = (self.stride - 1).min(self.outside + 20);
        let mut lines = 0;
        for t in 0..self.count {
            let (x, y) = self.position(t, start);
            let p = edit.src.pixel(x, y);
            if (start..=end).all(|i| {
                let (u, v) = self.position(t, i);
                weights[t * self.stride + i] >= 82. && difference(p, edit.src.pixel(u, v)) <= 22
            }) {
                lines += 1;
                if lines >= 2 {
                    return true;
                }
            }
        }
        false
    }

    fn sample(&self, edit: &Edit<'_>, weight: &mut [f32], alpha: &mut [f32]) -> Option<Evidence> {
        let mut marks = Evidence::default();
        for t in 0..self.count {
            let before = marks.marks;
            let mut total = 0.;
            let start = t * self.stride;
            for i in 0..self.stride {
                let (x, y) = self.position(t, i);
                let d = difference(edit.src.pixel(x, y), edit.at(x, y));
                let depth = i as isize - self.outside as isize;
                if t != 0 && t + 1 < self.count {
                    marks.add(edit, x, y, depth, d);
                }
                weight[start + i] = (1. + f64::from(d).powi(2) / 100.) as f32;
                alpha[start + i] = total as f32;
                total += 1. / (f64::from(weight[start + i]) * (1. + (depth as f64 / 3.).powi(2)));
            }
            marks.occupied += usize::from(marks.marks > before);
            let sum = alpha[start + self.stride - 1];
            for a in &mut alpha[start..start + self.stride] {
                *a /= sum;
            }
        }
        (marks.marks >= 100 && marks.occupied >= 20 && !self.crossing(edit, weight))
            .then_some(marks)
    }

    fn anchor(&self, edit: &Edit<'_>, evidence: Evidence, w: &mut [f32], a: &mut [f32]) {
        let s = self.stride;
        let o = self.outside;
        if edit.constraint.is_some() || s - o < 20 {
            return;
        }
        let mut hues = vec![0u8; w.len()];
        let mut outer = [0usize; 8];
        let mut inner = [0usize; 8];
        for (j, &k) in w.iter().enumerate() {
            if k < 37. {
                continue;
            }
            let i = j % s;
            let (x, y) = self.position(j / s, i);
            let h = hue(edit.src.pixel(x, y));
            if h == 0 || h == hue(edit.at(x, y)) {
                continue;
            }
            hues[j] = h as u8;
            if i + 2 <= o {
                outer[h] += 1
            }
            if i >= o + 16 {
                inner[h] += 1
            }
        }
        // Fix the selected colours first. An adjoining caption must not restore
        // an overlapping pixel that was already pinned to the generated artwork.
        let mut selection = [false; 8];
        for h in 2..8 {
            selection[h] = inner[h] >= 48.max(3 * outer[h]);
        }
        for t in 0..self.count {
            for i in o - 10..s {
                let j = t * s + i;
                let ink = selection[hues[j] as usize];
                let (x, y) = self.position(t, i);
                let paper = range(edit.at(x, y)).0 >= 225;
                if (ink && i >= o) || (paper && (ink || (i >= o + 16 && w[j] >= 14.))) {
                    a[j] = 1.;
                    w[j] = -w[j];
                }
            }
        }
        if (evidence.dark as f64) < evidence.samples as f64 * 0.6
            || evidence.inner_color * 2 < self.count
        {
            outer[1] = 0;
        }
        for h in 1..8 {
            if outer[h] >= 48.max(self.count.div_ceil(2)) && inner[h] * 5 <= outer[h] {
                self.caption(&hues, h as u8, w, a);
            }
        }
    }
    fn caption(&self, hues: &[u8], h: u8, w: &mut [f32], a: &mut [f32]) {
        let s = self.stride;
        let o = self.outside;
        let mut sum = vec![0usize; self.count + 1];
        for (t, row) in hues.chunks_exact(s).enumerate() {
            sum[t + 1] = sum[t] + row[..o - 1].iter().filter(|&&k| k == h).count();
        }
        for t in 0..self.count {
            if sum[self.count.min(t + 24)] - sum[t.saturating_sub(23)] < 6 {
                continue;
            }
            for i in o - 16..=o + 16 {
                if hues[t * s + i] != h {
                    continue;
                }
                for u in t.saturating_sub(2)..self.count.min(t + 3) {
                    for j in u * s + i - 2..u * s + (i + 3).min(s) {
                        if w[j] > 0. {
                            a[j] = 0.;
                            w[j] = -w[j];
                        }
                    }
                }
            }
        }
    }
    fn blend(&self, edit: &mut Edit<'_>, alpha: &[f32]) {
        for y in edit.write.rows() {
            for x in edit.write.x..edit.write.x + edit.write.w {
                let (along, cross) = if self.vertical {
                    (y.saturating_sub(self.y), x as isize - self.x as isize)
                } else {
                    (x.saturating_sub(self.x), y as isize - self.y as isize)
                };
                let depth = self.outside as isize + self.sign * cross;
                if depth >= self.stride as isize {
                    continue;
                }
                let a = if depth < 0 {
                    0.
                } else {
                    let j = along.min(self.count - 1) * self.stride + depth as usize;
                    ((f64::from(alpha[j]) - 0.13) / 0.74).clamp(0., 1.)
                };
                if a == 1. || !edit.allowed(x, y) {
                    continue;
                }
                let p = edit.src.pixel(x, y);
                let q = &mut edit.generated[y * edit.src.w + x];
                for k in 0..3 {
                    q[k] = (a * f64::from(q[k]) + (1. - a) * f64::from(p[k])).round() as u8;
                }
            }
        }
    }
}

fn hue(p: &Pixel) -> usize {
    let (lo, hi) = range(p);
    if lo >= 220 {
        1
    } else if hi - lo < 60 {
        0
    } else {
        2 + crate::colour_print::hue_index(p[0], p[1], p[2], 1)
    }
}

// Match the original alternating Gauss-Seidel sweeps. Negative weights
// hold an anchor fixed but conduct through to the next cell.
fn diffuse(w: &[f32], a: &mut [f32], s: usize) {
    for pass in 0..24 {
        for t in 0..a.len() {
            let j = if pass % 2 == 1 { t } else { a.len() - 1 - t };
            if j % s == 0 || j % s == s - 1 || w[j] <= 0. {
                continue;
            }
            let k = f64::from(w[j]);
            let mut total = 0.;
            let mut value = 0.;
            let n = a.len();
            let mut include = |i: usize| {
                let b = f64::from(w[i].abs());
                let c = 2. * k * b / (k + b);
                total += c;
                value += c * f64::from(a[i]);
            };
            include(j - 1);
            include(j + 1);
            if j >= s {
                include(j - s);
            }
            if j + s < n {
                include(j + s);
            }
            a[j] = (value / total) as f32;
        }
    }
}

pub fn protect(
    pitch: usize,
    src: &[u8],
    constraint: &[u8],
    params: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let &[w, h, feather, limited, ..] = params else {
        return None;
    };
    let (w, h, f) = (w as usize, h as usize, feather as usize);
    if params.len() != 12 || w.max(h).max(pitch) > 65535 || !(16..=48).contains(&f) || limited > 1 {
        return None;
    }
    let b = Rect::read(&params[4..])?;
    let write = Rect::read(&params[8..])?;
    let length = b.w.max(b.h);
    if !b.inside(w, h)
        || !write.inside(w, h)
        || b.w.min(b.h) < 48
        || length > 1536
        || b.w * b.h > 850000
        || w * h > 16 << 20
    {
        return None;
    }
    let frame = Frame::view(src, pitch, w, w * h)?;
    let (generated, tail) = out.as_chunks_mut::<4>();
    if generated.len() != w * h
        || !tail.is_empty()
        || (limited == 1 && constraint.len() != src.len() / 4)
    {
        return None;
    }
    if frame
        .lines()
        .flatten()
        .zip(generated.iter())
        .any(|(p, q)| p[3] != 255 || q[3] != 255)
    {
        return Some(0);
    }
    let mut edit = Edit {
        src: frame,
        generated,
        constraint: (limited == 1).then_some(constraint),
        pitch,
        write,
    };
    let size = length * (2 * f.min(30) + 1);
    let mut weights = vec![0.; size];
    let mut alpha = vec![0.; size];
    // Each side reads the previous side's edits at the corners.
    for (vertical, far) in [(false, false), (false, true), (true, false), (true, true)] {
        let Some(side) = Side::new(b, (w, h), f, vertical, far) else {
            continue;
        };
        let n = side.count * side.stride;
        let a = &mut alpha[..n];
        let k = &mut weights[..n];
        if let Some(evidence) = side.sample(&edit, k, a) {
            side.anchor(&edit, evidence, k, a);
            diffuse(k, a, side.stride);
            side.blend(&mut edit, a);
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_windows_do_not_write() {
        let mut params = [96, 96, 24, 1, 24, 24, 48, 48, 0, 0, 96, 96];
        let page = vec![255; 4 * 100 * 96];
        let src = &page[0..4 * (95 * 100 + 96)];
        let mut out = vec![7; 96 * 96 * 4];
        assert_eq!(protect(100, src, &[], &params, &mut out), None);
        params[3] = 0;
        params[10] += 1;
        assert_eq!(protect(100, src, src, &params, &mut out), None);
        params[10] -= 1;
        assert_eq!(protect(100, src, src, &params, &mut out), Some(0));
        assert!(out.iter().all(|&v| v == 7));
    }
}
