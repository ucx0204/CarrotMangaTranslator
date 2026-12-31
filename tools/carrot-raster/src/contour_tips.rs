//! Locate isolated pen ends along both axes. Only 14 scanlines on either
//! side can affect a fit. A rolling window avoids retaining a forest of
//! short run objects for a large page of screentone.
use crate::{Rect, font_ink::median, ownership::length, rgba::Image};

const REACH: usize = 14;
const HISTORY: usize = REACH * 2 + 1;
const LIMIT: usize = 48;
const FIELDS: usize = 9;

#[derive(Clone, Copy, Default)]
struct Run {
    center: f64,
    ink: f64,
    dark: u8,
}

struct Section {
    horizontal: bool,
    frame: Rect,
    near: Rect,
    tips: u32,
}

impl Section {
    fn sample(&self, page: Image<'_>, t: usize, row: &mut Vec<Run>) {
        row.clear();
        let (length, start, step) = if self.horizontal {
            (
                self.frame.h,
                self.frame.x + t + self.frame.y * page.width,
                page.width,
            )
        } else {
            (
                self.frame.w,
                self.frame.x + (self.frame.y + t) * page.width,
                1,
            )
        };
        let pixels = &page.pixels[start..=start + step * (length - 1)];
        let shade = |i: usize| pixels[step * i][1];
        let mut p = 0;
        while p < length {
            if shade(p) >= 180 {
                p += 1;
                continue;
            }
            let left = p;
            p += 1;
            while p < length && shade(p) < 180 {
                p += 1
            }
            if left <= 1 || p >= length - 1 || p - left > 10 {
                continue;
            }
            let (mut ink, mut weighted, mut dark) = (0., 0., 255);
            for i in left - 1..=p {
                let v = shade(i);
                let mass = f64::from(255 - v) / 255.;
                ink += mass;
                weighted += i as f64 * mass;
                dark = dark.min(v);
            }
            if dark <= 127 && (0.72..=8.2).contains(&ink) {
                row.push(Run {
                    center: weighted / ink,
                    ink,
                    dark,
                });
            }
        }
    }

    fn point(&self, t: usize, run: Run) -> Option<[f64; 2]> {
        let (u, v) = if self.horizontal {
            (t as f64, run.center)
        } else {
            (run.center, t as f64)
        };
        let x = self.frame.x as f64 + u;
        let y = self.frame.y as f64 + v;
        (x >= self.near.x as f64
            && x < (self.near.x + self.near.w) as f64
            && y >= self.near.y as f64
            && y < (self.near.y + self.near.h) as f64)
            .then_some([x, y])
    }

    fn scan(&self, page: Image<'_>, out: &mut [f64]) -> Option<usize> {
        let (lines, start, low, high) = if self.horizontal {
            (
                self.frame.w,
                self.frame.x,
                self.near.x,
                self.near.x + self.near.w,
            )
        } else {
            (
                self.frame.h,
                self.frame.y,
                self.near.y,
                self.near.y + self.near.h,
            )
        };
        if lines < 10 {
            return Some(0);
        }
        let mut window = Window {
            lines,
            rows: std::array::from_fn(|_| Vec::new()),
        };
        // A head outside near is never emitted. Only the preceding REACH
        // lines can still affect a chain that starts inside it. Retain
        // global line indices for both directions and the history ring.
        let first = low.saturating_sub(start).max(1);
        let end = high.saturating_sub(start).min(lines - 1);
        let (mut next, mut count) = (first.saturating_sub(REACH), 0);
        for t in first..end {
            while next < lines && next <= t + REACH {
                self.sample(page, next, &mut window.rows[next % HISTORY]);
                next += 1;
            }
            for &run in window.at(t) {
                let Some(point) = self.point(t, run) else {
                    continue;
                };
                for step in [1, -1] {
                    let Some(chain) = window.follow(t, run, step) else {
                        continue;
                    };
                    let Some(end) = Tip::fit(chain.runs(), step, self.horizontal, self.tips) else {
                        continue;
                    };
                    if count == LIMIT {
                        return Some(0);
                    }
                    let start = count * FIELDS;
                    end.write(point, out.get_mut(start..start + FIELDS)?);
                    count += 1;
                }
            }
        }
        Some(count)
    }
}

struct Window {
    lines: usize,
    rows: [Vec<Run>; HISTORY],
}

struct Chain {
    values: [Run; REACH + 1],
    len: usize,
}
impl Chain {
    fn runs(&self) -> &[Run] {
        &self.values[..self.len]
    }
}

impl Window {
    fn at(&self, t: usize) -> &[Run] {
        &self.rows[t % HISTORY]
    }

    fn follow(&self, t: usize, head: Run, step: isize) -> Option<Chain> {
        let forward = self.at(t.checked_add_signed(step)?);
        if forward.iter().any(|r| (r.center - head.center).abs() < 2.2) {
            return None;
        }
        let mut chain = Chain {
            values: [head; REACH + 1],
            len: 1,
        };
        let mut previous = head.center;
        let mut slope = 0.;
        for i in 1..=REACH {
            let Some(line) = t.checked_add_signed(-(i as isize) * step) else {
                break;
            };
            if line >= self.lines {
                break;
            }
            let limit = if i > 1 { 1.75 } else { 2.55 };
            let mut matches = self
                .at(line)
                .iter()
                .filter(|r| (r.center - previous - slope).abs() < limit);
            let Some(&next) = matches.next() else { break };
            if matches.next().is_some() || (next.center - previous).abs() > 2.5 {
                break;
            }
            chain.values[i] = next;
            chain.len += 1;
            previous = next.center;
            slope = (previous - head.center) / i as f64;
        }
        (chain.len >= 9).then_some(chain)
    }
}

