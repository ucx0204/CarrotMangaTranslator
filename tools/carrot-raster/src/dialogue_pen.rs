//! Conservative eligibility test for the Qwen interrupted-dialogue
//! inspector. A possible match is always sent to the full registration
//! code: this test cannot authorize drawing a new outline on its own.
use crate::{
    Rect, font_ink::median, mask_bounds, patch::distance_field, pen_skeleton::Skeleton, rgba::Image,
};

// Clockwise orientation is held in image coordinates. Pixel pairs are
// exact integers until a direction or an offset is normalized.
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}
impl Point {
    fn at(i: usize, w: usize) -> Self {
        Self {
            x: (i % w) as f64,
            y: (i / w) as f64,
        }
    }
    fn minus(self, other: Self) -> Self {
        Self {
            x: self.x - other.x,
            y: self.y - other.y,
        }
    }
    fn dot(self, other: Self) -> f64 {
        self.x * other.x + self.y * other.y
    }
    fn length(self) -> f64 {
        self.dot(self).sqrt()
    }
    fn direction(self) -> Self {
        let d = self.length();
        Self {
            x: self.x / d,
            y: self.y / d,
        }
    }
}

#[derive(Clone, Copy)]
struct Tip {
    p: Point,
    toward: Point,
    width: f64,
    length: usize,
    inset: f64,
}

const EPS: f64 = 1e-9;

impl Tip {
    fn aligned(self, second: Self, others: &[Self]) -> bool {
        let offset = second.p.minus(self.p);
        let span = offset.length();
        if span <= 20.
            || span >= 165.
            || self.length.min(second.length) < 20
            || (self.width - second.width).abs() > 1. + EPS
            || (self.inset - second.inset).abs() > 6. + EPS
        {
            return false;
        }
        let axis = offset.direction();
        if self.toward.dot(axis) < 0.87 - EPS
            || second.toward.dot(axis) > -0.87 + EPS
            || self.toward.dot(second.toward) > -0.6 + EPS
        {
            return false;
        }

        // Two independent pen ends near this column are required. Permit
        // borderline angles so only a certain negative bypasses Python.
        let normal = Point {
            x: -axis.y,
            y: axis.x,
        };
        let middle = Point {
            x: (self.p.x + second.p.x) * 0.5,
            y: (self.p.y + second.p.y) * 0.5,
        };
        let mut witnesses = 0;
        for other in others {
            if other.inset >= 17.
                || (other.p.x == self.p.x && other.p.y == self.p.y)
                || (other.p.x == second.p.x && other.p.y == second.p.y)
            {
                continue;
            }
            let v = other.p.minus(middle);
            if v.dot(axis).abs() < 1.35 * span + EPS && v.dot(normal).abs() < 38. + EPS {
                witnesses += 1;
                if witnesses >= 2 {
                    return true;
                }
            }
        }
        false
    }
}

struct StrokeField {
    width: usize,
    gray: Vec<u32>,
    distance: Vec<u16>,
    ink: Vec<u8>,
}

impl StrokeField {
    /// Use integer Rec.601 coefficients. A chromatic tie at the thinning
    /// threshold is left to the original floating-point implementation.
    fn read(src: Image<'_>, area: Rect, mask: &[u8]) -> Option<Self> {
        let n = area.pixels()?;
        let mut gray = Vec::with_capacity(n);
        let mut marked = Vec::with_capacity(n);
        for y in area.rows() {
            let span = src.full().row(y, area);
            for &[b, g, r, a] in &src.pixels[span.clone()] {
                if a != 255 {
                    return None;
                }
                let l = 299 * u32::from(r) + 587 * u32::from(g) + 114 * u32::from(b);
                if l == 137_000 && (b != g || r != g) {
                    return None;
                }
                gray.push(l);
            }
            marked.extend_from_slice(&mask[span]);
        }
        let distance = distance_field(&marked, area.w, 21)?;
        let mut ink = Vec::with_capacity(n);
        for (&value, &d) in gray.iter().zip(&distance) {
            ink.push(u8::from(value < 137_000 && d > 4));
        }
        Some(Self {
            width: area.w,
            gray,
            distance,
            ink,
        })
    }

    fn enough_pen(&self) -> bool {
        self.gray
            .iter()
            .zip(&self.distance)
            .filter(|&(&tone, &sq)| tone <= 105_000 && sq > 9 && sq < 324)
            .nth(41)
            .is_some()
    }

    // Only the last 26 samples of a short trail need a radius. Search
    // outward until no closer pixel can remain. At a median <=5, neither
    // of the two central radii can exceed nine pixels.
    fn radius(&self, index: usize) -> f64 {
        let width = self.width;
        let height = self.ink.len() / width;
        let x = index % width;
        let y = index / width;
        let mut best = 100;
        for py in y.saturating_sub(9)..(y + 10).min(height) {
            let dy = py.abs_diff(y).pow(2);
            if dy >= best {
                continue;
            }
            let row = &self.ink[py * width..(py + 1) * width];
            for (px, &value) in row
                .iter()
                .enumerate()
                .take((x + 10).min(width))
                .skip(x.saturating_sub(9))
            {
                if value == 0 {
                    best = best.min(dy + px.abs_diff(x).pow(2));
                    if best == 1 {
                        return 1.;
                    }
                }
            }
        }
        (best as f64).sqrt()
    }

