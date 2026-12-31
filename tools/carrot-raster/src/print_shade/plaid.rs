//! Pale, diagonal plaid behind lettering. A band may be strong at one
//! crossing and almost disappear at the next. Read the two actual sets of
//! stripes before estimating local light, without cloning the page or type.
use super::{Field, Proposal, lettering::Print};
use crate::masks::distances;
use crate::rgba::quantile;
use bands::Plaid;
use glare::Glare;

mod bands;
mod glare;
mod joins;
#[cfg(test)]
mod tests;

const UNKNOWN: u8 = u8::MAX;
// Ignore tones more than 52 levels darker than white. They may be
// lettering, a frame or an unrelated drawing behind the crop.
const DEPTH: usize = 52;

struct Paper {
    w: usize,
    h: usize,
    // Distance below white. Zero is genuine paper at a bright crossing.
    level: Vec<u8>,
    base: f32,
    white: f32,
}

impl Paper {
    fn read(f: &Field<'_>, print: &Print, guard: &[f32]) -> Option<Self> {
        let (w, h) = (f.frame.w, f.frame.h);
        let mut level = vec![UNKNOWN; f.gray.len()];
        let mut hist = [0; DEPTH + 1];
        let gap = (f.em as f32 * 0.15).clamp(4.8, 10.);
        for (i, pixel) in level.iter_mut().enumerate() {
            let d = 255 - f.gray[i];
            if usize::from(d) <= DEPTH
                && print.distance[i] >= gap
                && print.guide[i] >= 2.7
                && guard[i] >= 2.6
                && f.allows(i % w, i / w)
            {
                *pixel = d;
                hist[usize::from(d)] += 1;
            }
        }
        // Some scans never reach full white. Measure that ceiling from
        // untouched paper, excluding white borders printed around the type.
        let fade = quantile(&hist, 0.04);
        let base = quantile(&hist, 0.92) - fade;
        // Predominantly white stock with a few isolated diamonds or dots
        // also has two peaks in diagonal projection. Require a gray ground.
        if hist.iter().sum::<u32>() < 650
            || fade > 8
            || !(14..=45).contains(&base)
            || (quantile(&hist, 0.5) - fade) * 4 < base
            || (quantile(&hist, 0.15) - fade) * 4 > base
        {
            return None;
        }
        if fade != 0 {
            for d in &mut level {
                if *d != UNKNOWN {
                    *d = d.saturating_sub(fade as u8);
                }
            }
        }
        Some(Self {
            w,
            h,
            level,
            base: base as f32,
            white: (255 - fade) as f32,
        })
    }
}

// White keylines on adjacent strokes sometimes leave a thin bright sliver
// between them. Close only these narrow gaps. Page art and the ownership
// mask are checked separately at the point of writing.
fn close_gaps(print: &mut Print, width: usize) -> Option<()> {
    let bank: Vec<_> = print.edge.iter().map(|&e| u8::from(e >= 4.)).collect();
    if !bank.contains(&1) {
        return None;
    }
    let gap = distances(&bank, width)?;
    for (e, d) in print.edge.iter_mut().zip(gap) {
        *e = e.min(4. - d);
    }
    Some(())
}

fn likely(f: &Field<'_>) -> bool {
    if f.word.w.min(f.word.h) < 15 || f.word.w.max(f.word.h) < 32 || f.frame.w.min(f.frame.h) < 32 {
        return false;
    }
    // A pale patch on the gray ground should continue diagonally in
    // one direction and meet a white stripe in the other. Sample the
    // margins too, as narrow words can be all type and white keyline.
    let w = f.frame.w;
    let rows = (0..f.frame.h - 4).step_by(4);
    let cols = (4..w - 4).step_by(5);
    let need = (rows.len() * cols.len()).div_ceil(30);
    let mut hits = 0;
    for y in rows {
        for x in cols.clone() {
            let i = y * w + x;
            let g = f.gray[i];
            if !(210..=244).contains(&g)
                || f.mark[i] != 0
                || g.abs_diff(f.gray[i - 1]) > 8
                || g.abs_diff(f.gray[i + 1]) > 8
            {
                continue;
            }
            let a = f.gray[i + 4 * w - 4];
            let b = f.gray[i + 4 * w + 4];
            if a.max(b) >= 246 && g.abs_diff(a.min(b)) < 8 {
                hits += 1;
                if hits >= need {
                    return true;
                }
            }
        }
    }
    false
}

pub(super) fn restore(f: &Field<'_>) -> Option<Proposal> {
    if !likely(f) {
        return None;
    }
    let mut print = Print::locate(f)?;
    let guard = print.contours(f)?;
    let paper = Paper::read(f, &print, &guard)?;
    let plaid = Plaid::fit(&paper)?;
    close_gaps(&mut print, paper.w)?;
    let joins = joins::read(&paper, &plaid, &print.edge);
    let glare = Glare::measure(&paper, &plaid, &print.edge);
    let mut data = vec![0; f.gray.len()];
    let mut tone = vec![0; f.gray.len()];
    let mut unexplained = 0;
    for (i, &v) in f.gray.iter().enumerate() {
        let (x, y) = (i % paper.w, i / paper.w);
        let alpha = (-print.edge[i] * 0.5).min(guard[i] - 2.).clamp(0., 1.);
        if print.ink[i] != 0 && (alpha < 1. || !f.allows(x, y)) {
            return None;
        }
        if alpha == 0. || !f.allows(x, y) {
            if f.mark[i] != 0 && v < 197 {
                return None;
            }
            continue;
        }
        // No extrapolation beyond the visible bands or across an
        // unregistered line drawing. Let the next paper method take it.
        if !plaid.supported(x, y) {
            return None;
        }
        if print.distance[i] > 2. && f.mark[i] == 0 && v < 197 {
            unexplained += 1;
        }
        let d = glare.adjust(i, plaid.depth(x, y)) * (1. - joins[i]);
        let value = f32::from(v) + alpha * (paper.white - d - f32::from(v));
        if value < 203. {
            return None;
        }
        data[i] = 1;
        tone[i] = value.round() as u8;
    }
    if unexplained > 10 && unexplained * 100 > print.dark {
        return None;
    }
    Some(Proposal {
        ink: print.ink,
        data,
        tone,
    })
}
