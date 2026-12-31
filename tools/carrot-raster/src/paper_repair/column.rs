//! Separate a vertical reading from an adjacent balloon rim. The original
//! paper, its registered strokes and the borrowed detector masks remain
//! read-only. The output is a local mask for a uniform white patch.
mod cap;
use super::letter_body;
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dialogue::{compact, repeated, ringing},
    masks::distances,
    paper_retry::neutral,
    pattern::Frame,
    print_columns::pause,
    project_mask,
    stroke::ink_pixels,
    white_paper::Region,
};
use std::cmp::Reverse;

struct Stock<'a> {
    frame: Rect,
    word: Rect,
    em: f64,
    print_y: usize,
    dense: bool,
    ellipsis: bool,
    cropped: &'a [u8],
    stride: usize,
    gray: Vec<u8>,
    core: Vec<u8>,
    owner: Vec<u8>,
}

#[derive(Default)]
struct Column {
    bodies: usize,
    rims: usize,
    marks: Vec<Component>,
}

impl Stock<'_> {
    fn printed(&self, part: Component, dark: usize, hits: usize) -> bool {
        let extent = part.width().max(part.height()) as f64;
        let area = part.area as f64;
        if extent > 1.8 * self.em {
            return false;
        }
        (hits as f64 >= 0.46 * area && dark as f64 >= 0.44 * area)
            || (self.dense
                && extent <= 0.46 * self.em
                && hits as f64 >= 0.24 * area
                && dark as f64 >= 0.36 * area)
    }

    fn separate(
        &self,
        column: &mut Column,
        part: Component,
        runs: &[Run],
        bridge: bool,
        ink: &mut [u8],
    ) -> bool {
        let f = self.frame;
        let (mut hits, mut dark, mut inside) = (0usize, 0usize, 0usize);
        for i in ink_pixels(runs) {
            inside += usize::from(self.word.contains(f.x + i % f.w, f.y + i / f.w, 0));
            hits += usize::from(self.core[i]);
            dark += usize::from(self.gray[i] < 145);
        }
        if hits == 0 && !bridge {
            if inside == 0 {
                return true;
            }
            if part.height() == f.h && part.width() < self.word.w && part.area >= self.word.h {
                column.rims += 1;
                return true;
            }
            return false;
        }
        if inside != part.area || (!bridge && !self.printed(part, dark, hits)) {
            return false;
        }
        for i in ink_pixels(runs) {
            if self.owner[i] == 0 {
                return false;
            }
            ink[i] = 1;
        }
        column.bodies += usize::from(letter_body(part));
        true
    }

    fn terminal(&self, part: Component) -> bool {
        let last = self.word.y + self.word.h;
        self.ellipsis
            && (part.top + self.frame.y) as f64 >= last as f64 - self.em
            && part.bottom + self.frame.y <= last
    }

    fn bridge(&self, dots: &mut [(Component, Vec<Run>)]) -> bool {
        if dots.len() != 3 {
            return false;
        }
        // The portable component masks arrive in descending area order.
        // The first dot defines the reference size in the pitch check.
        dots.sort_by_key(|(p, _)| Reverse(p.area));
        if !pause(&[dots[0].0, dots[1].0, dots[2].0]) {
            return false;
        }
        dots.sort_by_key(|(p, _)| p.top);
        let witness = |(part, runs): &(Component, Vec<Run>)| {
            let n = ink_pixels(runs).filter(|&i| self.core[i] != 0).count();
            n as f64 > 0.36 * part.area as f64
        };
        (dots[2].0.top - dots[0].0.top) as f64 >= 0.32 * self.em
            && witness(&dots[0])
            && witness(&dots[2])
    }

    fn narrow_ink(&self, scratch: &mut [u8], ink: &mut [u8]) -> Option<bool> {
        for (bit, &v) in scratch.iter_mut().zip(&self.gray) {
            *bit = u8::from(v < 210);
        }
        let mut column = Column::default();
        let mut dots = Vec::new();
        let mut valid = true;
        scan(scratch, self.frame.w, Neighbors::Eight, 2, |p, runs| {
            if !valid {
                return Some(());
            }
            if compact(p) {
                column.marks.push(p)
            }
            // Only the final cell can have a missing middle stop. Four
            // candidates already disqualify the entire exception.
            if self.terminal(p) && dots.len() < 4 {
                dots.push((p, runs.to_vec()));
            } else {
                valid = self.separate(&mut column, p, runs, false, ink);
            }
            Some(())
        })?;
        if !valid {
            return Some(false);
        }
        let bridge = self.bridge(&mut dots);
        for (i, (p, runs)) in dots.iter().enumerate() {
            if !self.separate(&mut column, *p, runs, bridge && i == 1, ink) {
                return Some(false);
            }
        }
        Some(
            column.rims == 1
                && column.bodies >= if self.dense { 10 } else { 5 }
                && !repeated(&column.marks),
        )
    }

    fn supported(&self, ink: &[u8], near: &[f32]) -> bool {
        let reach = if self.dense { 3. } else { 2.5 };
        let (mut marked, mut registered, mut ring, mut white) = (0usize, 0usize, 0usize, 0usize);
        for (i, &distance) in near.iter().enumerate() {
            if distance > reach {
                if self.core[i] != 0 {
                    return false;
                }
            } else if ink[i] != 0 {
                marked += 1;
                registered += usize::from(self.core[i]);
            } else {
                if self.gray[i] < 210 {
                    return false;
                }
                ring += 1;
                white += usize::from(self.gray[i] >= 238);
            }
        }
        marked >= 220
            && registered as f64 >= 0.72 * marked as f64
            && white as f64 >= 0.82 * ring as f64
            && ring as f64 >= 0.7 * marked as f64
    }

    fn gutter(&self, ink: &[u8], near: &[f32], barrier: &[f32]) -> bool {
        let (mut paper, mut bright, mut marked, mut hits) = (0usize, 0usize, 0usize, 0usize);
        for (i, &v) in ink.iter().enumerate() {
            if self.core[i] != 0 && self.owner[i] == 0 {
                return false;
            }
            if v != 0 {
                if barrier[i] <= 5. {
                    return false;
                }
                marked += 1;
                hits += usize::from(self.core[i]);
            } else if self.owner[i] != 0 && near[i] > 3. && barrier[i] > 3. {
                paper += 1;
                bright += usize::from(self.gray[i] >= 245);
            }
        }
        paper as f64 >= 0.33 * self.word.w as f64 * self.word.h as f64
            && bright as f64 >= 0.975 * paper as f64
            && marked >= 800
            && hits as f64 >= 0.83 * marked as f64
    }

    fn dense_patch(
        &self,
        ink: &[u8],
        near: &[f32],
        barrier: &[f32],
        out: &mut [u8],
    ) -> Option<usize> {
        if !self.gutter(ink, near, barrier) {
            return Some(0);
        }
        for (i, v) in out.iter_mut().enumerate() {
            let selected = self.owner[i] != 0
                && self.gray[i] != 255
                && barrier[i] > 3.
                && (near[i] <= 4. || (near[i] <= 7. && self.gray[i] >= 222));
            // Ringing skips occupied pixels. Reserve protected samples
            // during that pass, then clear just those reservations.
            *v = if selected {
                1
            } else if self.owner[i] == 0 || barrier[i] <= 4. {
                2
            } else {
                0
            };
        }
        let f = self.frame;
        let w = self.word;
        let plan = [
            f.x as u32,
            f.y as u32,
            f.w as u32,
            f.h as u32,
            (w.x - f.x) as u32,
            (w.y - f.y) as u32,
            w.w as u32,
            w.h as u32,
        ];
        ringing(self.stride, self.cropped, ink, &[255; 3], &plan, out)?;
        for v in out {
            if *v == 2 {
                *v = 0;
            }
        }
        Some(1)
    }

    fn column(&self, out: &mut [u8]) -> Option<usize> {
        let mut ink = plane(out.len())?;
        if !self.narrow_ink(out, &mut ink)? {
            return Some(0);
        }
        let near = distances(&ink, self.frame.w)?;
        if !self.supported(&ink, &near) {
            return Some(0);
        }
        for (i, v) in out.iter_mut().enumerate() {
            *v = u8::from(self.gray[i] < 210 && ink[i] == 0);
        }
        let barrier = distances(out, self.frame.w)?;
        if self.dense {
            return self.dense_patch(&ink, &near, &barrier, out);
        }
        for (i, v) in out.iter_mut().enumerate() {
            let d = near[i];
            *v = u8::from(
                self.owner[i] != 0
                    && self.gray[i] != 255
                    && barrier[i] > d
                    && (d <= 2.5 || (d <= 5. && self.gray[i] >= 230)),
            );
        }
        Some(1)
    }
}

