//! Native letter art processing.
pub mod bands;
pub mod columns;
pub mod finish;
pub mod marks;
pub mod pigment;
pub mod pressure;
pub mod soften;
pub mod speech;
pub mod strokes;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy)]
struct Cell {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Cell {
    fn read(data: &[f64]) -> Option<Self> {
        let &[x, y, w, h] = data.get(..4)? else {
            return None;
        };
        if [x, y, w, h].iter().any(|v| !v.is_finite() || v.abs() > 1e7) || w <= 0. || h <= 0. {
            return None;
        }
        Some(Self { x, y, w, h })
    }
    fn visit(self, image: crate::rgba::Image<'_>, mut visit: impl FnMut(usize, usize, usize)) {
        let left = self.x.floor() as usize;
        let right = image.width.min((self.x + self.w).ceil() as usize);
        let bottom = image.height.min((self.y + self.h).ceil() as usize);
        for y in self.y.floor() as usize..bottom {
            for x in left..right {
                visit(x, y, y * image.width + x);
            }
        }
    }
}
