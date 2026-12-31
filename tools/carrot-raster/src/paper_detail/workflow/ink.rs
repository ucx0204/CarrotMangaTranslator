//! Separate closed, detector-supported strokes from panel rules and
//! neighbouring artwork. Never discard unselected islands from the
//! guard mask, even if too small for the component visitor.
use super::{Field, Stock};
use crate::{
    components::{Component, Neighbors, Run, scan},
    masks::dilate_disk,
    ownership::length,
    rgba::spread,
};

fn foreground(f: &Field<'_>, stock: &Stock, colours: &[[u8; 3]], data: &mut [u8]) {
    let w = f.bounds.w;
    match stock {
        Stock::Neutral | Stock::Reverse => {
            let reverse = matches!(stock, Stock::Reverse);
            for (out, &v) in data.iter_mut().zip(f.gray) {
                *out = u8::from(if reverse { 255 - v < 150 } else { v < 150 });
            }
        }
        Stock::Rule => {
            for (i, out) in data.iter_mut().enumerate() {
                *out = u8::from(f.gray[i] < 175.min(colours[i % w][0] - 40));
            }
        }
        Stock::Solid | Stock::Strips => {
            let solid = matches!(stock, Stock::Solid);
            let threshold = if solid && colours[0].iter().all(|&v| v < 220) {
                100
            } else {
                67
            };
            for (i, out) in data.iter_mut().enumerate() {
                let sample = colours[if solid { 0 } else { i / w }];
                *out = u8::from(spread(f.at(i), sample) > threshold);
            }
        }
        Stock::Lit => {
            for (i, out) in data.iter_mut().enumerate() {
                *out = u8::from(f.at(i)[1] < 115);
            }
        }
        Stock::Ramp(_) => (),
    }
}

fn framed_gauge(f: &Field<'_>, part: Component, runs: &[Run]) -> bool {
    let (w, h) = (part.width(), part.height());
    if f.gray.is_empty()
        || w < 50.max(4 * h)
        || (w as f64) < 0.28 * f.word.w as f64
        || h < 8
        || part.area as f64 > (w * h) as f64 * 0.89
        || h as f64 > 0.45 * f.word.h as f64
    {
        return false;
    }
    // Require long rails and both closed ends on the same component.
    let mut ends = vec![0u8; h];
    let (mut top, mut bottom) = (false, false);
    for run in runs {
        let range = run.range();
        let row = range.start / f.bounds.w - part.top;
        let x = range.start % f.bounds.w - part.left;
        if range.len() as f64 >= w as f64 * 0.93 {
            top |= row < 3;
            bottom |= row >= h - 3;
        }
        ends[row] |= u8::from(x < 3) | (u8::from(x + range.len() >= w - 2) << 1);
    }
    top && bottom && ends.iter().filter(|&&v| v == 3).count() as f64 >= h as f64 * 0.85
}

fn panel_rule(f: &Field<'_>, part: Component, runs: &[Run]) -> bool {
    let (w, h) = (part.width() as f64, part.height() as f64);
    if (part.width() == f.bounds.w || part.height() == f.bounds.h)
        && w.min(h) <= f.em * 0.25
        && part.area as f64 >= 0.96 * w * h
    {
        return true;
    }
    if w.min(h) < 0.4 * f.em || length(w, h) < 1.3 * f.em {
        return false;
    }
    let (mut rising, mut falling) = (0., 0.);
    let threshold = part.area as f64 * 0.1;
    for run in runs {
        let range = run.range();
        let v = ((range.start / f.bounds.w - part.top) as f64 + 0.5) / h;
        for i in range {
            let u = ((i % f.bounds.w - part.left) as f64 + 0.5) / w;
            rising += (u + v - 1.).abs();
            falling += (u - v).abs();
        }
        if rising >= threshold && falling >= threshold {
            return false;
        }
    }
    true
}

#[derive(Default)]
struct Support {
    inside: usize,
    marked: usize,
    nearby: usize,
    owned: usize,
}

impl Support {
    fn read(f: &Field<'_>, runs: &[Run], halo: &[u8]) -> Self {
        let mut support = Self::default();
        for run in runs {
            let range = run.range();
            let y = range.start / f.bounds.w;
            for i in range {
                let x = i - y * f.bounds.w;
                support.inside += usize::from(f.word.contains(x, y, 0));
                support.marked += usize::from(f.mark[i]);
                support.nearby += usize::from(halo[i]);
                support.owned += usize::from(f.allowed(x, y));
            }
        }
        support
    }