pub fn repair(
    width: usize,
    bitmap: &[u8],
    masks: (&[u8], &[u8], &[u8]),
    plan: &[u32],
    params: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let page = Frame::page(bitmap, width)?;
    let (&mode, rects) = plan.split_first()?;
    let &[em] = params else { return None };
    if mode > 3 || rects.len() != if mode == 0 { 16 } else { 20 } || !em.is_finite() || em <= 0. {
        return None;
    }
    let frame = Rect::read(rects)?;
    let word = Rect::read(&rects[4..])?;
    let print = Region::read(width, page.h, masks.0, &rects[8..])?;
    let owned = Region::read(width, page.h, masks.1, &rects[12..])?;
    let n = frame.pixels()?;
    if out.len() != n
        || n > 260_000
        || !frame.inside(width, page.h)
        || !word.inside(width, page.h)
        || (mode > 0 && frame.intersection(word) != Some(word))
    {
        return None;
    }
    let start = frame.index(0, width) * 4;
    let end = (frame.index(n - 1, width) + 1) * 4;
    let cropped = bitmap.get(start..end)?;
    let mut gray = plane(n)?;
    if neutral(frame.w, cropped, &[width as u32], &mut gray)? == 0 {
        return Some(0);
    }
    let mut core = plane(n)?;
    let mut owner = plane(n)?;
    project_mask(print.data, print.bounds, frame, &mut core).then_some(())?;
    project_mask(owned.data, owned.bounds, frame, &mut owner).then_some(())?;
    if mode > 0 {
        let balloon = Region::read(width, page.h, masks.2, &rects[16..])?;
        for (i, bit) in owner.iter_mut().enumerate() {
            if *bit != 0 && !balloon.contains(frame.x + i % frame.w, frame.y + i / frame.w) {
                *bit = 0;
            }
        }
    }
    let stock = Stock {
        frame,
        word,
        em,
        print_y: print.bounds.y,
        dense: mode >= 2,
        ellipsis: mode == 3,
        stride: width,
        cropped,
        gray,
        core,
        owner,
    };
    if mode == 0 {
        stock.clipped_cap(out)
    } else {
        stock.column(out)
    }
}
