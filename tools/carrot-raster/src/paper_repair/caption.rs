//! Complete a vertically printed cell cut by the detector's lower edge.
//! The model already saw the whole image. Admit only new pixels within
//! the original constraint, leaving its stencil and the old mask alone.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
    masks::distances,
    pattern::{Frame, rounded_luma},
    stroke::ink_pixels,
    white_paper::Region,
};

struct Piece {
    part: Component,
    seen: usize,
    kept: usize,
    last: isize,
    runs: Vec<Run>,
}

impl Piece {
    // A vertical caption can have a horizontal OCR orientation. Check the
    // positions of two printed neighbours, independently of that flag.
    fn target(&self, em: f64, edge: f64, parts: &[Self]) -> bool {
        let p = self.part;
        let w = p.width() as f64;
        let h = p.height() as f64;
        let area = p.area as f64;
        h >= 0.6 * em
            && h <= 1.25 * em
            && w >= 0.32 * h
            && w <= h
            && area >= 0.08 * h * h
            && self.seen as f64 >= 0.18 * area
            && (self.seen as f64) < 0.7 * area
            && self.kept as f64 >= 0.61 * area
            && (self.last as f64) < 0.68 * h
            && (p.bottom as f64 - edge).abs() < 0.42 * h
            && [1., 2.].iter().all(|&row| {
                parts.iter().any(|q| {
                    let r = q.part;
                    r.height() as f64 >= 0.55 * h
                        && r.height() as f64 <= 1.28 * h
                        && r.width() as f64 >= 0.4 * h
                        && q.seen as f64 >= 0.65 * r.area as f64
                        && (p.left.abs_diff(r.left) as f64) < 0.42 * h
                        && (p.top as f64 - r.top as f64 - 1.12 * row * h).abs() < 0.4 * h
                })
            })
    }

    fn in_cell(&self, cell: Component) -> bool {
        let (x, y, h) = (cell.left as f64, cell.top as f64, cell.height() as f64);
        let r = self.part;
        r.top as f64 >= y - 0.1 * h
            && r.bottom as f64 <= y + 1.12 * h
            && r.left as f64 >= x - 0.12 * h
            && (r.right as f64) < x + 1.2 * h
    }

    fn anchored(&self, cell: Component, parts: &[Self]) -> bool {
        let p = self.part;
        if self.seen as f64 >= 0.18 * p.area as f64 || (self.kept == p.area && self.seen > 0) {
            return true;
        }
        // A detached lower stroke needs another registered piece above
        // it, within the very same cell.
        let h = cell.height() as f64;
        p.width() as f64 >= 0.27 * h
            && p.height() as f64 >= 0.2 * h
            && p.top as f64 > cell.top as f64 + 0.45 * h
            && (p.bottom.abs_diff(cell.bottom) as f64) < 0.2 * h
            && parts.iter().any(|q| {
                let r = q.part;
                q.seen > 0
                    && q.kept == r.area
                    && r.left as f64 >= cell.left as f64 + 0.25 * h
                    && r.left < p.right
                    && r.right > p.left
                    && r.bottom <= p.top
            })
    }
}

struct Field<'a> {
    page: Frame<'a>,
    frame: Rect,
    model: Region<'a>,
    allowed: Region<'a>,
    current: Region<'a>,
}

