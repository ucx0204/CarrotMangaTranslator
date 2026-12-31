//! Conservative footprints of rotated and bent glyph tiles. Enlarged cells
//! have long runs of constant alpha. Test whole tiles against one prefix
//! table while keeping the ordinary bilinear path along the actual contour.
use super::{Image, Projection};

#[derive(Clone, Copy)]
struct Axis {
    lo: f64,
    hi: f64,
}

impl Axis {
    #[inline]
    fn ordered(a: f64, b: f64) -> Self {
        Self {
            lo: a.min(b),
            hi: a.max(b),
        }
    }

    #[inline]
    fn rotate(a: Self, b: Self, size: f64) -> Self {
        Self {
            lo: 0.5 + (a.lo + b.lo) / size,
            hi: 0.5 + (a.hi + b.hi) / size,
        }
    }

    /// Follow the same order of operations as Bend::project. Separate
    /// bounds on the linear and quadratic terms allow any coefficient
    /// sign, including intervals which straddle the quadratic minimum.
    #[inline]
    fn bend(self, cross: Self, slope: f64, arc: f64, scale: f64) -> Self {
        let (x, y) = (cross.lo - 0.5, cross.hi - 0.5);
        let lean = Self::ordered(x * slope, y * slope);
        let min = if x <= 0. && y >= 0. {
            0.
        } else {
            (x * x).min(y * y)
        };
        let curve = Self::ordered(arc * (min - 0.125), arc * ((x * x).max(y * y) - 0.125));
        let a = self.lo - (lean.hi + curve.hi);
        let b = self.hi - (lean.lo + curve.lo);
        let adjust = Self::ordered((a - 0.5) * scale, (b - 0.5) * scale);
        Self {
            lo: a + adjust.lo,
            hi: b + adjust.hi,
        }
    }

    #[inline]
    fn outside(self) -> bool {
        self.hi < 0. || self.lo >= 1.
    }

    #[inline]
    fn inside(self) -> bool {
        self.lo >= 0. && self.hi < 1.
    }

    /// Coordinates relative to the one-pixel source border. Include
    /// both neighbours in the bilinear interpolation at each extreme.
    #[inline]
    fn span(self, start: f64, len: f64) -> (usize, usize) {
        let pos = |n: f64| (start + n * len - 0.5) as usize - (start as usize - 1);
        (pos(self.lo.max(0.)), pos(self.hi.min(1.)) + 2)
    }
}

pub(super) struct Alpha {
    stride: usize,
    sums: Vec<u32>,
}

pub(super) enum Tile {
    Empty,
    Opaque,
    Inside,
    Edge,
}

impl Alpha {
    pub(super) fn prepare(
        p: &Projection,
        sheet: Image<'_>,
        clip: bool,
        area: usize,
    ) -> Option<Self> {
        if clip || p.w < 1. || p.h < 1. || p.from.iter().any(|x| x.fract() != 0.) {
            return None;
        }
        let [x, y, w, h] = p.from.map(|x| x as usize);
        // No table for reductions, or if the extra scratch exceeds 128 KiB.
        let stride = w + 3;
        if w * h > area || stride * (h + 3) > 32 * 1024 {
            return None;
        }
        let mut sums = vec![0u32; stride * (h + 3)];
        for j in 0..h + 2 {
            let start = (y - 1 + j) * sheet.width + x - 1;
            let src = &sheet.pixels[start..start + w + 2];
            let (up, row) = sums.split_at_mut((j + 1) * stride);
            let mut sum = 0;
            for ((pixel, &above), item) in src.iter().zip(&up[j * stride + 1..]).zip(&mut row[1..])
            {
                sum += u32::from(pixel[3]);
                *item = above + sum;
            }
        }
        Some(Self { stride, sums })
    }

    #[inline]
    pub(super) fn classify(
        &self,
        p: &Projection,
        left: (f64, f64),
        right: (f64, f64),
        top: f64,
        bottom: f64,
    ) -> Tile {
        let u = Axis::rotate(
            Axis::ordered(left.0, right.0),
            Axis::ordered(top * p.s, bottom * p.s),
            p.w,
        );
        let v = Axis::rotate(
            Axis::ordered(top * p.c, bottom * p.c),
            Axis::ordered(-left.1, -right.1),
            p.h,
        );
        let (u, v) = match p.bend {
            Some(b) => (
                u.bend(v, b.lean, b.arc, b.sx),
                v.bend(u, b.tilt, b.curl, b.sy),
            ),
            None => (u, v),
        };
        if u.outside() || v.outside() {
            return Tile::Empty;
        }
        let [x, y, w, h] = p.from;
        let (l, r) = u.span(x, w);
        let (t, b) = v.span(y, h);
        let prefix = |row| self.sums[row * self.stride + r] - self.sums[row * self.stride + l];
        let sum = prefix(b) - prefix(t);
        if sum == 0 {
            Tile::Empty
        } else if !u.inside() || !v.inside() {
            Tile::Edge
        } else if sum == 255 * ((r - l) * (b - t)) as u32 {
            Tile::Opaque
        } else {
            Tile::Inside
        }
    }
}
