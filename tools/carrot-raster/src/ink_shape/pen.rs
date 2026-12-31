//! Rasterize the already shaped Hangul centre lines. Each letter keeps
//! its original JS path construction, including the exact sine samples
//! used for pressure, curvature, and the split dry-brush ridge.
use crate::{flow::Size, ownership::length, sound_contour::rows::interiors};
use std::ops::Range;

struct Brush {
    rough: f64,
    dry: f64,
    sharp: f64,
    round: f64,
    flare: f64,
    flat_tail: bool,
}

impl Brush {
    fn read(settings: &[f64]) -> Option<Self> {
        let &[rough, dry, sharp, round, flare, flat_tail] = settings else {
            return None;
        };
        if !matches!(flat_tail, 0. | 1.) || settings.iter().any(|v| !v.is_finite() || v.abs() > 32.)
        {
            return None;
        }
        Some(Self {
            rough,
            dry,
            sharp,
            round,
            flare,
            flat_tail: flat_tail != 0.,
        })
    }
}

fn noise(x: i32, y: i32) -> f64 {
    let h = 40_921i32.wrapping_mul(x) ^ 11_177i32.wrapping_mul(y);
    let h = (h ^ ((h as u32 >> 13) as i32)).wrapping_mul(0x5bd1_e995);
    f64::from((h ^ (h >> 16)) & 65_535) / 32_768. - 1.
}

struct Section {
    x: Range<usize>,
    y: Range<usize>,
    origin: [f64; 2],
    radius: f64,
    change: f64,
    cx: f64,
    cy: f64,
    len: f64,
    angle: f64,
    cut: f64,
    reach: f64,
    head: bool,
    tail: bool,
    seed: f64,
    dry: f64,
    ridge: f64,
}

const RECORD: usize = 11;

impl Section {
    fn read(words: &[f64; RECORD], brush: &Brush, size: Size) -> Option<Self> {
        let &[ax, ay, a, bx, by, b, head, tail, seed, dry, ridge] = words;
        if words.iter().any(|v| !v.is_finite() || v.abs() > 1e6)
            || a < 1e-6
            || b < 1e-6
            || !matches!(head, 0. | 1.)
            || !matches!(tail, 0. | 1.)
        {
            return None;
        }
        let (dx, dy) = (bx - ax, by - ay);
        let len = length(dx, dy).max(0.01);
        let cx = if dx == 0. && dy == 0. { 1. } else { dx / len };
        let cy = dy / len;
        let flare = brush.flare != 0.;
        let margin = a.max(b) * if flare { 1.88 } else { 1.4 } + 1.;
        let extent = |a: f64, b: f64, span: usize| {
            let first = (a.min(b) - margin).floor().max(1.) as usize;
            let last = (a.max(b) + margin).ceil().min((span - 2) as f64) as usize;
            first..last + 1
        };
        let angle = if tail != 0. && brush.flat_tail && cx < -0.3 && cy > 0.3 {
            -cx / cy
        } else if flare {
            brush.flare * 0.48
        } else {
            brush.sharp * 0.38
        };
        Some(Self {
            x: extent(ax, bx, size.w),
            y: extent(ay, by, size.h),
            origin: [ax, ay],
            radius: a,
            change: b - a,
            cx,
            cy,
            len,
            angle,
            cut: if flare {
                0.26
            } else {
                brush.round * 0.8 + 0.17
            },
            reach: if flare { 1.95 } else { 1.5 },
            head: head != 0.,
            tail: tail != 0.,
            seed,
            dry,
            ridge,
        })
    }

    fn texture(&self, brush: &Brush, x: i32, y: i32, side: f64, u: f64, coarse: f64) -> f64 {
        let grain =
            brush.rough * (0.78 * noise(x, y) + 0.65 * noise(x >> 1, y >> 1) + 0.45 * coarse);
        if brush.dry == 0. {
            return grain;
        }
        let trace = noise(((side + self.seed) * 6.) as i32, (self.seed * 100.) as i32);
        grain + brush.dry * (trace * (0.24 + 0.65 * (u - 0.5).abs()) + (trace + 0.75).min(0.) * 1.3)
    }

    fn terminal(&self, flare: f64, p: f64, q: f64, r: f64) -> f64 {
        let (edge, slant) = if self.head {
            (-p, q)
        } else {
            (p - self.len, -q)
        };
        let amount = flare * (0.7 + edge / (1.6 * r)).clamp(0., 1.);
        let taper = 0.26 * r - 0.48 * slant * flare;
        let wedge = r - q.abs() + amount * (-slant).max(0.) * 0.215;
        (taper - edge).min(wedge) + 0.5
    }

