//! Whole-glyph evidence for printed text near an open balloon. The order
//! of components matters when two candidates have an identical baseline.
use crate::{
    Component, Neighbors, Rect,
    components::{plane, scan},
    mask_bounds,
    rgba::Image,
};
use std::cmp::Reverse;

impl Component {
    pub(crate) fn in_frame(self, frame: Rect) -> Self {
        Self {
            left: self.left + frame.x,
            right: self.right + frame.x,
            top: self.top + frame.y,
            bottom: self.bottom + frame.y,
            ..self
        }
    }
    pub(crate) fn mid_x(self) -> f64 {
        (self.left + self.right) as f64 / 2.
    }
    pub(crate) fn mid_y(self) -> f64 {
        (self.top + self.bottom) as f64 / 2.
    }
}

pub(crate) fn pause(parts: &[Component]) -> bool {
    let n = parts.len();
    if !(3..=12).contains(&n) || !n.is_multiple_of(3) {
        return false;
    }
    let first = parts[0];
    let mut centers = Vec::with_capacity(n);
    for &p in parts {
        let (w, h) = (p.width(), p.height());
        if w.min(h) < 2
            || w.max(h) > 8
            || w.max(h) as f64 > 1.55 * w.min(h) as f64
            || (p.area as f64) < 0.48 * w as f64 * h as f64
            || w.abs_diff(first.width()) > 2
            || h.abs_diff(first.height()) > 2
            || (p.area.min(first.area) as f64) < 0.57 * p.area.max(first.area) as f64
        {
            return false;
        }
        centers.push([p.mid_x(), p.mid_y()]);
    }
    let span = |d: usize| {
        let mut left = centers[0][d];
        let mut right = left;
        for center in &centers[1..] {
            left = left.min(center[d]);
            right = right.max(center[d]);
        }
        right - left
    };
    let along = usize::from(span(0) < span(1));
    let cross = 1 - along;
    centers.sort_by(|a, b| a[along].total_cmp(&b[along]));
    let (a, b) = (centers[0], centers[n - 1]);
    let pitch = (b[along] - a[along]) / (n - 1) as f64;
    let step = (b[cross] - a[cross]) / (n - 1) as f64;
    let size = first.width().max(first.height()) as f64;
    pitch >= 1.6 * size
        && pitch <= 10. * size
        && step.abs() <= 0.13 * pitch
        && centers.iter().enumerate().all(|(i, p)| {
            (p[along] - a[along] - i as f64 * pitch).abs() <= (0.12 * pitch).max(1.5)
                && (p[cross] - a[cross] - i as f64 * step).abs() <= 1.8
        })
}

fn handwritten(strokes: &[Component]) -> bool {
    if !(4..=20).contains(&strokes.len()) {
        return false;
    }
    let first = strokes[0];
    let last = strokes[strokes.len() - 1];
    let height = strokes.iter().map(|p| p.height()).sum::<usize>() as f64 / strokes.len() as f64;
    let extent = last.mid_y() - first.mid_y();
    if extent < 2.65 * height {
        return false;
    }
    let slope = (last.mid_x() - first.mid_x()) / extent;
    if slope.abs() > 0.26 {
        return false;
    }
    strokes.iter().enumerate().all(|(i, p)| {
        let step = if i == 0 {
            1.
        } else {
            (p.mid_y() - strokes[i - 1].mid_y()) / height
        };
        let axis = first.mid_x() + (p.mid_y() - first.mid_y()) * slope;
        (0.55..=2.65).contains(&step)
            && p.height() as f64 >= 0.52 * height
            && p.height() as f64 <= 1.7 * height
            && (p.mid_x() - axis).abs() <= (0.29 * p.width() as f64).max(2.)
    })
}

