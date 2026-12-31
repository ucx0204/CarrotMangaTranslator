//! Contrast and continuity checks for narrow captions. The composite and
//! feather constraint have separate radii, both from the original selection.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dialogue::packed::PackedRows,
    masks::distances,
    ownership::length,
    stroke::enclosed,
};
mod surface;
pub(crate) use surface::Print;

// Horizontal reach at each successive row offset, using one unit per
// straight step and sqrt(2) for a diagonal. The two integer upper bounds
// used for the art and white bands are strict.
const NEAR: [usize; 2] = [1, 1];
const DARK_EDGE: [usize; 4] = [3, 2, 2, 0];
const PALE_EDGE: [usize; 4] = [3, 3, 2, 1];
const WHITE_BAND: [usize; 4] = [3, 3, 3, 2];
const COMPOSITE: [usize; 5] = [4, 4, 3, 3, 1];
const INNER: [usize; 6] = [5, 4, 4, 3, 2, 0];
const CONSTRAINT: [usize; 7] = [6, 6, 5, 5, 5, 4, 1];
const OUTER: [usize; 10] = [9, 9, 9, 8, 8, 7, 7, 7, 4, 2];
type Strokes = PackedRows<3>;
type Selection = PackedRows<9>;

enum Edge {
    Dark,
    Pale,
}

impl Print<'_> {
    fn band<const N: usize>(
        &self,
        ink: &PackedRows<N>,
        window: Rect,
        bits: impl Fn(usize, usize) -> u64,
        mut sample: impl FnMut(u8),
    ) -> usize {
        let mut seen = 0;
        ink.visit(window, bits, |x, y| {
            seen += 1;
            sample(self.level(x, y));
        });
        seen
    }

    fn edge(&self, window: Rect, runs: &[Run], edge: Edge, sample: impl FnMut(u8)) -> usize {
        let mut stroke = Strokes::new(window.w, window.h);
        stroke.add_runs(runs, self.bounds.w, window.x, window.y);
        self.band(
            &stroke,
            window,
            |y, col| match edge {
                Edge::Dark => stroke.grown(y, col, DARK_EDGE) & !(stroke.line(y)[col] >> 3),
                Edge::Pale => stroke.grown(y, col, PALE_EDGE) & !stroke.grown(y, col, NEAR),
            },
            sample,
        )
    }

    fn pale_border(&self, part: Component, runs: &[Run]) -> bool {
        let window = part.padded(self.bounds.w, self.bounds.h, 4);
        let mut pale = 0usize;
        let seen = self.edge(window, runs, Edge::Pale, |v| pale += usize::from(v > 222));
        seen != 0 && pale as f64 >= 0.63 * seen as f64
    }

    fn ink(&self, dark: &mut [u8], ink: &mut Strokes) -> Option<bool> {
        self.seeds(dark, |v| v < 153);
        let total = self.count(dark);
        let (mut count, mut covered) = (0usize, 0usize);
        scan(dark, self.bounds.w, Neighbors::Eight, 5, |part, runs| {
            if !(2..=30).contains(&part.width()) || !(2..=32).contains(&part.height()) {
                return Some(());
            }
            let hits = self.overlap(runs);
            if hits as f64 >= 0.76 * part.area as f64 && self.pale_border(part, runs) {
                ink.add_runs(runs, self.bounds.w, 0, 0);
                covered += hits;
                count += 1;
            }
            Some(())
        })?;
        Some(count >= 14 && covered as f64 >= 0.86 * total as f64)
    }

    fn continuous(&self, ink: &Strokes) -> bool {
        let mut white = 0usize;
        let band = self.band(
            ink,
            self.local(),
            |y, col| ink.grown(y, col, WHITE_BAND) & !ink.grown(y, col, NEAR),
            |v| white += usize::from(v > 215),
        );
        band > 0 && white as f64 >= 0.9 * band as f64
    }

    fn local(&self) -> Rect {
        Rect {
            x: 0,
            y: 0,
            ..self.bounds
        }
    }

    fn frame(&self, out: &mut [u8], constraint: &mut [u8]) -> bool {
        let selected = Selection::from_region(self.mask, self.bounds);
        let mut art = 0usize;
        let outer = self.band(
            &selected,
            self.local(),
            |y, col| selected.grown(y, col, OUTER) & !selected.grown(y, col, INNER),
            |v| art += usize::from(v < 195),
        );
        if outer == 0 || (art as f64) < 0.09 * outer as f64 {
            return false;
        }
        for (y, line) in out.chunks_exact_mut(self.bounds.w).enumerate() {
            for (col, row) in line.chunks_mut(Selection::SPAN).enumerate() {
                let begin = y * self.bounds.w + col * Selection::SPAN;
                let inner = selected.grown(y, col, COMPOSITE);
                let outer = selected.grown(y, col, CONSTRAINT);
                for (i, v) in row.iter_mut().enumerate() {
                    *v = ((inner >> i) & 1) as u8;
                    constraint[begin + i] = ((outer >> i) & 1) as u8;
                }
            }
        }
        true
    }
}

