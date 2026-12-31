//! Contrast and continuity checks for narrow captions. The composite and
//! feather constraint have separate radii, both from the original selection.
use crate::{
    Component, Neighbors,
    components::{Run, plane, scan},
    masks::distances,
    ownership::length,
    stroke::{enclosed, ink_pixels, threshold},
};

struct Print<'a> {
    gray: &'a [u8],
    mask: &'a [u8],
    width: usize,
    height: usize,
}

impl<'a> Print<'a> {
    fn new(width: usize, gray: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        if width == 0
            || gray.is_empty()
            || !gray.len().is_multiple_of(width)
            || gray.len() > 2_000_000
            || gray.len() != mask.len()
        {
            return None;
        }
        Some(Self {
            width,
            height: gray.len() / width,
            gray,
            mask,
        })
    }

    fn pale_border(&self, part: Component, runs: &[Run]) -> Option<bool> {
        let window = part.padded(self.width, self.height, 4);
        let samples = window.raster(runs, self.width)?;
        let mut seen = 0;
        let mut pale = 0;
        for (i, d) in distances(&samples, window.w)?.into_iter().enumerate() {
            if !(1.8..=3.5).contains(&f64::from(d)) {
                continue;
            }
            pale += usize::from(self.gray[window.index(i, self.width)] > 222);
            seen += 1;
        }
        Some(seen != 0 && pale as f64 >= 0.63 * seen as f64)
    }

    fn ink(&self, ink: &mut [u8]) -> Option<bool> {
        let mut dark = threshold(self.gray, 153)?;
        let mut count = 0;
        ink.fill(0);
        scan(&mut dark, self.width, Neighbors::Eight, 5, |part, runs| {
            if !(2..=30).contains(&part.width()) || !(2..=32).contains(&part.height()) {
                return Some(());
            }
            let covered = ink_pixels(runs).filter(|&i| self.mask[i] != 0).count();
            if covered as f64 >= 0.76 * part.area as f64 && self.pale_border(part, runs)? {
                for run in runs {
                    ink[run.range()].fill(1);
                }
                count += 1;
            }
            Some(())
        })?;
        Some(count >= 14)
    }

    fn continuous(&self, ink: &[u8], selected: &[f32]) -> Option<bool> {
        let (mut covered, mut total, mut white, mut band, mut art, mut outer) = (0, 0, 0, 0, 0, 0);
        let distance = distances(ink, self.width)?;
        for (i, &d) in distance.iter().enumerate() {
            if self.gray[i] < 153 && self.mask[i] != 0 {
                total += 1;
                covered += usize::from(ink[i]);
            }
            if (2.0..4.).contains(&d) {
                band += 1;
                white += usize::from(self.gray[i] > 215);
            }
            if selected[i] > 5. && selected[i] < 10. {
                outer += 1;
                art += usize::from(self.gray[i] < 195);
            }
        }
        Some(
            covered as f64 >= 0.86 * total as f64
                && band > 0
                && white as f64 >= 0.9 * band as f64
                && outer > 0
                && art as f64 >= 0.09 * outer as f64,
        )
    }
}

pub fn envelope(
    width: usize,
    gray: &[u8],
    mask: &[u8],
    out: &mut [u8],
    constraint: &mut [u8],
) -> Option<usize> {
    let page = Print::new(width, gray, mask)?;
    if out.len() != mask.len() || constraint.len() != mask.len() {
        return None;
    }
    if !page.ink(out)? {
        return Some(0);
    }
    let selected = distances(mask, width)?;
    if !page.continuous(out, &selected)? {
        return Some(0);
    }
    for (i, d) in selected.into_iter().enumerate() {
        out[i] = u8::from(f64::from(d) <= 4.8);
        constraint[i] = u8::from(f64::from(d) <= 6.8);
    }
    Some(1)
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
        if !Self::proportions(part) || part.margin(page.width, page.height) < 5 {
            return Some(());
        }
        let selected = ink_pixels(runs).filter(|&i| page.mask[i] != 0).count();
        if (selected as f64) < 0.07 * part.area as f64 {
            return Some(());
        }
        let edge = part.padded(page.width, page.height, 5);
        let ink = edge.raster(runs, page.width)?;
        let (mut band, mut dark, mut medium) = (0, 0, 0);
        for (i, d) in distances(&ink, edge.w)?.into_iter().enumerate() {
            if d == 0. || d > 3. {
                continue;
            }
            band += 1;
            let v = page.gray[edge.index(i, page.width)];
            dark += usize::from(v < 120);
            medium += usize::from(v < 190);
        }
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
        let edge = self.part.padded(page.width, page.height, 5);
        let local = self.part.rect();
        let filled = enclosed(&local.raster(&self.runs, page.width)?, local.w)?;
        let mut data = plane(edge.pixels()?)?;
        for (y, row) in filled.chunks_exact(local.w).enumerate() {
            let offset = (y + 5) * edge.w + 5;
            data[offset..offset + local.w].copy_from_slice(row);
        }
        let radius = (0.16 * self.span()).clamp(2., 4.6);
        for (i, d) in distances(&data, edge.w)?.into_iter().enumerate() {
            if f64::from(d) <= radius {
                out[edge.index(i, page.width)] = 1;
            }
        }
        Some(())
    }
}

pub fn white_print(width: usize, gray: &[u8], mask: &[u8], out: &mut [u8]) -> Option<usize> {
    let page = Print::new(width, gray, mask)?;
    if out.len() != mask.len() || out.len() > 1_300_000 {
        return None;
    }
    let mut work: Vec<_> = gray.iter().map(|&v| u8::from(v >= 233)).collect();
    let mut parts = Vec::new();
    scan(&mut work, width, Neighbors::Eight, 42, |part, runs| {
        Face::measure(&page, part, runs, &mut parts)
    })?;
    let peers: Vec<_> = parts.iter().filter(|p| p.selected >= 0.92).collect();
    if peers.len() < 2 {
        return Some(0);
    }
    out.fill(0);
    let mut found = false;
    for face in &parts {
        if face.selected <= 0.8 && peers.iter().filter(|p| face.near(p)).nth(1).is_some() {
            face.add(&page, out)?;
            found = true;
        }
    }
    Some(usize::from(found))
}
