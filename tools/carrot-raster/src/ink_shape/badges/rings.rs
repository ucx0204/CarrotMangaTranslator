//! Distinguish chains of circular reverse type from plain discs, panel
//! borders and isolated kana. The host supplies the same 40 sampling rays as
//! the portable detector, including its trigonometric rounding.
use crate::{
    Rect,
    rgba::{Image, Pixel, Rgb},
};

#[derive(Clone, Copy)]
pub(super) struct Band {
    pub rect: Rect,
    pub count: usize,
    pub ink: Rgb,
    pub linked: bool,
}

pub(super) struct Detector<'a> {
    pub src: Image<'a>,
    pub rays: &'a [[f64; 2]],
}

impl Detector<'_> {
    fn sample(&self, x: f64, y: f64) -> Option<&Pixel> {
        // The exterior probe can extend just beyond the source. Preserve
        // the portable test's flat pixel index, also at the left/right edge.
        let i = x.floor() as i64 + self.src.width as i64 * y.floor() as i64;
        self.src.pixels.get(i as usize)
    }

    fn disc(&self, x: f64, y: f64, radius: f64) -> Option<Rgb> {
        let mut color = [0u32; 3];
        let (mut dark, mut outside, mut white) = (0, 0, 0);
        for (j, &[c, s]) in self.rays.iter().enumerate() {
            let (dx, dy) = (c * radius, s * radius);
            let at = |f: f64| self.sample(x + dx * f, y + dy * f);
            if let Some(p) = at(0.87).filter(|p| p[1] < 160) {
                dark += 1;
                for (sum, &v) in color.iter_mut().zip(p) {
                    *sum += u32::from(v);
                }
            }
            outside += usize::from(at(1.09).is_some_and(|p| p[1] > 176));
            white += usize::from(at((j % 7) as f64 / 10.).is_some_and(|p| p[1] > 192));
        }
        if dark < 34 || outside < 27 || !(3..=31).contains(&white) {
            return None;
        }
        Some(color.map(|v| (f64::from(v) / f64::from(dark)).round() as u8))
    }

    fn chain(&self, rect: Rect, count: usize) -> Option<Band> {
        if !(1..=9).contains(&count) {
            return None;
        }
        let [x, y, w, h] = [rect.x, rect.y, rect.w, rect.h].map(|v| v as f64);
        let step = (w - h) / (count - 1).max(1) as f64;
        if (count == 1 && (w - h).abs() > h * 0.08)
            || (count > 1 && !(h * 0.96..=h * 1.36).contains(&step))
        {
            return None;
        }
        let mut ink = [0.; 3];
        for i in 0..count {
            let color = self.disc(x + h / 2. + i as f64 * step, y + h / 2., h / 2.)?;
            for (sum, v) in ink.iter_mut().zip(color.map(f64::from)) {
                if i != 0 && (*sum / i as f64 - v).abs() > 34. {
                    return None;
                }
                *sum += v;
            }
        }
        Some(Band {
            rect,
            count,
            ink: ink.map(|v| (v / count as f64).round() as u8),
            linked: count > 1,
        })
    }

    pub fn locate(&self, boxes: impl Iterator<Item = Rect>) -> Option<Band> {
        let mut rows: Vec<Band> = Vec::new();
        let height = self.src.height as f64;
        for rect in boxes {
            if !((height * 0.065).max(16.)..=height * 0.45).contains(&(rect.h as f64)) {
                continue;
            }
            let count = (rect.w as f64 / rect.h as f64).round() as usize;
            let Some(hit) = self
                .chain(rect, count)
                .or_else(|| self.chain(rect, count.saturating_sub(1)))
            else {
                continue;
            };
            if let Some(previous) = rows.last_mut().filter(|previous| previous.matches(hit)) {
                previous.rect.w = hit.rect.x + hit.rect.w - previous.rect.x;
                previous.count += 1;
            } else {
                rows.push(hit);
            }
        }
        let mut chains = rows.into_iter().filter(|b| b.count >= 2);
        let only = chains.next()?;
        chains.next().is_none().then_some(only)
    }
}

impl Band {
    fn matches(self, other: Self) -> bool {
        let a = self.rect;
        let b = other.rect;
        let h = a.h as f64;
        !self.linked
            && other.count == 1
            && (b.h.abs_diff(a.h) as f64) < h * 0.1
            && (b.y.abs_diff(a.y) as f64) < h * 0.12
            && (b.x.abs_diff(a.x + a.w) as f64) < h * 0.4
            && self
                .ink
                .into_iter()
                .zip(other.ink)
                .all(|(u, v)| u.abs_diff(v) < 25)
    }

    /// When erasure retains the printed discs, each must contain a formerly
    /// bright letter and now be filled with the measured ink.
    pub fn emptied(self, src: Image, clean: Image) -> bool {
        let rect = self.rect;
        let radius = rect.h as f64 / 2.;
        let step = (rect.w as f64 - rect.h as f64) / (self.count - 1) as f64;
        let cy = rect.y as f64 + radius;
        (0..self.count).all(|j| {
            let cx = rect.x as f64 + radius + j as f64 * step;
            let mut original = 0;
            let mut filled = 0;
            let mut inside = 0;
            for y in rect.rows() {
                let dy = (y as f64 + 0.5 - cy).powi(2);
                for x in (cx - radius).floor() as usize..(cx + radius).ceil() as usize {
                    if (x as f64 + 0.5 - cx).powi(2) + dy > radius * radius * 0.76 {
                        continue;
                    }
                    let i = y * src.width + x;
                    inside += 1;
                    original += usize::from(src.pixels.get(i).is_some_and(|p| p[1] > 187));
                    filled += usize::from(
                        clean
                            .pixels
                            .get(i)
                            .is_some_and(|p| p[1].abs_diff(self.ink[1]) <= 25),
                    );
                }
            }
            original as f64 >= inside as f64 * 0.04 && filled as f64 >= inside as f64 * 0.97
        })
    }
}