    fn measure(&self, trail: &[usize]) -> Option<Tip> {
        if trail.len() < 10 || trail[..3].iter().map(|&i| self.gray[i]).sum::<u32>() > 315_000 {
            return None;
        }
        let p = Point::at(trail[0], self.width);
        let direction = p
            .minus(Point::at(trail[10.min(trail.len() - 1)], self.width))
            .direction();
        let long = p.minus(Point::at(*trail.last()?, self.width));
        if direction.dot(long) < 0.88 * long.length() - EPS {
            return None;
        }
        let mut radii = [0.; 26];
        for (&i, r) in trail[2..].iter().zip(&mut radii) {
            *r = self.radius(i);
        }
        let width = median(&mut radii[..trail.len() - 2]);
        if width > 5. + EPS {
            return None;
        }
        Some(Tip {
            p,
            toward: direction,
            length: trail.len(),
            width,
            inset: f64::from(self.distance[trail[0]]).sqrt(),
        })
    }

    /// Sample the same cubic between the two pen tangents as the contour
    /// registrar. A real interruption lies near the selection and must
    /// cross bright paper, not hair or a retained frame. Treat a rounding
    /// tie as a match for every test instead of choosing one side of it.
    fn crosses_paper(&self, area: Rect, paper: Image<'_>, a: Tip, b: Tip) -> bool {
        let span = a.p.minus(b.p).length();
        let n = (2. * span + 1.) as usize;
        let first = n / 8;
        let last = n - n.div_ceil(8);
        let mut near = 0;
        let mut inside = 0;
        let mut white = 0;
        for i in 0..n {
            let t = i as f64 / (n - 1) as f64;
            let cubic = t * t * t;
            let square = t * t;
            let at = |p: f64, q: f64, v: f64, w: f64| {
                (2. * cubic - 3. * square + 1.) * p
                    + (cubic - 2. * square + t) * span * v
                    + (-2. * cubic + 3. * square) * q
                    - (cubic - square) * span * w
            };
            let x = at(a.p.x, b.p.x, a.toward.x, b.toward.x);
            let y = at(a.p.y, b.p.y, a.toward.y, b.toward.y);
            let interior = (first..last).contains(&i);
            let uncertain = |v: f64| (v.fract().abs() - 0.5).abs() < 1e-7;
            if uncertain(x) || uncertain(y) {
                near += 1;
                inside += 1;
                white += usize::from(interior);
                continue;
            }
            let x = x.round() as isize;
            let y = y.round() as isize;
            if x < 0 || y < 0 || x as usize >= area.w || y as usize >= area.h {
                return false;
            }
            let x = x as usize;
            let y = y as usize;
            let sq = self.distance[y * area.w + x];
            near += usize::from(sq <= 169);
            inside += usize::from(sq < 4);
            if interior {
                let [blue, g, r, alpha] = paper.pixels[(area.y + y) * paper.width + area.x + x];
                let tone = 299 * u32::from(r) + 587 * u32::from(g) + 114 * u32::from(blue);
                white += usize::from(alpha != 255 || tone >= 225_000);
            }
        }
        near * 100 >= n * 83 && inside * 100 >= n * 9 && white * 100 >= (last - first) * 92
    }
    fn possible(&self, area: Rect, paper: Image<'_>) -> Option<bool> {
        if !self.enough_pen() {
            return Some(false);
        }
        let bones = Skeleton::thin(self.width, self.ink.clone())?;
        let mut ends = Vec::new();
        let mut indices = [0; 28];
        let mut work = 0;
        for i in bones.ends() {
            if self.distance[i] >= 21 * 21 {
                continue;
            }
            work += 1;
            if work > 1024 || ends.len() > 128 {
                return None;
            }
            if let Some(tip) = self.measure(bones.follow(i, &mut indices)) {
                ends.push(tip);
            }
        }
        if ends.len() < 4 {
            return Some(false);
        }
        for (i, first) in ends.iter().enumerate() {
            if ends[..i].iter().any(|&second| {
                first.aligned(second, &ends) && self.crosses_paper(area, paper, *first, second)
            }) {
                return Some(true);
            }
        }
        Some(false)
    }
}

pub fn interrupted(width: usize, source: &[u8], mask: &[u8], prior: &[u8]) -> Option<usize> {
    let src = Image::new(width, source)?;
    let paper = Image::new(width, prior)?;
    if prior.len() != source.len() || mask.len() != src.pixels.len() {
        return None;
    }
    let Some(b) = mask_bounds(mask, width, src.full())? else {
        return Some(0);
    };
    if b.w.max(b.h) <= 70 {
        return Some(0);
    }
    let x = b.x.saturating_sub(58);
    let y = b.y.saturating_sub(58);
    let area = Rect {
        x,
        y,
        w: (b.x + b.w + 58).min(width) - x,
        h: (b.y + b.h + 58).min(src.height) - y,
    };
    // This bound applies to the *opaque* selection. On translucent crops
    // the true selection may be smaller, so do not infer rejection by size.
    if area.pixels()? > 700_000 {
        return None;
    }
    let field = StrokeField::read(src, area, mask)?;
    field.possible(area, paper).map(usize::from)
}
