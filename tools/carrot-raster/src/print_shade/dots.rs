//! Repair small periodic dots, including those knocked out by the original
//! lettering's white border. The outer illustration, frame, other words
//! and intact paper are never used as part of the write mask.
use super::{Field, Proposal, pitch};
use crate::{
    components::{Neighbors, scan},
    masks::{dilate_disk, distances},
};

const TEXT: u8 = 142;
const SHADE: u8 = 110;

fn likely(f: &Field<'_>) -> bool {
    if f.word.w.min(f.word.h) < 15 || f.word.w.max(f.word.h) < 40 || f.em > 64 {
        return false;
    }
    let mut highlights = 0;
    let mut shadows = 0;
    let w = f.frame.w;
    for y in f.word.rows().step_by(2) {
        let row = y * w + f.word.x;
        for i in row + 1..row + f.word.w - 1 {
            if f.mark[i] != 0 {
                continue;
            }
            let g = f.gray[i];
            highlights += usize::from(g >= 235);
            shadows += usize::from(
                (86..235).contains(&g)
                    && (g.abs_diff(f.gray[i - 1]) > 6 || g.abs_diff(f.gray[i + 1]) > 6),
            );
        }
    }
    highlights >= f.word.w * f.word.h / 14 && shadows >= 12
}

struct Print {
    ink: Vec<u8>,
    edge: Vec<f32>,
    reserved: Vec<u8>,
}

impl Print {
    fn register(f: &Field<'_>) -> Option<Self> {
        let w = f.frame.w;
        let mut dark = 0;
        let mut marked = 0;
        let mut ink = vec![0; f.gray.len()];
        for (i, v) in ink.iter_mut().enumerate() {
            if f.mark[i] == 0 {
                continue;
            }
            if !f.allows(i % w, i / w) {
                return None;
            }
            marked += 1;
            if f.gray[i] < TEXT {
                *v = 1;
                dark += 1;
            }
        }
        if dark < 54 || dark * 3 < marked || dark * 3 > f.word.w * f.word.h {
            return None;
        }
        let edge = distances(&ink, w)?;
        let mut art: Vec<_> = f
            .gray
            .iter()
            .enumerate()
            .map(|(i, &v)| u8::from(v < SHADE && edge[i] > 3.))
            .collect();
        let mut keep = art.clone();
        // A classifier may stop at one end of a punctuation stroke.
        // Reserve the surrounding frame first. Only compact enclosed
        // tips that sit next to this ink can be recovered below.
        let mut isolated = Vec::new();
        scan(&mut art, w, Neighbors::Eight, 2, |c, runs| {
            let r = f.word;
            if c.left >= r.x
                && c.right <= r.x + r.w
                && c.top >= r.y
                && c.bottom <= r.y + r.h
                && c.width().max(c.height()) <= f.em.div_ceil(2)
                && runs
                    .iter()
                    .flat_map(|r| r.range())
                    .all(|i| edge[i] <= (f.em as f32 * 0.68).max(7.) && f.allows(i % w, i / w))
            {
                if runs
                    .iter()
                    .flat_map(|r| r.range())
                    .any(|i| f.gray[i] < 100 && edge[i] <= 4.5)
                {
                    // Dilation of the clipped tip would protect the middle
                    // of the same stroke. Reserve real neighbours instead.
                    for r in runs {
                        keep[r.range()].fill(0);
                    }
                }
                isolated.extend_from_slice(runs);
            }
            Some(())
        })?;

        let mut reserved = art;
        reserved.fill(0);
        if !dilate_disk(&keep, w, 2, &mut reserved) {
            return None;
        }
        for run in isolated {
            for i in run.range() {
                if reserved[i] != 0 && f.gray[i] < 100 {
                    reserved[i] = 2;
                }
            }
        }
        Some(Self {
            ink,
            edge,
            reserved,
        })
    }
    fn exposed(&self, f: &Field<'_>, dark: bool) -> Vec<u32> {
        let (w, h) = (f.frame.w, f.frame.h);
        let mut points = Vec::new();
        let word = f.word;
        let left = word.x.saturating_sub(12);
        let right = (word.x + word.w + 12).min(w);
        let top = word.y.saturating_sub(12);
        let bottom = (word.y + word.h + 12).min(h);
        for y in top..bottom {
            for x in left..right {
                let i = y * w + x;
                if self.edge[i] > 3.
                    && self.reserved[i] == 0
                    && (dark || f.gray[i] >= SHADE)
                    && f.allows(x, y)
                {
                    points.push(i as u32)
                }
            }
        }
        points
    }
}

