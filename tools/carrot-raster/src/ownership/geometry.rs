//! Whole-mask ownership without a reachable detector field. Both terms of
//! the influence distance grow with |dx| and |dy|. A rectangle far from a
//! bisector therefore needs just two distances per shape. Split uncertain
//! rectangles down to the original pixel rule on the curved boundaries.
use super::{BoxF, Ownership, Pair};
use crate::Rect;

#[derive(Clone, Copy)]
struct Extent {
    x: [f64; 2],
    y: [f64; 2],
}

impl Extent {
    fn new(rect: Rect, [x, y]: [f64; 2]) -> Self {
        // Keep the page origin on the same side of the integer addition
        // as the exact per-pixel test, including fractional offsets.
        let ends = |start: f64, i, n| [start + i as f64 + 0.5, start + (i + n - 1) as f64 + 0.5];
        Self {
            x: ends(x, rect.x, rect.w),
            y: ends(y, rect.y, rect.h),
        }
    }

    fn near(self, [x, y]: [f64; 2]) -> [f64; 2] {
        [x.clamp(self.x[0], self.x[1]), y.clamp(self.y[0], self.y[1])]
    }

    fn far(self, [x, y]: [f64; 2]) -> [f64; 2] {
        let outer = |c: f64, [a, b]: [f64; 2]| if c - a > b - c { a } else { b };
        [outer(x, self.x), outer(y, self.y)]
    }

    fn vote(self, pair: &Pair) -> Option<bool> {
        let bounds = |s: &super::Shape| {
            let distance = |[x, y]: [f64; 2]| s.distance(x, y, pair.shared, pair.weight);
            [distance(self.near(s.center)), distance(self.far(s.center))]
        };
        let [a, b] = bounds(&pair.subject);
        let [c, d] = bounds(&pair.peer);
        // All terms (including the gap) are nonnegative on this path.
        // Leave a wider band than Pair::keep's 1e-12 guard for rounding
        // at the extrema of the scaled Euclidean lengths.
        let margin = (b + pair.gap).max(d).max(1.) * 1e-10;
        if b + pair.gap + margin < c {
            Some(true)
        } else if a + pair.gap > d + margin {
            Some(false)
        } else {
            None
        }
    }
}

pub(super) struct Mask<'a> {
    source: &'a [u8],
    out: &'a mut [u8],
    page: Rect,
    origin: [f64; 2],
}

