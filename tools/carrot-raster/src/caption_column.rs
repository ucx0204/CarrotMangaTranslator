//! Follow a clipped handwritten column only when measured stroke widths and
//! the pitch of neighbouring detected strokes corroborate it.
use crate::{
    components::{Component, Neighbors, Run, scan},
    flow::Size,
    masks::distances,
    stroke::{ink_pixels, threshold},
    windows::Rect,
};

struct Stroke {
    rect: Rect,
    area: usize,
    coverage: f64,
    thickness: f64,
    runs: Vec<Run>,
}

impl Stroke {
    fn measure(part: Component, runs: &[Run], raw: &[u8], depth: &[f32]) -> Self {
        let mut hits = 0;
        let mut widths = Vec::with_capacity(part.area);
        for i in ink_pixels(runs) {
            hits += usize::from(raw[i] != 0);
            widths.push(depth[i]);
        }
        let index = (0.85 * widths.len() as f64) as usize;
        let thickness = f64::from(*widths.select_nth_unstable_by(index, f32::total_cmp).1);
        Self {
            rect: part.rect(),
            area: part.area,
            coverage: hits as f64 / part.area as f64,
            thickness,
            runs: runs.to_vec(),
        }
    }
    fn long(&self) -> f64 {
        self.rect.w.max(self.rect.h) as f64
    }
    fn short(&self) -> usize {
        self.rect.w.min(self.rect.h)
    }
    fn x(&self) -> f64 {
        self.rect.x as f64 + self.rect.w as f64 * 0.5
    }
    fn linked(&self, other: &Self, span: f64) -> bool {
        if std::ptr::eq(self, other) || (self.x() - other.x()).abs() >= 0.48 * span {
            return false;
        }
        let a = self.rect;
        let b = other.rect;
        let gap =
            a.y.saturating_sub(b.y + b.h)
                .max(b.y.saturating_sub(a.y + a.h));
        gap as f64 <= 0.45 * span
    }
    fn fits(&self, start: usize, span: f64, thickness: f64) -> bool {
        self.x() < start as f64 + 0.6 * span
            && self.coverage < 0.62
            && (self.thickness - thickness).abs() <= 0.55f64.max(0.24 * thickness)
            && self.long() <= 1.8 * span
            && self.area as f64 >= 0.68 * span
    }
}

fn middle(mut values: Vec<f64>) -> f64 {
    let pivot = values.len() / 2;
    *values.select_nth_unstable_by(pivot, f64::total_cmp).1
}

fn restore(parts: Vec<Stroke>, start: usize, out: &mut [u8]) -> Option<usize> {
    let mut widths = Vec::new();
    let mut spans = Vec::new();
    for part in &parts {
        if part.coverage >= 0.65 && part.short() >= 6 {
            widths.push(part.thickness);
            spans.push(part.long());
        }
    }
    if widths.len() < 7 {
        return Some(0);
    }
    let (thickness, span) = (middle(widths), middle(spans));
    if span < 9. || thickness < 1.4 {
        return Some(0);
    }
    let edge: Vec<_> = parts
        .iter()
        .filter(|p| p.fits(start, span, thickness))
        .collect();
    let clipped: Vec<_> = edge
        .iter()
        .copied()
        .filter(|p| p.coverage >= 0.08 && p.short() >= 3)
        .collect();
    // Avoid a quadratic scan on pathological scans of patterned panels.
    if edge.len() * clipped.len() > 1_000_000 {
        return None;
    }
    let mut added = false;
    out.fill(0);
    for part in edge {
        if clipped.iter().any(|q| part.linked(q, span)) {
            for run in &part.runs {
                out[run.range()].fill(1);
            }
            added = true;
        }
    }
    Some(usize::from(added))
}

pub fn column(
    width: usize,
    gray: &[u8],
    raw: &[u8],
    plan: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let size = Size::from_plane(raw.len(), width)?;
    let rect = Rect::read(plan)?;
    let start = *plan.get(4)? as usize;
    if gray.len() != raw.len()
        || out.len() != raw.len()
        || start >= width
        || !rect.inside(width, size.h)
    {
        return None;
    }
    let mut dark = threshold(gray, 146)?;
    for (v, &m) in out.iter_mut().zip(&dark) {
        *v = 1 - m;
    }
    let depth = distances(out, width)?;
    let mut parts = Vec::new();
    scan(&mut dark, width, Neighbors::Eight, 20, |p, runs| {
        if p.left + 2 >= rect.x
            && p.top + 2 >= rect.y
            && p.right <= rect.x + rect.w + 2
            && p.bottom <= rect.y + rect.h + 2
            && (p.width().max(p.height()) as f64) < 0.42 * rect.w as f64
        {
            if parts.len() >= 16_384 {
                return None;
            }
            parts.push(Stroke::measure(p, runs, raw, &depth));
        }
        Some(())
    })?;
    restore(parts, start, out)
}
