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
        let mut remaining = 0;
        // Leave the outside row and column unpainted, including when
        // the source frame fills the reference.
        let left = frame.x.max(1);
        let right = (frame.x + frame.w).min(image.width - 1);
        for y in frame.y.max(1)..(frame.y + frame.h).min(image.height - 1) {
            for x in left..right {
                let i = y * image.width + x;
                if pair.paper[i][1] >= 180 {
                    mask[i] = PAPER;
                    remaining += usize::from(image.pixels[i][1] < 105);
                }
            }
        }
        Some(Self {
            mask,
            remaining,
            spoken: 0,
            source_ink: 0,
        })
    }

    fn mark(&mut self, pair: &Pair<'_>, area: Rect) {
        let page = pair.art.full();
        for y in area.rows() {
            for i in page.row(y, area) {
                // Repeated detections vote independently, but an erased
                // pixel can leave the main effect at most once.
                let dark = usize::from(pair.art.pixels[i][1] < 105);
                self.source_ink += dark;
                if self.mask[i] == PAPER {
                    self.mask[i] = SPEECH;
                    self.spoken += 1;
                    self.remaining -= dark;
                }
            }
        }
    }

    fn separate(&self, pair: &Pair<'_>, runs: &[Run]) -> (bool, bool) {
        let (mut inside, mut outside) = (0, 0);
        for run in runs {
            let row = run.range();
            for (&m, p) in self.mask[row.clone()].iter().zip(&pair.art.pixels[row]) {
                inside += usize::from(m == SPEECH);
                outside += usize::from(m != SPEECH && p[1] < 105);
            }
        }
        let (i, o) = (inside as f64, outside as f64);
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
