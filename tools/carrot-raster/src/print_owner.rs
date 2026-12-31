//! Restrict automatic lettering completion to the proven owner. In particular,
//! an opening to surrounding artwork is not an enclosed hole in the paper.
use crate::{
    components::{Neighbors, Run, plane, scan},
    flow::Size,
    masks::distances,
    pattern::{Frame, weighted_luma},
    stroke::{enclosed, frames, ink_pixels},
    windows::Rect,
};

struct Region<'a> {
    page: Frame<'a>,
    bounds: Rect,
    selected: Rect,
    detected: &'a [u8],
}

impl Region<'_> {
    fn exterior(&self, keyline: &[u8], out: &mut [u8]) -> Option<usize> {
        let width = self.bounds.w;
        let inside = enclosed(self.detected, width)?;
        let dist = distances(self.detected, width)?;
        let mut added = false;
        out.fill(0);
        for (i, bit) in out.iter_mut().enumerate() {
            if inside[i] != 0 || keyline[i] == 0 || dist[i] > 2. {
                continue;
            }
            let x = self.bounds.x + i % width;
            let y = self.bounds.y + i / width;
            if !self.selected.contains(x, y, 0) {
                continue;
            }
            let p = self.page.at(i);
            if p[3] == 255 && weighted_luma(p) > 136 * 256 {
                *bit = 1;
                added = true;
            }
        }
        Some(usize::from(added))
    }

    fn face(&self, runs: &[Run], count: usize, owned: &[u8], filled: &[u8]) -> bool {
        let (mut labeled, mut retained, mut holes, mut support) = (0usize, 0usize, 0usize, 0usize);
        for i in ink_pixels(runs) {
            labeled += usize::from(self.detected[i] != 0);
            retained += usize::from(owned[i] != 0);
            holes += usize::from(owned[i] == 0 && filled[i] != 0);
            support += usize::from(filled[i] != 0);
        }
        let fraction = |n: usize| n as f64 / count as f64;
        fraction(labeled) >= 0.9
            && fraction(retained) >= 0.28
            && fraction(holes) >= 0.06
            && fraction(support) >= 0.99
    }

    fn on_paper(&self, reach: &[f32]) -> bool {
        let (mut bank, mut paper) = (0usize, 0usize);
        for (i, &d) in reach.iter().enumerate() {
            if !(2.4..=5.4).contains(&f64::from(d)) || self.detected[i] != 0 {
                continue;
            }
            bank += 1;
            paper += usize::from(self.page.at(i)[1] >= 230);
        }
        bank >= 20 && paper as f64 >= 0.88 * bank as f64
    }

    fn holes(&self, owned: &[u8], out: &mut [u8]) -> Option<usize> {
        let width = self.bounds.w;
        let outside = |i: usize| self.detected[i] != 0 && owned[i] == 0;
        if !(0..owned.len()).any(outside) {
            return Some(0);
        }
        let filled = enclosed(owned, width)?;
        let hole = |i: usize| filled[i] != 0 && owned[i] == 0;
        if !(0..owned.len()).any(|i| outside(i) && hole(i)) {
            return Some(0);
        }
        let mut dark = plane(owned.len())?;
        for (bit, p) in dark.iter_mut().zip(self.page.lines().flatten()) {
            *bit = u8::from(p[1] < 166 && p[3] == 255);
        }
        out.fill(0);
        let mut found = false;
        scan(&mut dark, width, Neighbors::Eight, 12, |p, runs| {
            let b = self.bounds;
            let s = self.selected;
            if p.width().max(p.height()) > 75
                || b.x + p.left < s.x
                || b.y + p.top < s.y
                || b.x + p.right > s.x + s.w
                || b.y + p.bottom > s.y + s.h
            {
                return Some(());
            }
            if self.face(runs, p.area, owned, &filled) {
                for run in runs {
                    out[run.range()].fill(1);
                }
                found = true;
            }
            Some(())
        })?;
        if !found {
            return Some(0);
        }
        let reach = distances(out, width)?;
        if !self.on_paper(&reach) {
            return Some(0);
        }
        for (i, bit) in out.iter_mut().enumerate() {
            *bit = u8::from(hole(i) && reach[i] <= 3.5);
        }
        Some(1)
    }
}