// If the preserved paper around the word disagrees with the table there
// may be a second tint, an illustration, or a border in this reading.
// A large exposed rim is necessary even for very small punctuation.
fn validate(f: &Field<'_>, print: &Print, tone: &[u8], radius: f32) -> bool {
    let mut n = 0;
    let mut error = 0usize;
    let mut severe = 0;
    let mut printed = 0;
    let w = f.frame.w;
    for (i, &predicted) in tone.iter().enumerate() {
        if print.reserved[i] != 0
            || print.edge[i] <= radius
            || print.edge[i] > radius + 6.
            || !f.allows(i % w, i / w)
        {
            continue;
        }
        let delta = f.gray[i].abs_diff(predicted);
        n += 1;
        severe += usize::from(delta > 47);
        error += delta as usize;
        printed += usize::from(predicted < 237)
    }
    n >= 100 && printed >= 8 && error < 8 * n && severe * 20 < n
}

impl Print {
    fn paint(mut self, f: &Field<'_>, tone: Vec<u8>) -> Option<Proposal> {
        let radius = (f.em as f32 * 0.29).round().clamp(5., 12.);
        if !validate(f, &self, &tone, radius) {
            return None;
        }
        let mut data = vec![0; tone.len()];
        let w = f.frame.w;
        let mut strokes = 0;
        for (i, &v) in tone.iter().enumerate() {
            if self.ink[i] != 0 && self.reserved[i] != 0 {
                return None;
            }
            if !f.allows(i % w, i / w) {
                continue;
            }
            if self.reserved[i] == 2 && v > 210 {
                // The predicted dot is light here. Do not replace a
                // genuine black screen point by white between dots.
                self.ink[i] = 1;
            } else if self.reserved[i] != 0 || self.edge[i] > radius {
                continue;
            }
            if self.ink[i] != 0 {
                strokes += 1;
                data[i] = 1;
            } else if self.edge[i] <= 2. || f.gray[i].abs_diff(v) > 5 {
                data[i] = 1;
            }
        }
        if strokes < 54 {
            return None;
        }
        Some(Proposal {
            ink: self.ink,
            data,
            tone,
        })
    }
}

// Fine, dark halftone points are normally protected as foreground.
// Reconsider them as samples only after the ordinary fit has failed.
// Keep the frame and every larger stroke reserved on both attempts.
fn dark_dots(f: &Field<'_>, print: &mut Print) -> Option<Vec<u8>> {
    let w = f.frame.w;
    if print.reserved.iter().filter(|&&v| v != 0).take(32).count() < 32 {
        return None;
    }
    let mut mask: Vec<_> = f
        .gray
        .iter()
        .enumerate()
        .map(|(i, &v)| u8::from(v < SHADE && print.edge[i] > 3.))
        .collect();
    let mut keep = mask.clone();
    let mut spots = Vec::new();
    scan(&mut mask, w, Neighbors::Eight, 1, |c, runs| {
        if c.width().max(c.height()) > 4 || c.area > 12 || !c.interior(w, f.frame.h) {
            return Some(());
        }
        if runs
            .iter()
            .flat_map(|r| r.range())
            .any(|i| !f.allows(i % w, i / w))
        {
            return Some(());
        }
        if spots.len() >= 1600 {
            return None;
        }
        let i = runs
            .iter()
            .flat_map(|r| r.range())
            .min_by_key(|&i| f.gray[i])?;
        spots.push(i);
        for r in runs {
            keep[r.range()].fill(0);
        }
        Some(())
    })?;
    if spots.len() < 32 {
        return None;
    }
    print.reserved.fill(0);
    if !dilate_disk(&keep, w, 2, &mut print.reserved) {
        return None;
    }
    let points = print.exposed(f, true);
    let tone = pitch::predict(f, &points)?;
    let covered = spots
        .iter()
        .filter(|&&i| f.gray[i].abs_diff(tone[i]) < 46)
        .count();
    (covered * 10 >= spots.len() * 9).then_some(tone)
}

pub(super) fn restore(f: &Field<'_>) -> Option<Proposal> {
    if !likely(f) {
        return None;
    }
    let mut print = Print::register(f)?;
    let points = print.exposed(f, false);
    let tone = pitch::predict(f, &points).or_else(|| dark_dots(f, &mut print))?;
    print.paint(f, tone)
}