fn columns(strokes: &[Component]) -> bool {
    if !(6..=240).contains(&strokes.len()) {
        return false;
    }
    let mut columns: Vec<Component> = Vec::new();
    for &p in strokes {
        let height = p.height() as f64;
        let tolerance = (0.24 * p.width() as f64).max(2.5);
        let mut prev = f64::NEG_INFINITY;
        let mut found = 0;
        for &q in strokes {
            if (q.mid_x() - p.mid_x()).abs() >= tolerance
                || q.height() as f64 <= 0.52 * height
                || q.height() as f64 >= 1.8 * height
                || q.mid_y() - prev <= 0.68 * height
            {
                continue;
            }
            prev = q.mid_y();
            found += 1;
            if found == 3 {
                break;
            }
        }
        if found < 3 {
            continue;
        }
        if columns.iter().any(|q| {
            (q.mid_x() - p.mid_x()).abs() > (0.78 * (p.width() + q.width()) as f64).max(11.)
        }) {
            return true;
        }
        columns.push(p);
    }
    false
}

fn accent(parts: &[Component]) -> bool {
    let mut marks = Vec::new();
    let mut letters = Vec::new();
    for &p in parts {
        let (w, h) = (p.width(), p.height());
        if w >= 2
            && (7..=29).contains(&h)
            && (w as f64) < 0.59 * h as f64
            && p.area as f64 >= 0.43 * w as f64 * h as f64
        {
            marks.push(p);
            if marks.len() > 25 {
                return false;
            }
        }
        if w >= 11 && h >= 14 && p.area >= 30 {
            letters.push(p);
        }
    }
    if letters.len() < 2 {
        return false;
    }
    marks.iter().any(|&a| {
        let paired = marks.iter().any(|&b| {
            b.left >= a.right
                && b.left - a.right < a.width()
                && b.top.abs_diff(a.top) as f64 <= 0.32 * a.height() as f64
                && (b.height().abs_diff(a.height()) as f64) < 0.38 * a.height() as f64
        });
        paired
            && letters.iter().any(|&body| {
                body.height() as f64 > 1.6 * a.height() as f64
                    && body.left < a.left
                    && (body.right.abs_diff(a.left) as f64) < 0.52 * body.width() as f64
                    && body.top as f64 > a.top as f64 - 0.24 * body.height() as f64
                    && (body.top as f64) < a.top as f64 + 0.57 * body.height() as f64
            })
    })
}

fn parts(
    image: Image<'_>,
    mask: &[u8],
    bounds: Rect,
    level: u8,
    min: usize,
) -> Option<Vec<Component>> {
    let mut ink = plane(bounds.w * bounds.h)?;
    for (row, y) in ink.chunks_exact_mut(bounds.w).zip(bounds.rows()) {
        let range = image.full().row(y, bounds);
        for ((v, &bit), p) in row
            .iter_mut()
            .zip(&mask[range.clone()])
            .zip(&image.pixels[range])
        {
            *v = u8::from(bit != 0 && p[1] < level);
        }
    }
    let mut parts = Vec::new();
    scan(&mut ink, bounds.w, Neighbors::Eight, min, |p, _| {
        if parts.len() >= 32768 {
            return None;
        }
        parts.push(p.in_frame(bounds));
        Some(())
    })?;
    Some(parts)
}

pub fn printed(width: usize, src: &[u8], mask: &[u8]) -> Option<usize> {
    let image = Image::new(width, src)?;
    if image.pixels.len() != mask.len() {
        return None;
    }
    // Both thresholds ignore unselected pixels. Keep global coordinates
    // and scanline order while labelling just the nonempty window.
    let Some(bounds) = mask_bounds(mask, width, image.full())? else {
        return Some(0);
    };
    let mut candidates = parts(image, mask, bounds, 172, 1)?;
    if candidates.len() <= 12 {
        candidates.sort_by_key(|p| Reverse(p.area));
        if pause(&candidates) {
            return Some(1);
        }
    }
    let mut glyphs = Vec::new();
    for &p in &candidates {
        let (w, h) = (p.width(), p.height());
        if p.area >= 18
            && (6..=43).contains(&w)
            && (8..=50).contains(&h)
            && w as f64 > 0.35 * h as f64
            && (w as f64) < 1.6 * h as f64
        {
            glyphs.push(p);
            if glyphs.len() > 240 {
                return Some(0);
            }
        }
    }
    glyphs.sort_by_key(|p| (p.top, Reverse(p.area)));
    if handwritten(&glyphs) || columns(&glyphs) {
        return Some(1);
    }
    if !(4..=70).contains(&candidates.len()) {
        return Some(0);
    }
    Some(usize::from(accent(&parts(image, mask, bounds, 122, 4)?)))
}