    fn paint(&self, brush: &Brush, w: usize, mask: &mut [u8]) {
        for y in self.y.clone() {
            let dy = y as f64 - self.origin[1];
            for x in self.x.clone() {
                let pixel = &mut mask[y * w + x];
                if *pixel == 255 {
                    continue;
                }
                let dx = x as f64 - self.origin[0];
                let p = dx * self.cx + dy * self.cy;
                let q = dy * self.cx - dx * self.cy;
                let u = (p / self.len).clamp(0., 1.);
                let r = self.radius + self.change * u;
                let extra = p - u * self.len;
                let d = (q * q + extra * extra).sqrt();
                if d > r * self.reach + 1. {
                    continue;
                }
                let side = q / r.max(1.);
                let coarse = noise(x as i32 >> 2, y as i32 >> 2);
                let strength = self.texture(brush, x as i32, y as i32, side, u, coarse);
                let mut alpha = r - d + 0.5 + strength * (r * 0.27).min(2.1);
                if brush.flare != 0. && (self.head || self.tail) {
                    alpha = alpha.max(self.terminal(brush.flare, p, q, r));
                }
                if self.head {
                    let cut = -self.cut * r + q * self.angle;
                    alpha = alpha.min(p - cut + 0.5 + strength * 3.2);
                }
                if self.tail {
                    let cut = -self.cut * r + (-q) * self.angle;
                    alpha = alpha.min(self.len - p - cut + 0.5 + strength * 2.);
                }
                if self.dry > 0. {
                    let split = (side - self.ridge).abs() * r;
                    let scratch = self.dry * (0.59 + 0.08 * coarse);
                    alpha = alpha.min(split + 1.4 - (1.1 + r * 0.22) * scratch);
                }
                if alpha > 0. {
                    *pixel = (*pixel).max((255. * alpha.min(1.)).round() as u8);
                }
            }
        }
    }
}

pub fn draw(width: usize, paths: &[f64], settings: &[f64], mask: &mut [u8]) -> Option<usize> {
    let size = Size::from_plane(mask.len(), width)?;
    let brush = Brush::read(settings)?;
    let (rows, tail) = paths.as_chunks::<RECORD>();
    if !tail.is_empty() || !(1..=4096).contains(&rows.len()) {
        return None;
    }
    // All paths must be usable before any part of the supplied mask changes.
    let mut sections = Vec::with_capacity(rows.len());
    let mut remaining = 128usize << 20;
    for record in rows {
        let part = Section::read(record, &brush, size)?;
        remaining = remaining.checked_sub(part.x.len() * part.y.len())?;
        if !part.x.is_empty() && !part.y.is_empty() {
            sections.push(part);
        }
    }
    for part in sections {
        part.paint(&brush, width, mask);
    }
    Some(1)
}

/// Validate the separate strokes and counters before any copy. Return
/// 0 to retry at lower pressure, 1 on success, 2 on overlap or clipping.
/// A collision preserves the original partial write in scanline order.
pub fn proof(width: usize, mask: &[u8], params: &[i32], dst: &mut [u8]) -> Option<usize> {
    Size::from_plane(mask.len(), width)?;
    let &[target, x0, y0, parts, holes, punctuation, strict] = params else {
        return None;
    };
    let canvas = Size::from_plane(dst.len(), target as usize)?;
    if !matches!(punctuation, 0 | 1) || !matches!(strict, 0 | 1) {
        return None;
    }
    let parts = u32::try_from(parts).ok()?;
    let holes = u32::try_from(holes).ok()?;
    let min = (mask.len() as f64 * 0.00044).ceil().max(4.) as u32;
    let count = |level, kind: usize| interiors(mask, width, min, level)[kind].count;
    if count(90, 1) != parts {
        return Some(0);
    }
    if strict != 0 {
        if count(128, 1) != parts || count(116, 0) != holes {
            return Some(0);
        }
    } else if punctuation == 0 && holes != 0 && count(116, 0) < holes {
        return Some(0);
    }
    for (y, row) in mask.chunks_exact(width).enumerate() {
        for (x, &a) in row.iter().enumerate() {
            if a == 0 {
                continue;
            }
            let dx = x as i64 + i64::from(x0);
            let dy = y as i64 + i64::from(y0);
            if dx < 2 || dy < 2 || dx >= canvas.w as i64 - 2 || dy >= canvas.h as i64 - 2 {
                return Some(2);
            }
            let pixel = &mut dst[dy as usize * canvas.w + dx as usize];
            if (*pixel).min(a) >= 128 {
                return Some(2);
            }
            *pixel = (*pixel).max(a);
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_the_complete_path_before_painting() {
        let dot = [8., 8., 3., 8., 8., 3., 0., 0., 1., 0., 0.];
        let mut path = [dot, dot];
        path[1][2] = f64::NAN;
        let mut mask = [0; 16 * 16];
        assert_eq!(draw(16, path.as_flattened(), &[0.; 6], &mut mask), None);
        assert_eq!(mask, [0; 16 * 16]);
        assert_eq!(draw(16, &dot, &[0.; 6], &mut mask), Some(1));
        assert_eq!(mask[8 * 16 + 8], 255);
        // Even a dot retains the original 0.01-pixel minimum travel.
        assert_eq!(mask[8 * 16 + 5], 128);
        assert_eq!(mask[8 * 16 + 11], 130);
    }

    #[test]
    fn retry_leaves_the_sheet_clean_and_collision_stops_at_the_first_overlap() {
        let mut mask = [0; 16 * 16];
        mask[38..46].fill(220);
        let mut page = [0; 16 * 16];
        page[41] = 128;
        let mut settings = [16, 0, 0, 1, 1, 0, 0];
        assert_eq!(proof(16, &mask, &settings, &mut page), Some(0));
        assert_eq!(page[38], 0);
        settings[4] = 0;
        assert_eq!(proof(16, &mask, &settings, &mut page), Some(2));
        assert_eq!(page[38..43], [220, 220, 220, 128, 0]);
    }
}