impl Field<'_> {
    fn monochrome(&self, out: &mut [u8]) -> bool {
        let f = self.frame;
        for (y, line) in f.rows().zip(out.chunks_exact_mut(f.w)) {
            for (i, bit) in line.iter_mut().enumerate() {
                let pixel = self.page.pixel(f.x + i, y);
                let &[b, g, r, a] = pixel;
                if a != 255 || b.max(g).max(r) - b.min(g).min(r) > 16 {
                    return false;
                }
                *bit = u8::from(rounded_luma(pixel) < 146);
            }
        }
        true
    }

    fn measure(&self, p: Component, runs: &[Run]) -> Option<Piece> {
        let f = self.frame;
        if p.width() > 74
            || p.height() > 74
            || (p.area as f64) < 0.095 * p.width() as f64 * p.height() as f64
            || p.margin(f.w, f.h) < 4
        {
            return None;
        }
        let (mut kept, mut seen, mut total, mut last) = (0, 0, 0usize, -1);
        for i in ink_pixels(runs) {
            let x = f.x + i % f.w;
            let y = f.y + i / f.w;
            if !self.allowed.contains(x, y) {
                return None;
            }
            total += usize::from(rounded_luma(self.page.pixel(x, y)));
            kept += usize::from(self.current.contains(x, y));
            if self.model.contains(x, y) {
                seen += 1;
                // Scan runs are connected order, not necessarily by row.
                last = last.max((i / f.w - p.top) as isize);
            }
        }
        if total > 72 * p.area {
            return None;
        }
        Some(Piece {
            part: p,
            kept,
            seen,
            last,
            runs: runs.to_vec(),
        })
    }

    fn patch(&self, out: &mut [u8], height: f64) -> Option<usize> {
        let f = self.frame;
        let d = distances(out, f.w)?;
        let radius = 7_f64.min(0.24 * height);
        let (mut pale, mut ring, mut added) = (0usize, 0usize, 0usize);
        for (i, bit) in out.iter_mut().enumerate() {
            let dist = f64::from(d[i]);
            let mark = *bit != 0;
            *bit = 0;
            if dist > radius && dist > 3.25 {
                continue;
            }
            let x = f.x + i % f.w;
            let y = f.y + i / f.w;
            let gray = rounded_luma(self.page.pixel(x, y));
            if dist > 1. && dist <= 3.25 {
                ring += 1;
                pale += usize::from(gray > 210);
            }
            if dist <= radius
                && !self.current.contains(x, y)
                && self.allowed.contains(x, y)
                && (mark || (dist <= 1.5 && gray > 90) || gray > 192)
            {
                *bit = 1;
                added += 1;
            }
        }
        Some(usize::from(
            pale as f64 > 0.85 * ring as f64 && added as f64 > 0.025 * height * height,
        ))
    }
}

pub fn complete(
    width: usize,
    page: &[u8],
    masks: (&[u8], &[u8], &[u8]),
    plan: &[u32],
    params: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let page = Frame::page(page, width)?;
    let frame = Rect::read(plan)?;
    let &[em, edge] = params else { return None };
    if plan.len() != 16
        || !em.is_finite()
        || !edge.is_finite()
        || !frame.inside(width, page.h)
        || frame.pixels()? != out.len()
        || out.len() > 512 * 1024
    {
        return None;
    }
    let field = Field {
        page,
        frame,
        model: Region::read(width, page.h, masks.0, &plan[4..])?,
        allowed: Region::read(width, page.h, masks.1, &plan[8..])?,
        current: Region::read(width, page.h, masks.2, &plan[12..])?,
    };
    if !field.monochrome(out) {
        return Some(0);
    }
    let mut parts = Vec::new();
    // The scan consumes the threshold plane. Reuse that storage for the
    // accepted pieces and finally for the additional mask.
    scan(out, frame.w, Neighbors::Eight, 8, |part, runs| {
        if parts.len() <= 180
            && let Some(p) = field.measure(part, runs)
        {
            parts.push(p);
        }
        Some(())
    })?;
    if parts.len() > 180 {
        return Some(0);
    }
    let mut candidates = parts.iter().filter(|p| p.target(em, edge, &parts));
    let Some(cell) = candidates.next().map(|q| q.part) else {
        return Some(0);
    };
    if candidates.next().is_some() {
        return Some(0);
    }
    parts.retain(|p| p.in_cell(cell));
    for p in &parts {
        if p.anchored(cell, &parts) {
            for run in &p.runs {
                out[run.range()].fill(1);
            }
        }
    }
    field.patch(out, cell.height() as f64)
}