    fn stroke(&self, part: Component, em: f64) -> bool {
        let area = part.area as f64;
        if self.marked as f64 >= area * 0.45 {
            return true;
        }
        // A dot or the start of a line can sit partly outside the detector.
        let (w, h) = (part.width() as f64, part.height() as f64);
        let span = w.max(h);
        let dot = span <= em * 0.22 && area >= 0.64 * w * h;
        self.inside == part.area
            && self.owned == part.area
            && self.nearby as f64 >= area * 0.8
            && self.marked > 0
            && (dot || (span >= em * 0.35 && self.marked as f64 >= area / 3.))
    }

    /// A crop at the actual page boundary can end midway through a
    /// character. The last row must still belong to the original word.
    fn border_stroke(&self, part: Component, em: f64) -> bool {
        let (w, h) = (part.width(), part.height());
        self.inside == part.area
            && self.owned * 10 >= 9 * part.area
            && self.marked * 100 >= 84 * part.area
            && w.min(h) as f64 >= (em * 0.30).max(6.)
            && part.area * 10 >= w * h
    }

    fn belongs(&self, f: &Field<'_>, part: Component, stock: &Stock, edge: bool) -> bool {
        let (area, marked, inside) = (part.area as f64, self.marked as f64, self.inside as f64);
        let owned = self.owned as f64;
        let detached = owned >= area * 0.88
            || (owned >= area * 0.8 && marked > 0.9 * area && self.inside == part.area);
        if !edge && (!part.interior(f.bounds.w, f.bounds.h) || !detached) {
            return false;
        }
        if stock.colour() {
            // A title may switch ink colour, leaving an isolated letter.
            return inside >= 0.56 * area
                && part.height() <= f.word.h + 4
                && part.width() <= f.word.w + 4
                && (self.nearby > 0 || area >= f.em * f.em * 0.06);
        }
        let height = if matches!(stock, Stock::Rule) {
            4.
        } else {
            2.5
        };
        self.stroke(part, f.em)
            && (inside >= area * 0.5 || marked >= area * 0.9)
            && part.width() as f64 <= f.em * 2.
            && part.height() as f64 <= f.em * height
    }
}

pub(super) fn select(
    f: &Field<'_>,
    stock: &Stock,
    ink: &mut [u8],
    data: &mut [u8],
    work: &mut [u8],
    colours: &[[u8; 3]],
) -> Option<bool> {
    let w = f.bounds.w;
    let colour = stock.colour();
    foreground(f, stock, colours, data);
    // The scanner consumes its input. Label all foreground as unselected
    // until a component has passed evidence, ownership and shape checks.
    for (out, &v) in ink.iter_mut().zip(data.iter()) {
        *out = 2 * v;
    }
    let radius = (if colour { 0.23 } else { 0.16 } * f.em).round().min(9.) as usize;
    dilate_disk(f.mark, w, radius, work);
    let (mut seen, mut matched, mut strokes) = (0, 0, 0);
    let minimum = if colour { 1 } else { 2 };
    scan(data, w, Neighbors::Eight, minimum, |part, runs| {
        if framed_gauge(f, part, runs) {
            return Some(());
        }
        let support = Support::read(f, runs, work);
        let edge =
            f.clipped && matches!(stock, Stock::Neutral) && support.border_stroke(part, f.em);
        if !colour && panel_rule(f, part, runs) {
            // A straight frame rule has an almost constant row width.
            // Only a taper inside the same detected word can be lettering.
            if !edge
                || runs
                    .iter()
                    .all(|r| r.range().len() * part.height() * 4 < part.area * 5)
            {
                return Some(());
            }
        }
        if colour || support.marked as f64 >= part.area as f64 * 0.25 {
            seen += support.marked;
        }
        if support.belongs(f, part, stock, edge) {
            matched += support.marked;
            strokes += usize::from(support.marked >= 3);
            for run in runs {
                ink[run.range()].fill(1);
            }
        }
        Some(())
    })?;
    let fraction = if colour { 0.99 } else { 0.92 };
    if matched < 24 || (matched as f64) < fraction * seen as f64 || (!colour && strokes < 3) {
        return Some(false);
    }
    for (v, other) in ink.iter_mut().zip(data.iter_mut()) {
        *other = *v >> 1;
        *v &= 1;
    }
    if !matches!(stock, Stock::Lit) {
        dilate_disk(data, w, 1, work);
    }
    Some(true)
}
