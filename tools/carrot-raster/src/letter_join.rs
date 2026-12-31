//! Inverted lettering can merge two neighboring vertical strokes into
//! one solid shape. Distinguish that pair from ordinary weight changes.
use crate::{
    Component,
    components::plane,
    letter_grid::{interiors, supported},
    rgba::Image,
    stroke::ink_pixels,
};

struct Grid {
    cols: usize,
    ink: Vec<u8>,
    model: Vec<u8>,
}
impl Grid {
    fn build(guide: Image, layer: Image) -> Option<Self> {
        let w = guide.width;
        let cols = 2 + w / 3;
        let rows = 2 + guide.height / 3;
        let mut ink = plane(cols * rows)?;
        let mut model = plane(cols * rows)?;
        for y in 1..rows - 1 {
            for x in 1..cols - 1 {
                let start = 3 * ((y - 1) * w + x - 1);
                let (mut dark, mut opaque) = (0, 0);
                for j in 0..9 {
                    let i = start + j / 3 * w + j % 3;
                    dark += i32::from(255 - guide.pixels[i][0]);
                    opaque += i32::from(layer.pixels[i][3]);
                }
                let k = y * cols + x;
                ink[k] = u8::from(dark >= 900);
                model[k] = u8::from(opaque >= 900);
            }
        }
        Some(Self { cols, ink, model })
    }

    fn matches(&mut self, expected: usize) -> Option<bool> {
        let mut bodies = Vec::with_capacity(expected + 1);
        let mut ids = plane(self.ink.len())?;
        interiors(&mut self.ink, self.cols, 4, |part, runs| {
            if bodies.len() > expected {
                return;
            }
            bodies.push(part);
            for r in runs {
                ids[r.range()].fill(bodies.len() as u8);
            }
        })?;
        if bodies.len() != expected {
            return Some(false);
        }
        let mut matched = vec![false; expected + 1];
        let mut counts = vec![0usize; expected + 1];
        let (mut seen, mut joined, mut valid) = (0, 0, true);
        interiors(&mut self.model, self.cols, 4, |part, runs| {
            if !valid {
                return;
            }
            counts.fill(0);
            let mut far = 0;
            for i in ink_pixels(runs) {
                counts[ids[i] as usize] += 1;
                far += usize::from(!supported(&ids, self.cols, i, 255));
            }
            let mut overlap = Vec::new();
            for (id, &count) in counts.iter().enumerate().skip(1) {
                if count == 0 {
                    continue;
                }
                let body = bodies[id - 1];
                if matched[id] || (count as f64) < body.area as f64 * 0.65 {
                    valid = false;
                    return;
                }
                overlap.push(body);
                matched[id] = true;
                seen += 1;
            }
            valid = match overlap.as_slice() {
                [_] => (far as f64) < part.area as f64 * 0.04,
                [a, b] => {
                    joined += 1;
                    far as f64 > part.area as f64 * 0.2 && paired(*a, *b, part)
                }
                _ => false,
            };
        })?;
        Some(valid && joined == 1 && seen == expected)
    }
}

fn paired(a: Component, b: Component, out: Component) -> bool {
    let height = a.height().max(b.height()) as f64;
    let width = a.width().max(b.width()) as f64;
    let left = a.left.min(b.left) as f64 - out.left as f64;
    let right = out.right as f64 - a.right.max(b.right) as f64;
    a.height().min(b.height()) as f64 >= height * 0.8
        && a.area.min(b.area) as f64 >= a.area.max(b.area) as f64 * 0.7
        && (a.top.abs_diff(b.top) as f64) < height * 0.25
        && a.left.abs_diff(b.left) as f64 > width * 0.55
        && height > width * 1.4
        && out.area as f64 > (a.area + b.area) as f64 * 1.4
        && left.max(right) > width * 0.25
}

pub fn joined(width: usize, source: &[u8], layer: &[u8], limits: &[u32]) -> Option<usize> {
    let &[expected, space] = limits else {
        return None;
    };
    if !(4..=32).contains(&expected) || source.len() != layer.len() {
        return None;
    }
    let guide = Image::new(width, source)?;
    let generated = Image::new(width, layer)?;
    let size = (2 + width / 3) * (2 + guide.height / 3);
    if 7 * size > space as usize {
        return Some(0);
    }
    let mut grid = Grid::build(guide, generated)?;
    Some(usize::from(grid.matches(expected as usize)?))
}