struct Tip {
    dx: f64,
    dy: f64,
    noise: f64,
    width: f64,
    shade: f64,
    length: usize,
    turned: bool,
}

impl Tip {
    fn tangent(chain: &[Run], step: isize, horizontal: bool) -> Option<Self> {
        let mut scratch = [0.; REACH + 1];
        let data = &mut scratch[..chain.len()];
        for (dst, run) in data.iter_mut().zip(chain) {
            *dst = run.ink
        }
        let mass = median(data);
        if chain
            .iter()
            .filter(|v| (v.ink - mass).abs() > mass * 0.38)
            .count()
            > 4
        {
            return None;
        }
        let n = chain.len() as f64;
        let middle = (n - 1.) / 2.;
        let (mut a, mut b, mut c) = (0., 0., 0.);
        for (i, v) in chain.iter().enumerate() {
            let t = i as f64 - middle;
            a += t * v.center;
            b += t * t;
            c += v.center;
        }
        let slope = a / b;
        let intercept = c / n - slope * middle;
        let mut noise = 0.;
        for (i, v) in chain.iter().enumerate() {
            let residual = v.center - intercept - i as f64 * slope;
            noise += residual * residual;
        }
        noise /= n;
        if noise > 0.32 {
            return None;
        }
        let scale = length(1., slope);
        let step = step as f64;
        for (dst, run) in data.iter_mut().zip(chain) {
            *dst = run.dark as f64
        }
        Some(Self {
            dx: if horizontal { step } else { -slope } / scale,
            dy: if horizontal { -slope } else { step } / scale,
            noise,
            width: mass / scale,
            shade: median(data),
            length: chain.len(),
            turned: false,
        })
    }

    fn fit(chain: &[Run], step: isize, horizontal: bool, mode: u32) -> Option<Self> {
        let fit = |samples: &[Run]| Self::tangent(samples, step, horizontal);
        if let Some(tip) = fit(chain) {
            return Some(tip);
        }
        if mode == 2 {
            return fit(&chain[..10.min(chain.len())]);
        }
        if mode != 1 || chain.len() < 14 {
            return None;
        }
        let mut head = fit(&chain[..7])?;
        let tail = fit(&chain[7..])?;
        if head.noise.max(tail.noise) > 0.11 {
            return None;
        }
        let dot = head.dx * tail.dx + head.dy * tail.dy;
        if !(0.23..=0.82).contains(&dot) || (head.width - tail.width).abs() > 0.28 * head.width {
            return None;
        }
        head.length = chain.len();
        head.turned = true;
        Some(head)
    }

    fn write(&self, [x, y]: [f64; 2], out: &mut [f64]) {
        out.copy_from_slice(&[
            x,
            y,
            self.dx,
            self.dy,
            self.noise,
            self.width,
            self.shade,
            self.length as f64,
            f64::from(self.turned),
        ]);
    }
}

/// Preserve the original order: vertical fits first followed by horizontal
/// fits, increasing line index and positive direction first at each head.
/// Suppress crowded axes independently, even when the other axis is useful.
pub fn contour_tips(width: usize, image: &[u8], words: &[u32], out: &mut [f64]) -> Option<usize> {
    let page = Image::new(width, image)?;
    let frame = Rect::read(words)?;
    let near = Rect::read(words.get(4..)?)?;
    if words.len() != 9
        || words[8] > 2
        || !frame.inside(width, page.height)
        || !near.inside(width, page.height)
        || frame.pixels()? > 4 * 1024 * 1024
        || out.len() < 2 * LIMIT * FIELDS
    {
        return None;
    }
    let mut section = Section {
        horizontal: false,
        frame,
        near,
        tips: words[8],
    };
    let first = section.scan(page, out)?;
    section.horizontal = true;
    Some(first + section.scan(page, &mut out[first * FIELDS..])?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_pixel_windows_keep_both_directions_and_all_fourteen_support_lines() {
        const W: usize = 96;
        for horizontal in [false, true] {
            let mut image = vec![255; W * W * 4];
            let point = |t| if horizontal { (t, 41) } else { (41, t) };
            for t in 24..=73 {
                let (x, y) = point(t);
                let i = (y * W + x) * 4;
                image[i..i + 3].fill(0);
            }
            let mut out = [0.; 2 * LIMIT * FIELDS];
            for t in [24, 25, 72, 73, 91] {
                let (x, y) = point(t);
                let words = [8, 7, 76, 78, x as u32, y as u32, 1, 1, 0];
                let endpoint = t == 24 || t == 73;
                assert_eq!(
                    contour_tips(W, &image, &words, &mut out),
                    Some(usize::from(endpoint))
                );
                if endpoint {
                    assert_eq!(out[..2], [x as f64, y as f64]);
                    assert_eq!(out[7], (REACH + 1) as f64);
                }
            }
        }
    }
}
