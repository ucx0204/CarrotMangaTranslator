//! Integer hard brush and retouch shapes. The mask and pixel paths share
//! the same spans, including inclusive endpoints, clamped centers, and the
//! half-pixel ellipse convention used by the editor.
use crate::components::MAX_PIXELS;
use std::ops::Range;

enum Shape<'a> {
    Stroke {
        radius: usize,
        points: &'a [[f64; 2]],
    },
    Box {
        ellipse: bool,
        from: [f64; 2],
        to: [f64; 2],
    },
}
fn commands(mut words: &[f64]) -> Option<Vec<Shape<'_>>> {
    if words.is_empty() || words.len() > 2_000_000 || !words.iter().all(|x| x.is_finite()) {
        return None;
    }
    let mut list = Vec::new();
    while !words.is_empty() {
        match *words {
            [0., radius, count, ref tail @ ..] => {
                if radius.fract() != 0.
                    || !(1.0..=180.).contains(&radius)
                    || count.fract() != 0.
                    || !(1.0..=1200.).contains(&count)
                {
                    return None;
                }
                let (points, remaining) = tail.split_at_checked(count as usize * 2)?;
                let (points, _) = points.as_chunks::<2>();
                list.push(Shape::Stroke {
                    radius: radius as usize,
                    points,
                });
                words = remaining;
            }
            [tag, x0, y0, x1, y1, ref tail @ ..] if tag == 1. || tag == 2. => {
                list.push(Shape::Box {
                    ellipse: tag == 2.,
                    from: [x0, y0],
                    to: [x1, y1],
                });
                words = tail;
            }
            _ => return None,
        }
    }
    Some(list)
}

#[derive(Clone, Copy)]
struct Canvas {
    width: usize,
    height: usize,
}
impl Canvas {
    fn new(width: usize, pixels: usize) -> Option<Self> {
        if pixels == 0 || pixels > MAX_PIXELS || width == 0 || !pixels.is_multiple_of(width) {
            return None;
        }
        Some(Self {
            width,
            height: pixels / width,
        })
    }

    fn center(&self, p: [f64; 2]) -> (usize, usize) {
        (
            (p[0].round() as usize).min(self.width - 1),
            (p[1].round() as usize).min(self.height - 1),
        )
    }

    fn stamp(
        &self,
        (x, y): (usize, usize),
        radius: usize,
        extent: &[usize],
        draw: &mut impl FnMut(Range<usize>),
    ) {
        for row in y.saturating_sub(radius)..self.height.min(y + radius + 1) {
            let half = extent[y.abs_diff(row)];
            let start = row * self.width;
            draw(start + x.saturating_sub(half)..start + self.width.min(x + half + 1));
        }
    }

    fn stroke(&self, radius: usize, points: &[[f64; 2]], draw: &mut impl FnMut(Range<usize>)) {
        let mut extent = [0; 181];
        for (dy, d) in extent[..=radius].iter_mut().enumerate() {
            *d = (radius * radius - dy * dy).isqrt();
        }
        let spacing = (0.35 * radius as f64).max(1.);
        let mut previous = points[0];
        let mut last = None;
        for &p in points {
            let (dx, dy) = (p[0] - previous[0], p[1] - previous[1]);
            let count = ((dx * dx + dy * dy).sqrt() / spacing).ceil().max(1.) as usize;
            for index in 0..=count {
                let t = index as f64 / count as f64;
                let center = self.center([previous[0] + dx * t, previous[1] + dy * t]);
                if last != Some(center) {
                    self.stamp(center, radius, &extent, draw);
                    last = Some(center);
                }
            }
            previous = p;
        }
    }