pub fn envelope(
    width: usize,
    gray: &[u8],
    mask: &[u8],
    out: &mut [u8],
    constraint: &mut [u8],
) -> Option<usize> {
    Print::new(width, gray, mask)?.envelope(out, constraint)
}

impl Print<'_> {
    pub(crate) fn envelope(&self, out: &mut [u8], constraint: &mut [u8]) -> Option<usize> {
        if out.len() != self.bounds.pixels()?
            || out.len() > 2_000_000
            || constraint.len() != out.len()
        {
            return None;
        }
        // Reject individual letters and the continuous white band before
        // building either output. Only the bank uses the larger halo.
        {
            let mut ink = Strokes::new(self.bounds.w, self.bounds.h);
            if !self.ink(out, &mut ink)? || !self.continuous(&ink) {
                return Some(0);
            }
        }
        Some(usize::from(self.frame(out, constraint)))
    }
}

struct Face {
    part: Component,
    selected: f64,
    runs: Vec<Run>,
}

impl Face {
    fn proportions(p: Component) -> bool {
        let (w, h) = (p.width(), p.height());
        w.min(h) >= 7
            && w.max(h) <= 140
            && p.area as f64 >= 0.35 * w as f64 * h as f64
            && w <= 3 * h
            && h <= 3 * w
    }

    fn measure(
        page: &Print<'_>,
        part: Component,
        runs: &[Run],
        peers: &mut Vec<Self>,
    ) -> Option<()> {
        if !Self::proportions(part) || part.margin(page.bounds.w, page.bounds.h) < 5 {
            return Some(());
        }
        let selected = page.overlap(runs);
        if (selected as f64) < 0.07 * part.area as f64 {
            return Some(());
        }
        let edge = part.padded(page.bounds.w, page.bounds.h, 5);
        let (mut dark, mut medium) = (0usize, 0usize);
        let band = page.edge(edge, runs, Edge::Dark, |v| {
            dark += usize::from(v < 120);
            medium += usize::from(v < 190);
        });
        if band != 0 && dark as f64 >= 0.45 * band as f64 && medium as f64 >= 0.69 * band as f64 {
            peers.push(Self {
                part,
                selected: selected as f64 / part.area as f64,
                runs: runs.to_vec(),
            });
        }
        Some(())
    }

    fn span(&self) -> f64 {
        self.part.width().max(self.part.height()) as f64
    }

    fn near(&self, peer: &Self) -> bool {
        let (a, b) = (self.part, peer.part);
        let dx = a
            .left
            .saturating_sub(b.right)
            .max(b.left.saturating_sub(a.right));
        let dy = a
            .top
            .saturating_sub(b.bottom)
            .max(b.top.saturating_sub(a.bottom));
        let span = self.span();
        peer.span() >= 0.45 * span
            && peer.span() <= 3. * span
            && length(dx as f64, dy as f64) <= 2. * span
    }

