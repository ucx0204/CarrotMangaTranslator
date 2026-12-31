//! Restore projected marks outside a shaded panel. Two corners of the same
//! panel have to agree before a single generated pixel can be replaced.
use crate::{
    Rect,
    masks::distances,
    ownership::length,
    rgba::{Image, Pixel},
};

type Pair = (i32, i32);
fn sorted(a: i32, b: i32) -> Pair {
    (a.min(b), a.max(b))
}

#[derive(Clone, Copy)]
struct Corner {
    x: i32,
    y: i32,
    side: i32,
    down: i32,
}
impl Corner {
    fn point(self, u: i32, v: i32) -> Pair {
        (self.x + self.side * u, self.y + self.down * v)
    }
}

struct Witness {
    u: i32,
    v: i32,
    level: f64,
    weight: f64,
}

#[derive(Clone, Copy)]
struct Post {
    x: i32,
    dy: i32,
    score: f64,
}
impl Post {
    fn mirror(self, c: Corner, u: i32, v: i32) -> Pair {
        (self.x - c.side * u, c.y + self.dy + c.down * v)
    }
}

struct Panel<'a> {
    page: Image<'a>,
    crop: Rect,
    selected: &'a [u8],
    distance: Vec<f32>,
}

impl Panel<'_> {
    fn selection(&self) -> Option<Rect> {
        let r = self.crop;
        let (mut left, mut top, mut right, mut bottom) = (r.w, r.h, 0, 0);
        let (mut count, mut colored) = (0, 0);
        for (y, row) in self.selected.chunks_exact(r.w).enumerate() {
            let start = (r.y + y) * self.page.width + r.x;
            for (x, &on) in row.iter().enumerate() {
                if on == 0 {
                    continue;
                }
                left = left.min(x);
                right = right.max(x);
                top = top.min(y);
                bottom = bottom.max(y);
                // Neither span can ever shrink as we add witnesses.
                if right - left > 307 || bottom - top > 307 {
                    return None;
                }
                let [a, b, c, _] = self.page.pixels[start + x];
                colored += i32::from(a.max(b).max(c) - a.min(b).min(c) > 10);
                count += 1;
            }
        }
        if count < 70 || colored * 40 > count || (right - left).min(bottom - top) < 19 {
            return None;
        }
        Some(Rect {
            x: r.x + left,
            y: r.y + top,
            w: right - left + 1,
            h: bottom - top + 1,
        })
    }

    fn index(&self, (x, y): Pair, pad: i32) -> Option<usize> {
        (x >= pad
            && y >= pad
            && x < self.page.width as i32 - pad
            && y < self.page.height as i32 - pad)
            .then(|| y as usize * self.page.width + x as usize)
    }

    fn local(&self, (x, y): Pair) -> Option<usize> {
        let dx = (x - self.crop.x as i32) as usize;
        let dy = (y - self.crop.y as i32) as usize;
        (dx < self.crop.w && dy < self.crop.h).then(|| dy * self.crop.w + dx)
    }

    fn clearance(&self, point: Pair) -> f32 {
        self.local(point)
            .map_or(f32::INFINITY, |i| self.distance[i])
    }

    // Rail detection is the common rejection path. The open radius-three
    // chamfer ball is exactly a clipped five by five square. Check it only
    // for plausible pen pixels, before allocating a distance field.
    fn near_ink(&self, point: Pair) -> bool {
        let Some(i) = self.local(point) else {
            return false;
        };
        if !self.distance.is_empty() {
            return self.distance[i] < 3.;
        }
        let r = self.crop;
        let (u, v) = (i % r.w, i / r.w);
        let x = u.saturating_sub(2)..r.w.min(u + 3);
        (v.saturating_sub(2)..r.h.min(v + 3)).any(|y| {
            self.selected[y * r.w + x.start..y * r.w + x.end]
                .iter()
                .any(|&v| v != 0)
        })
    }

    fn smooth(&self, i: usize) -> f64 {
        let w = self.page.width;
        let level = |k: usize| u16::from(self.page.pixels[k][1]);
        f64::from(4 * level(i) + level(i + 1) + level(i - 1) + level(i + w) + level(i - w)) / 8.
    }

    fn is_pen(&self, i: usize, step: i32) -> bool {
        let tone = |n: i32| i32::from(self.page.pixels[(i as i32 + n * step) as usize][1]);
        let pen = 2 * tone(0);
        if pen >= 386 {
            return false;
        }
        let inner = tone(-4) + tone(-7);
        if inner <= 128 || inner >= 426 || pen >= inner - 40 {
            return false;
        }
        let outer = tone(4) + tone(7);
        outer > inner + 48 && outer > 332 && pen < outer - 72
    }

    fn rails(
        &self,
        across: Pair,
        along: Pair,
        sign: i32,
        horizontal: bool,
        minimum: i32,
        limit: usize,
    ) -> Vec<i32> {
        let (w, h) = (self.page.width as i32, self.page.height as i32);
        let (span, extent, step) = if horizontal {
            (h, w, w * sign)
        } else {
            (w, h, sign)
        };
        let (lo, hi) = (2.max(along.0), (extent - 3).min(along.1));
        if hi - lo < 2 * (minimum - 1) {
            return Vec::new();
        }
        let mut candidates = Vec::new();
        for pos in 9.max(across.0)..=(span - 10).min(across.1) {
            let mut count = 0;
            for t in (lo..=hi).step_by(2) {
                let (x, y) = if horizontal { (t, pos) } else { (pos, t) };
                if self.is_pen((y * w + x) as usize, step) && !self.near_ink((x, y)) {
                    count += 1;
                }
            }
            if count >= minimum {
                candidates.push((-count, pos));
            }
        }
        // Earlier coordinates win ties, just like the stable source sort.
        candidates.sort_unstable();
        let mut peaks: Vec<i32> = Vec::new();
        for (_, pos) in candidates {
            if peaks.iter().all(|&v| v.abs_diff(pos) > 4) {
                peaks.push(pos);
                if peaks.len() == limit {
                    break;
                }
            }
        }
        peaks
    }

    fn witnesses(&self, c: Corner) -> Option<Vec<Witness>> {
        let mut counts = [0, 0, 0];
        let mut points = Vec::new();
        let w = self.page.width;
        for v in (-4..96).step_by(2) {
            for u in (-45..=15).step_by(2) {
                if v >= 21 && !(-10..=9).contains(&u) {
                    continue;
                }
                let point = c.point(u, v);
                let Some(i) = self.index(point, 3) else {
                    continue;
                };
                if self.clearance(point) < 3.5 {
                    continue;
                }
                let grad = length(
                    self.smooth(i + 1) - self.smooth(i - 1),
                    self.smooth(i + w) - self.smooth(i - w),
                ) * 0.5;
                if grad < 8. {
                    continue;
                }
                counts[0] += i32::from(v < 6 && u < -18);
                counts[1] += i32::from((2..21).contains(&v) && u > -36 && u < 0);
                counts[2] += i32::from(v >= 21 && u.abs() < 10);
                points.push(Witness {
                    u,
                    v,
                    level: self.smooth(i),
                    weight: (grad / 22.).min(2.),
                });
            }
        }
        (points.len() >= 36 && counts.iter().all(|&n| n >= 4)).then_some(points)
    }

    fn error(&self, c: Corner, pts: &[Witness], post: Post) -> f64 {
        let mut sum = [0.; 2];
        let mut mass = [0.; 2];
        for p in pts {
            let pt = post.mirror(c, p.u, p.v);
            let Some(i) = self.index(pt, 2) else {
                continue;
            };
            if self.clearance(pt) < 3. {
                continue;
            }
            let group = usize::from(p.v >= 18);
            sum[group] += (p.level - self.smooth(i)).abs().min(70.) * p.weight;
            mass[group] += p.weight;
        }
        if mass[0] <= 14. || mass[1] <= 14. {
            return f64::INFINITY;
        }
        let errors = [sum[0] / mass[0], sum[1] / mass[1]];
        if errors[0].max(errors[1]) < 38. {
            errors[0] + errors[1]
        } else {
            f64::INFINITY
        }
    }

    fn opposite(&self, c: Corner) -> Option<Post> {
        let points = self.witnesses(c)?;
        let estimates = self.rails(
            sorted(c.x - 100 * c.side, c.x - 1300 * c.side),
            sorted(c.y + 36 * c.down, c.y + 150 * c.down),
            -c.side,
            false,
            15,
            12,
        );
        let mut matches = Vec::new();
        for at in estimates {
            let mut best = Post {
                x: at,
                dy: 0,
                score: f64::INFINITY,
            };
            for x in at - 2..=at + 2 {
                for dy in -4..=4 {
                    let post = Post { x, dy, score: 0. };
                    let score = self.error(c, &points, post);
                    if score < best.score {
                        best = Post { score, ..post };
                    }
                }
            }
            if best.score.is_finite() {
                matches.push(best);
            }
        }
        matches.sort_by(|a, b| a.score.total_cmp(&b.score));
        let best = *matches.first()?;
        (best.score <= 56. && matches.get(1).is_none_or(|m| m.score >= best.score + 4.))
            .then_some(best)
    }

    fn exterior_error(&self, c: Corner, post: Post, offset: i32) -> f64 {
        let (mut cost, mut n, mut shadow) = (0., 0, 0);
        for v in (54..=149).step_by(3) {
            for u in 3..26 {
                let src = c.point(u, v);
                let Some(i) = self.index(src, 2) else {
                    continue;
                };
                let Some(j) = self.index(post.mirror(c, u + offset, v), 2) else {
                    continue;
                };
                if self.clearance(src) < 5. {
                    continue;
                }
                let a = self.smooth(i);
                let b = self.smooth(j);
                if a < 178. || b < 167. {
                    continue;
                }
                cost += (a - b).abs().min(34.);
                shadow += i32::from(a < 235. && b < 235.);
                n += 1;
            }
        }
        if n >= 65 && shadow >= 14 {
            cost / f64::from(n) + 0.12 * f64::from(offset.abs())
        } else {
            f64::INFINITY
        }
    }

    fn visit_wall(
        &self,
        c: Corner,
        post: Post,
        offset: i32,
        range: [i32; 4],
        mut visit: impl FnMut(i32, i32, usize, Pixel, Pixel, f32),
    ) {
        let [left, top, right, bottom] = range;
        for v in top..=bottom {
            for u in left..=right {
                let src = c.point(u, v);
                let Some(local) = self.local(src) else {
                    continue;
                };
                let clear = self.distance[local];
                if clear > 12. {
                    continue;
                }
                let Some(i) = self.index(src, 2) else {
                    continue;
                };
                let Some(j) = self.index(post.mirror(c, u + offset, v), 2) else {
                    continue;
                };
                let a = self.page.pixels[i];
                let b = self.page.pixels[j];
                if a[3] == 255 && b[3] == 255 && self.smooth(j) >= 180. {
                    visit(u, v, local, a, b, clear);
                }
            }
        }
    }

    fn repair(&self, c: Corner, generated: &mut [Pixel]) -> bool {
        let Some(post) = self.opposite(c) else {
            return false;
        };
        let mut cost = 12.;
        let mut offset = 0;
        for step in -3..=3 {
            let error = self.exterior_error(c, post, step);
            if error < cost {
                cost = error;
                offset = step;
            }
        }
        if cost >= 12. {
            return false;
        }
        // Accumulate a box first. Revisit only confirmed pixels, avoiding a
        // per-pixel list and keeping every failed candidate side-effect free.
        let (mut votes, mut left, mut top, mut right, mut bottom) = (0, 46, 151, 0, 0);
        self.visit_wall(c, post, offset, [2, 0, 45, 150], |u, v, i, a, b, clear| {
            if clear > 0. && a[1] > 234 && b[1] > 218 && generated[i][1] < a[1].min(b[1]) - 31 {
                votes += 1;
                left = left.min(u);
                top = top.min(v);
                right = right.max(u);
                bottom = bottom.max(v);
            }
        });
        if votes < 10 || right - left < 6 || bottom - top < 6 {
            return false;
        }
        let bounds = [
            2.max(left - 12),
            0.max(top - 12),
            45.min(right + 12),
            150.min(bottom + 12),
        ];
        self.visit_wall(c, post, offset, bounds, |u, v, i, a, b, clear| {
            let dst = &mut generated[i];
            let diff = a[1].abs_diff(b[1]);
            let original = (clear > 2. && diff < 19)
                || diff < 8
                || (a[1] > 245 && b[1] > 243)
                || (clear > 0. && a[1].abs_diff(dst[1]) <= 2);
            let sample = if original { a } else { b };
            let blend = (f64::from(46 - u) / 6.)
                .min(f64::from(151 - v) / 9.)
                .min(1.);
            for (out, s) in dst[..3].iter_mut().zip(sample) {
                *out = (f64::from(*out) * (1. - blend) + blend * f64::from(s)).round() as u8;
            }
        });
        true
    }

    fn restore(&mut self, generated: &mut [Pixel]) -> Option<usize> {
        let Some(r) = self.selection() else {
            return Some(0);
        };
        let (x, y, w, h) = (r.x as i32, r.y as i32, r.w as i32, r.h as i32);
        for side in [-1, 1] {
            let posts = self.rails(
                (x - 40, x + w + 40),
                (y - 36, y + h + 62),
                side,
                false,
                17,
                3,
            );
            for at in posts {
                for down in [-1, 1] {
                    let edges = self.rails(
                        (y - 52, y + h + 52),
                        sorted(at - 117 * side, at - 17 * side),
                        -down,
                        true,
                        21,
                        4,
                    );
                    for edge in edges {
                        if self.distance.is_empty() {
                            self.distance = distances(self.selected, self.crop.w)?;
                        }
                        let c = Corner {
                            x: at,
                            y: edge,
                            side,
                            down,
                        };
                        if self.repair(c, generated) {
                            return Some(1);
                        }
                    }
                }
            }
        }
        Some(0)
    }
}

/// Source coordinates are absolute. Selection and destination are both local
/// to the decoder crop. Only the first fully verified corner may be repaired.
pub fn restore(
    width: usize,
    source: &[u8],
    rect: &[u32],
    mask: &[u8],
    generated: &mut [u8],
) -> Option<usize> {
    let page = Image::new(width, source)?;
    let crop = Rect::read(rect)?;
    let (target, tail) = generated.as_chunks_mut::<4>();
    if rect.len() != 4
        || !crop.inside(width, page.height)
        || crop.pixels()? != mask.len()
        || !tail.is_empty()
        || target.len() != mask.len()
    {
        return None;
    }
    Panel {
        page,
        crop,
        selected: mask,
        distance: Vec::new(),
    }
    .restore(target)
}