impl<'a> Mask<'a> {
    pub(super) fn new(origin: [f64; 2], width: usize, source: &'a [u8], out: &'a mut [u8]) -> Self {
        Self {
            source,
            out,
            page: Rect {
                x: 0,
                y: 0,
                w: width,
                h: source.len() / width,
            },
            origin,
        }
    }
    pub(super) fn bounded(&mut self, pairs: &[Pair], overlap: Option<&[BoxF]>) -> Option<usize> {
        self.visit(self.page, pairs, overlap)
    }
    pub(super) fn exact(
        &mut self,
        pairs: &[Pair],
        overlap: Option<&[BoxF]>,
        field: Option<(&Ownership<'_>, f64)>,
    ) -> Option<usize> {
        self.pixels(self.page, pairs, overlap, field)
    }
    fn keep(&mut self, part: Rect) -> usize {
        let mut area = 0;
        for y in part.rows() {
            let range = self.page.row(y, part);
            let row = &self.source[range.clone()];
            for (dst, &bit) in self.out[range].iter_mut().zip(row) {
                *dst = u8::from(bit != 0);
                area += usize::from(*dst);
            }
        }
        area
    }

    fn pixels(
        &mut self,
        part: Rect,
        pairs: &[Pair],
        overlap: Option<&[BoxF]>,
        field: Option<(&Ownership<'_>, f64)>,
    ) -> Option<usize> {
        let [x0, y0] = self.origin;
        let mut area = 0;
        for y in part.rows() {
            let v = y0 + y as f64 + 0.5;
            let range = self.page.row(y, part);
            let row = &self.source[range.clone()];
            'pixel: for (i, (dst, &bit)) in self.out[range].iter_mut().zip(row).enumerate() {
                if bit == 0 {
                    continue;
                }
                let u = x0 + (part.x + i) as f64 + 0.5;
                if overlap.is_none_or(|boxes| boxes.iter().any(|b| b.contains(u, v))) {
                    match field.and_then(|(f, gap)| f.owns(u, v, gap)) {
                        Some(false) => continue,
                        Some(true) => (),
                        None => {
                            for pair in pairs {
                                if !pair.keep(u, v)? {
                                    continue 'pixel;
                                }
                            }
                        }
                    }
                }
                *dst = 1;
                area += 1;
            }
        }
        Some(area)
    }

    fn visit(&mut self, part: Rect, pairs: &[Pair], mut overlap: Option<&[BoxF]>) -> Option<usize> {
        let extent = Extent::new(part, self.origin);
        if let Some(boxes) = overlap {
            let mut touched = false;
            for b in boxes {
                let [x, y] = extent.near(b.middle());
                if b.contains(x, y) {
                    touched = true;
                    let [x, y] = extent.far(b.middle());
                    if b.contains(x, y) {
                        overlap = None;
                        break;
                    }
                }
            }
            if !touched {
                return Some(self.keep(part));
            }
        }
        for (i, pair) in pairs.iter().enumerate() {
            match extent.vote(pair) {
                Some(true) => continue,
                Some(false) if overlap.is_none() => return Some(0),
                _ => (),
            }
            // A later rejection must not hide an ambiguous earlier pair:
            // retain the original short-circuit order down to every leaf.
            let pending = &pairs[i..];
            if part.w * part.h <= 64 {
                return self.pixels(part, pending, overlap, None);
            }
            let [a, b] = bisect(part);
            return Some(self.visit(a, pending, overlap)? + self.visit(b, pending, overlap)?);
        }
        Some(self.keep(part))
    }
}

fn bisect(part: Rect) -> [Rect; 2] {
    if part.w >= part.h {
        let w = part.w / 2;
        [
            Rect { w, ..part },
            Rect {
                x: part.x + w,
                w: part.w - w,
                ..part
            },
        ]
    } else {
        let h = part.h / 2;
        [
            Rect { h, ..part },
            Rect {
                y: part.y + h,
                h: part.h - h,
                ..part
            },
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rectangles_match_pixel_votes_in_both_scopes_with_fractional_origins() {
        for i in 0..35usize {
            let width = 1 + i * 43 % 169;
            let height = 1 + (i + 15) * 53 % 187;
            let source: Vec<_> = (0..width * height)
                .map(|j| {
                    if (i + j * 11) % 17 < 6 {
                        0
                    } else {
                        (j + 7) as u8
                    }
                })
                .collect();
            let area = |k: usize| {
                BoxF::read([
                    (k * 61 % 163) as f64 - 10.4,
                    (k * 37 % 181) as f64 - 80.7,
                    (k * 67 % 87) as f64 + 0.5,
                    (k * 13 % 123) as f64 + 0.25,
                ])
                .unwrap()
            };
            let boxes: Vec<_> = (1..=1 + i % 6).map(|j| area(i + j)).collect();
            let weight = [0., 0.78, 1., 0.5][i % 4];
            let policy = [weight, 0.55, 1.8, 1.5];
            let origin = [i as f64 / 7. - 17., -(i as f64) * 0.75];
            for scope in [None, Some(boxes.as_slice()), Some(&[][..])] {
                let gap = if scope.is_none() { (i % 7) as f64 } else { 0. };
                let pairs: Vec<_> = boxes
                    .iter()
                    .map(|&b| Pair::new(area(i), b, policy, gap))
                    .collect();
                let mut direct = vec![0; source.len()];
                let mut split = direct.clone();
                let exact =
                    Mask::new(origin, width, &source, &mut direct).exact(&pairs, scope, None);
                let actual = Mask::new(origin, width, &source, &mut split).bounded(&pairs, scope);
                assert_eq!(actual, exact);
                if exact.is_some() {
                    assert_eq!(split, direct);
                }
            }
        }
    }

    #[test]
    fn later_rejection_cannot_hide_near_ties_or_inactive_pixels() {
        let rect = |x| BoxF::read([x, 5.5, 10., 10.]).unwrap();
        let pair = |x, gap| Pair::new(rect(5.5), rect(x), [0.78, 0.55, 1.8, 1.5], gap);
        let mut src = [0; 67 * 65];
        let mut dst = [0; 67 * 65];
        let sample = 10 * 65 + 25;
        let mut run = |src: &[u8], pairs: &[Pair]| {
            dst.fill(0);
            Mask::new([0., 0.], 65, src, &mut dst).bounded(pairs, None)
        };
        let ties = [pair(35.5, 1e-13), pair(20.5, 0.)];
        assert_eq!(run(&src, &ties), Some(0));
        src[sample] = 255;
        assert_eq!(run(&src, &[pair(35.5, 0.)]), Some(1));
        assert_eq!(run(&src, &ties), None);
        assert_eq!(run(&src, &[pair(20.5, 0.), pair(35.5, 1e-13)]), Some(0));
    }
}