    fn add(&self, page: &Print<'_>, out: &mut [u8]) -> Option<()> {
        let edge = self.part.padded(page.bounds.w, page.bounds.h, 5);
        let local = self.part.rect();
        let filled = enclosed(&local.raster(&self.runs, page.bounds.w)?, local.w)?;
        let mut data = plane(edge.pixels()?)?;
        for (y, row) in filled.chunks_exact(local.w).enumerate() {
            let offset = (y + 5) * edge.w + 5;
            data[offset..offset + local.w].copy_from_slice(row);
        }
        let radius = (0.16 * self.span()).clamp(2., 4.6);
        for (i, d) in distances(&data, edge.w)?.into_iter().enumerate() {
            if f64::from(d) <= radius {
                out[edge.index(i, page.bounds.w)] = 1;
            }
        }
        Some(())
    }
}

pub fn white_print(width: usize, gray: &[u8], mask: &[u8], out: &mut [u8]) -> Option<usize> {
    Print::new(width, gray, mask)?.white_print(out)
}

impl Print<'_> {
    pub(crate) fn white_print(&self, out: &mut [u8]) -> Option<usize> {
        if out.len() != self.bounds.pixels()? || out.len() > 1_300_000 {
            return None;
        }
        self.seeds(out, |v| v >= 233);
        let mut parts = Vec::new();
        scan(out, self.bounds.w, Neighbors::Eight, 42, |part, runs| {
            Face::measure(self, part, runs, &mut parts)
        })?;
        let peers: Vec<_> = parts.iter().filter(|p| p.selected >= 0.92).collect();
        if peers.len() < 2 {
            return Some(0);
        }
        // scan clears every run, including those below the area threshold.
        let mut found = false;
        for face in &parts {
            if face.selected <= 0.8 && peers.iter().filter(|p| face.near(p)).nth(1).is_some() {
                face.add(self, out)?;
                found = true;
            }
        }
        Some(usize::from(found))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_caption_threshold_matches_the_original_distance_grid() {
        for w in [1, 2, 11, 45, 46, 47, 57, 58, 59, 92, 93, 157] {
            let h = 53;
            let mut mask = vec![0u8; w * h];
            for i in (0..w * h).step_by(137) {
                let n = (w - i % w).min(1 + i % 5);
                mask[i..i + n].fill(if i % 2 == 0 { 1 } else { 255 });
            }
            let distance = distances(&mask, w).unwrap();
            let bounds = Rect { x: 0, y: 0, w, h };
            let r = crate::white_paper::Region {
                bounds,
                data: &mask,
            };
            let ink = Strokes::from_region(r, bounds);
            let selected = Selection::from_region(r, bounds);
            for (i, &d) in distance.iter().enumerate() {
                let (x, y) = (i % w, i / w);
                let c = x / Strokes::SPAN;
                let stroke = |bits: u64| (bits >> (x % Strokes::SPAN)) & 1 != 0;
                assert_eq!(stroke(ink.grown(y, c, NEAR)), d < 1.8);
                assert_eq!(stroke(ink.grown(y, c, DARK_EDGE)), d <= 3.);
                assert_eq!(stroke(ink.grown(y, c, PALE_EDGE)), d <= 3.5);
                assert_eq!(stroke(ink.grown(y, c, WHITE_BAND)), d < 4.);
                let c = x / Selection::SPAN;
                let plate = |bits: u64| (bits >> (x % Selection::SPAN)) & 1 != 0;
                assert_eq!(plate(selected.grown(y, c, COMPOSITE)), f64::from(d) <= 4.8);
                assert_eq!(plate(selected.grown(y, c, CONSTRAINT)), f64::from(d) <= 6.8);
                assert_eq!(plate(selected.grown(y, c, INNER)), d <= 5.);
                assert_eq!(plate(selected.grown(y, c, OUTER)), d < 10.);
            }
        }
    }
}
