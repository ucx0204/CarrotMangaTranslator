//! A clipped crossbar can belong to a taller glyph. Confirm the closed
//! paper first. There must be one supported cap and five more letters.
use super::Stock;
use crate::{
    Component, Neighbors, boundary_distances,
    components::{Run, plane, scan},
    dilate_disk, fill_enclosed,
    paper_repair::letter_body,
    stroke::{contour, ink_pixels},
};

fn overlap(runs: &[Run], mask: &[u8]) -> usize {
    ink_pixels(runs).map(|i| usize::from(mask[i])).sum()
}

impl Stock<'_> {
    fn observed(&self) -> Option<usize> {
        let mut ink = 0usize;
        let mut dark = 0usize;
        for (i, &bit) in self.core.iter().enumerate() {
            if bit == 0 {
                continue;
            }
            if self.owner[i] == 0 {
                return None;
            }
            ink += 1;
            dark += usize::from(self.gray[i] < 155);
        }
        let limit = 0.28 * self.word.w as f64 * self.word.h as f64;
        (ink >= 420 && ink as f64 <= limit && dark as f64 >= 0.52 * ink as f64).then_some(ink)
    }

    fn closed_sheet(&self, ink: usize, scratch: &mut [u8], inside: &mut [u8]) -> Option<bool> {
        let (w, h) = (self.frame.w, self.frame.h);
        for (i, v) in scratch.iter_mut().enumerate() {
            *v = u8::from(self.gray[i] >= 230 || self.core[i] != 0);
        }
        let minimum = (ink as f64 * 2.2).ceil() as usize;
        scan(scratch, w, Neighbors::Eight, minimum, |p, runs| {
            if p.interior(w, h)
                && p.area as f64 >= 0.52 * p.width() as f64 * p.height() as f64
                && overlap(runs, &self.core) == ink
                && overlap(runs, &self.owner) as f64 >= 0.96 * p.area as f64
            {
                for run in runs {
                    inside[run.range()].fill(1);
                }
            }
            Some(())
        })?;
        let (mut paper, mut pure) = (0usize, 0usize);
        for (i, &bit) in inside.iter().enumerate() {
            if bit == 0 || self.core[i] != 0 {
                continue;
            }
            paper += 1;
            pure += usize::from(self.gray[i] >= 248);
        }
        if paper == 0 || (pure as f64) < 0.928 * paper as f64 {
            return Some(false);
        }
        fill_enclosed(inside, w, scratch).then_some(())?;
        dilate_disk(scratch, w, 3, inside).then_some(())?;
        let mut distance = vec![0.; inside.len()];
        boundary_distances(inside, w, &mut distance).then_some(())?;
        for (v, d) in inside.iter_mut().zip(distance) {
            if d <= 3. {
                *v = 0;
            }
        }
        Some(true)
    }

    fn cap(&self, p: Component, registered: usize, above: usize) -> bool {
        let w = p.width() as f64;
        let h = p.height() as f64;
        let area = p.area as f64;
        w.min(h) >= 0.5 * self.em
            && w.max(h) <= 1.4 * self.em
            && area >= 0.09 * self.em * self.em
            && area < 0.65 * w * h
            && registered as f64 >= 0.28 * area
            && above as f64 >= 0.12 * area
            && (above as f64) < 0.64 * area
    }

    fn characters(&self, inside: &[u8], scratch: &mut [u8], ink: &mut [u8]) -> Option<bool> {
        let w = self.frame.w;
        for (i, v) in scratch.iter_mut().enumerate() {
            *v = u8::from(inside[i] != 0 && self.gray[i] < 212);
        }
        let (mut caps, mut bodies, mut valid) = (0, 0, true);
        scan(scratch, w, Neighbors::Eight, 1, |p, runs| {
            if !valid {
                return Some(());
            }
            let (mut above, mut registered) = (0, 0);
            for i in ink_pixels(runs) {
                let x = self.frame.x + i % w;
                let y = self.frame.y + i / w;
                // The eroded sheet has an empty outer ring. Its 1px
                // clearance test is exactly the four axial neighbours.
                if !self.word.contains(x, y, 0) || contour(inside, w, i) {
                    valid = false;
                    return Some(());
                }
                above += usize::from(y < self.print_y);
                registered += usize::from(self.core[i]);
                ink[i] = 1;
            }
            if above > 0 {
                valid = self.cap(p, registered, above);
                caps += 1;
            } else if (registered as f64) < 0.2 * p.area as f64
                || p.width().max(p.height()) as f64 > 1.5 * self.em
            {
                valid = false;
            } else if letter_body(p) {
                valid = registered as f64 >= 0.58 * p.area as f64;
                bodies += 1;
            }
            Some(())
        })?;
        Some(valid && caps == 1 && bodies >= 5)
    }

    pub(super) fn clipped_cap(&self, out: &mut [u8]) -> Option<usize> {
        let Some(count) = self.observed() else {
            return Some(0);
        };
        let mut inside = plane(out.len())?;
        if !self.closed_sheet(count, out, &mut inside)? {
            return Some(0);
        }
        let mut ink = plane(out.len())?;
        if !self.characters(&inside, out, &mut ink)? {
            return Some(0);
        }
        let w = self.frame.w;
        dilate_disk(&ink, w, 6, out).then_some(())?;
        let (mut paper, mut bright) = (0usize, 0usize);
        for (i, v) in out.iter_mut().enumerate() {
            if inside[i] == 0 || contour(&inside, w, i) {
                *v = 0;
                continue;
            }
            if *v == 0 {
                paper += 1;
                bright += usize::from(self.gray[i] >= 250);
            }
            if self.gray[i] == 255 {
                *v = 0;
            }
        }
        Some(usize::from(
            paper as f64 >= ink.len() as f64 * 0.2 && bright as f64 >= 0.965 * paper as f64,
        ))
    }
}