    fn shape(
        &self,
        from: [f64; 2],
        to: [f64; 2],
        ellipse: bool,
        draw: &mut impl FnMut(Range<usize>),
    ) {
        let (x0, y0) = self.center(from);
        let (x1, y1) = self.center(to);
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let cx = (left + right + 1) as f64 / 2.;
        let cy = (top + bottom + 1) as f64 / 2.;
        let rx = (right - left + 1) as f64 / 2.;
        let ry = (bottom - top + 1) as f64 / 2.;
        for y in top..=bottom {
            let row = y * self.width;
            if !ellipse {
                draw(row + left..row + right + 1);
                continue;
            }
            let dy = (y as f64 + 0.5 - cy) / ry;
            let inside = |x: usize| {
                let dx = (x as f64 + 0.5 - cx) / rx;
                dx * dx + dy * dy <= 1. + f64::EPSILON
            };
            // Find the leftmost covered pixel, then mirror it. In contrast
            // to solving for x using sqrt, this preserves the exact border
            // comparison on even sizes and very flat ellipses.
            let mid = (left + right) / 2;
            if !inside(mid) {
                continue;
            }
            let (mut lo, mut hi) = (left, mid);
            while lo < hi {
                let m = (lo + hi) / 2;
                if inside(m) {
                    hi = m;
                } else {
                    lo = m + 1;
                }
            }
            draw(row + lo..row + right - (lo - left) + 1);
        }
    }

    fn render(self, words: &[f64], mut draw: impl FnMut(Range<usize>)) -> Option<usize> {
        let list = commands(words)?;
        // Strokes arrive after point sanitization. Decline unsanitized
        // coordinates before drawing the first span, including a bad tail.
        for cmd in &list {
            if let Shape::Stroke { points, .. } = cmd
                && points.iter().any(|&[x, y]| {
                    x < 0. || y < 0. || x >= self.width as f64 || y >= self.height as f64
                })
            {
                return None;
            }
        }
        for cmd in list {
            match cmd {
                Shape::Stroke { radius, points } => self.stroke(radius, points, &mut draw),
                Shape::Box { ellipse, from, to } => self.shape(from, to, ellipse, &mut draw),
            }
        }
        Some(1)
    }
}

pub fn draw_mask(width: usize, words: &[f64], mask: &mut [u8]) -> Option<usize> {
    Canvas::new(width, mask.len())?.render(words, |span| mask[span].fill(1))
}

pub fn retouch(
    width: usize,
    words: &[f64],
    color: &[u8],
    original: &[u8],
    bitmap: &mut [u8],
) -> Option<usize> {
    let (dst, remaining) = bitmap.as_chunks_mut::<4>();
    if !remaining.is_empty() {
        return None;
    }
    let canvas = Canvas::new(width, dst.len())?;
    match *color {
        [b, g, r] => canvas.render(words, |span| dst[span].fill([b, g, r, 255])),
        [0] => {
            let (src, remaining) = original.as_chunks::<4>();
            if !remaining.is_empty() || src.len() != dst.len() {
                return None;
            }
            canvas.render(words, |span| dst[span.clone()].copy_from_slice(&src[span]))
        }
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_tail_cannot_partially_restore() {
        let mut page = vec![88; 48 * 48 * 4];
        let original = vec![16; page.len()];
        for bad in [
            &[0., 2., 1., 81., 0.][..],
            &[0., 5., 1., 0.],
            &[1., 2., f64::NAN, 3., 4.],
        ] {
            let mut paths = vec![1., 0., 0., 47., 47.];
            paths.extend_from_slice(bad);
            assert_eq!(retouch(48, &paths, &[0], &original, &mut page), None);
            assert!(page.iter().all(|&v| v == 88));
        }
    }
    #[test]
    fn even_odd_and_degenerate_ellipses_use_pixel_centers() {
        for w in 1..=30 {
            for h in 1..=26 {
                let mut out = vec![0; w * h];
                let commands = [2., w as f64, h as f64, -1., 0.];
                assert_eq!(draw_mask(w, &commands, &mut out), Some(1));
                for (i, &actual) in out.iter().enumerate() {
                    let x = ((i % w) as f64 + 0.5 - w as f64 / 2.) / (w as f64 / 2.);
                    let y = ((i / w) as f64 + 0.5 - h as f64 / 2.) / (h as f64 / 2.);
                    assert_eq!(actual, u8::from(x * x + y * y <= 1. + f64::EPSILON));
                }
            }
        }
    }
}
