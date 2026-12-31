//! Keep a neighbouring balloon out of sound placement. Geometry is read
//! from the erased page; only a separate layout reference is changed.
use crate::{
    Rect,
    components::{Run, plane},
    letter_grid::walk_marks,
    rgba::Pair,
};

const PAPER: u8 = 255;
const SPEECH: u8 = 128;

struct Field {
    mask: Vec<u8>,
    remaining: usize,
    spoken: usize,
    source_ink: usize,
}

impl Field {
    fn new(pair: &Pair<'_>, frame: Rect) -> Option<Self> {
        let image = pair.art;
        let mut mask = plane(image.pixels.len())?;
        let mut remaining = 0u32;
        // Leave the outside row and column unpainted, including when
        // the source frame fills the reference.
        let left = frame.x.max(1);
        let right = (frame.x + frame.w).min(image.width - 1).max(left);
        for y in frame.y.max(1)..(frame.y + frame.h).min(image.height - 1) {
            let span = y * image.width + left..y * image.width + right;
            let src = &image.pixels[span.clone()];
            let clean = &pair.paper[span.clone()];
            for ((m, p), q) in mask[span].iter_mut().zip(src).zip(clean) {
                let paper = q[1] >= 180;
                *m = u8::from(paper) * PAPER;
                remaining += u32::from(paper & (p[1] < 105));
            }
        }
        Some(Self {
            mask,
            remaining: remaining as usize,
            spoken: 0,
            source_ink: 0,
        })
    }

    fn mark(&mut self, pair: &Pair<'_>, area: Rect) {
        let page = pair.art.full();
        for y in area.rows() {
            let span = page.row(y, area);
            let (mut ink, mut spoken, mut dropped) = (0u32, 0u32, 0u32);
            for (p, m) in pair.art.pixels[span.clone()]
                .iter()
                .zip(&mut self.mask[span])
            {
                // Repeated detections vote independently, but an erased
                // pixel can leave the main effect at most once.
                let dark = p[1] < 105;
                let fresh = *m == PAPER;
                ink += u32::from(dark);
                spoken += u32::from(fresh);
                dropped += u32::from(dark & fresh);
                *m = (*m).min(SPEECH);
            }
            self.source_ink += ink as usize;
            self.spoken += spoken as usize;
            self.remaining -= dropped as usize;
        }
    }

    fn separate(&self, pair: &Pair<'_>, runs: &[Run]) -> (bool, bool) {
        let (mut inside, mut outside) = (0, 0);
        for run in runs {
            let row = run.range();
            for (&m, p) in self.mask[row.clone()].iter().zip(&pair.art.pixels[row]) {
                inside += u32::from(m == SPEECH);
                outside += u32::from((m != SPEECH) & (p[1] < 105));
            }
        }
        let (i, o) = (f64::from(inside), f64::from(outside));
        (
            o >= self.remaining as f64 * 0.87 && i < self.spoken as f64 * 0.1,
            i >= self.spoken as f64 * 0.86 && o < i * 0.045,
        )
    }
}

// Store just the low/high limit at each position. For a vertical run
// both limits come directly from its ends. In either orientation the
// high limit is the last mapped pixel plus one (not the mapped edge).
fn bounds(page: Rect, frame: Rect, vertical: bool, runs: &[Run], out: &mut [f64]) {
    let (along, across) = if vertical {
        (page.h, page.w)
    } else {
        (page.w, page.h)
    };
    let (limits, profile) = out.split_at_mut(2);
    let (low, high) = profile.split_at_mut(along);
    low.fill(across as f64);
    high.fill(0.);
    let (mut start, mut end) = (along, 0);
    for run in runs {
        let row = run.range();
        let y = row.start / page.w;
        let left = row.start % page.w;
        let right = left + row.len();
        if vertical {
            start = start.min(y);
            end = end.max(y + 1);
            let project = |x: usize| ((x - frame.x) * page.w) as f64 / frame.w as f64;
            low[y] = low[y].min(project(left));
            high[y] = high[y].max(project(right - 1) + 1.);
        } else {
            start = start.min(left);
            end = end.max(right);
            let v = ((y - frame.y) * page.h) as f64 / frame.h as f64;
            for (lo, hi) in low[left..right].iter_mut().zip(&mut high[left..right]) {
                *lo = lo.min(v);
                *hi = hi.max(v + 1.);
            }
        }
    }
    limits.copy_from_slice(&[start as f64, end as f64]);
}

/// Return the number of speech runs to copy from the source, or zero
/// if there is no distinct balloon. The host only allocates a new RGBA
/// image when the reference actually needs to change.
pub fn speech_space(
    w: usize,
    src: &[u8],
    clean: &[u8],
    layout: &[u32],
    limits: &mut [f64],
    spans: &mut [u32],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let h = pair.art.height;
    let frame = Rect::read(layout)?;
    let vertical = *layout.get(4)?;
    let (areas, tail) = layout[5..].as_chunks::<4>();
    let along = if vertical == 1 { h } else { w };
    if !frame.inside(w, h)
        || vertical > 1
        || limits.len() != 2 * along + 2
        || areas.is_empty()
        || areas.len() > 1024
        || !tail.is_empty()
    {
        return None;
    }
    let mut field = Field::new(&pair, frame)?;
    let ink = field.remaining;
    let mut budget = field.mask.len() * 8;
    for words in areas {
        let area = Rect::read(words)?;
        if !area.inside(w, h) {
            return None;
        }
        budget = budget.checked_sub(area.pixels()?)?;
        field.mark(&pair, area);
    }
    if (field.source_ink as f64) < 12_f64.max(ink as f64 * 0.018)
        || (field.remaining as f64) < frame.pixels()? as f64 * 0.02
        || field.spoken == 0
    {
        return Some(0);
    }
    let mut body = false;
    let mut speech = 0;
    let minimum = (0.045 * frame.w as f64 * frame.h as f64).ceil() as usize;
    // Each test requires a strict majority of its own evidence. Distinct
    // components cannot both pass the same test, so no island sort or
    // full-resolution index list is required.
    walk_marks(&field.mask, w, true, minimum, |_, runs| {
        let (effect, dialogue) = field.separate(&pair, runs);
        if effect {
            bounds(pair.art.full(), frame, vertical == 1, runs, limits);
            body = true;
        }
        if dialogue {
            speech = runs.len();
            for (dst, run) in spans.as_chunks_mut::<2>().0.iter_mut().zip(runs) {
                let row = run.range();
                dst.copy_from_slice(&[row.start as u32, row.end as u32]);
            }
        }
    })?;
    if !body || speech == 0 {
        return Some(0);
    }
    (speech <= spans.len() / 2).then_some(speech)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_detections_vote_twice_but_remove_ink_only_once() {
        let art = [0; 4 * 8 * 6];
        let paper = [255; 4 * 8 * 6];
        let pair = Pair::read(8, &art, &paper).unwrap();
        let mut field = Field::new(&pair, pair.art.full()).unwrap();
        let edge = Rect {
            x: 0,
            y: 0,
            w: 4,
            h: 5,
        };
        field.mark(&pair, edge);
        field.mark(&pair, edge);
        assert_eq!(
            (field.source_ink, field.spoken, field.remaining),
            (40, 12, 12)
        );
        assert_eq!(field.mask[0], 0);
        assert_eq!(field.mask[9], SPEECH);
        let strip = Pair::read(1, &art, &paper).unwrap();
        assert_eq!(Field::new(&strip, strip.art.full()).unwrap().remaining, 0);
    }
}