pub fn extend(
    width: usize,
    page: &[u8],
    detected: &[u8],
    mask: &[u8],
    plan: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let size = Size::from_plane(detected.len(), width)?;
    if mask.len() != size.len() || out.len() != size.len() {
        return None;
    }
    let &[stride, mode, ref rects @ ..] = plan else {
        return None;
    };
    let page = Frame::view(page, stride as usize, width, size.len())?;
    let (bounds, selected) = frames(width, size.len(), rects)?;
    let region = Region {
        page,
        bounds,
        selected,
        detected,
    };
    match mode {
        0 => region.holes(mask, out),
        1 => region.exterior(mask, out),
        _ => None,
    }
}

#[derive(Default)]
struct Bank {
    ink: usize,
    labeled: usize,
    missing: usize,
    count: usize,
    paper: usize,
}
impl Bank {
    fn agrees(&self, pixels: usize) -> bool {
        self.ink >= 80
            && self.ink as f64 <= 0.35 * pixels as f64
            && self.labeled as f64 >= 0.93 * self.ink as f64
            && self.missing > 0
            && self.count as f64 >= 0.25 * pixels as f64
            && self.paper as f64 >= 0.985 * self.count as f64
    }
    fn clipped(
        &self,
        size: Size,
        strokes: &mut [u8],
        detected: &[u8],
        owned: &[u8],
    ) -> Option<bool> {
        let mut confirmed = 0;
        scan(strokes, size.w, Neighbors::Eight, 12, |p, runs| {
            if !p.interior(size.w, size.h) || p.width().max(p.height()) > 75 {
                return Some(());
            }
            let (mut labeled, mut retained, mut clipped) = (0usize, 0usize, 0usize);
            for i in ink_pixels(runs) {
                labeled += usize::from(detected[i] != 0);
                retained += usize::from(owned[i] != 0);
                clipped += usize::from(detected[i] != 0 && owned[i] == 0);
            }
            if labeled as f64 >= 0.85 * p.area as f64 && retained as f64 >= 0.65 * p.area as f64 {
                confirmed += clipped;
            }
            Some(())
        })?;
        Some(confirmed == self.missing)
    }
}
pub fn isolated(
    width: usize,
    page: &[u8],
    detected: &[u8],
    owned: &[u8],
    reach: &[f32],
    plan: &[u32],
) -> Option<usize> {
    let size = Size::from_plane(detected.len(), width)?;
    let &[stride] = plan else {
        return None;
    };
    if owned.len() != size.len() || reach.len() != size.len() {
        return None;
    }
    let page = Frame::view(page, stride as usize, width, size.len())?;
    let mut strokes = plane(size.len())?;
    let mut bank = Bank::default();
    for (i, &[b, g, r, a]) in page.lines().flatten().enumerate() {
        let min = b.min(g).min(r);
        if b.max(g).max(r) - min > 7 || a != 255 {
            return Some(0);
        }
        if min < 176 {
            strokes[i] = 1;
            bank.ink += 1;
            bank.labeled += usize::from(detected[i] != 0);
            bank.missing += usize::from(detected[i] != 0 && owned[i] == 0);
        }
        if reach[i] > 3.5 {
            bank.count += 1;
            bank.paper += usize::from(min >= 246);
        }
    }
    if !bank.agrees(size.len()) {
        return Some(0);
    }
    let accepted = bank.missing as f64 >= 0.03 * bank.ink as f64
        || bank.clipped(size, &mut strokes, detected, owned)?;
    Some(usize::from(accepted))
}
