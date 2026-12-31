use super::{Component, Print};

#[derive(PartialEq, Eq)]
pub(super) enum Kind {
    Continuation,
    Note,
    Neighbour,
    Terminal,
    Accent,
}

pub(super) struct Candidate {
    pub bounds: Component,
    pub kind: Kind,
    pub positions: Vec<usize>,
}

fn center(c: Component) -> (usize, usize) {
    (c.left + c.width() / 2, c.top + c.height() / 2)
}

impl Candidate {
    pub fn supported(&self, parts: &[Self], em: usize) -> bool {
        if self.kind == Kind::Accent {
            let c = self.bounds;
            return parts.iter().any(|p| {
                let a = p.bounds;
                matches!(p.kind, Kind::Note | Kind::Continuation)
                    && a.height() * 4 >= 3 * em
                    && a.height() * 10 <= em * 11 + 5
                    && a.width() * 2 <= em
                    && a.area * 5 >= em * em
                    && p.positions.len() * 2 <= a.area
                    && c.left >= a.left
                    && c.right <= a.right
                    && c.top >= a.top
                    && c.bottom <= a.bottom
            });
        }
        if self.kind != Kind::Neighbour {
            return true;
        }
        // Both unmarked syllables must be on the same vertical track,
        // directly to the right of an independently registered character.
        let (x, y) = center(self.bounds);
        let mut before = false;
        let mut after = false;
        let mut aligned = 0;
        for p in parts.iter().filter(|p| p.kind == Kind::Note) {
            let (a, b) = center(p.bounds);
            if a.abs_diff(x) * 3 <= em && b.abs_diff(y) <= 3 * em {
                before |= b < y;
                after |= b > y;
                aligned += 1;
            }
        }
        if before && after && aligned >= 3 {
            return true;
        }
        parts.iter().any(|p| {
            let (a, b) = center(p.bounds);
            matches!(p.kind, Kind::Note | Kind::Neighbour)
                && ((a.abs_diff(x) * 4 <= em && (em / 4..=em * 4 / 5).contains(&b.abs_diff(y)))
                    || (p.kind == Kind::Note && a.abs_diff(x) * 2 <= em && b.abs_diff(y) * 3 <= em))
        })
    }
}

#[derive(Default)]
struct Axis {
    left: usize,
    above: usize,
    right: usize,
    near: usize,
}

impl Print<'_> {
    fn axis(&self, c: Component) -> Axis {
        let f = &self.sheet;
        let (x, y) = center(c);
        let e = f.em;
        let mut axis = Axis::default();
        for row in y.saturating_sub(e * 5 / 3)..(y + e * 3 / 5 + 1).min(f.frame.h) {
            for col in x.saturating_sub(e * 3 / 2)..(x + e + 1).min(f.frame.w) {
                let i = row * f.frame.w + col;
                if self.data[i] == 0 || f.mark[i] == 0 || f.gray[i] >= 180 {
                    continue;
                }
                let dx = col.abs_diff(x);
                let dy = row.abs_diff(y);
                if dy * 5 <= 3 * e && dx * 4 >= e {
                    if col < x {
                        axis.left += 1
                    } else {
                        axis.right += 1
                    }
                }
                if row < y && dy * 3 > e && dx * 5 <= 2 * e {
                    axis.above += 1
                }
                let u = col.abs_diff(col.clamp(c.left, c.right - 1));
                let v = row.abs_diff(row.clamp(c.top, c.bottom - 1));
                if (u * u + v * v) * 3 <= e * e {
                    axis.near += 1
                }
            }
        }
        axis
    }

    pub(super) fn support(&self, c: Component, marked: usize, selected: usize) -> Option<Kind> {
        let f = &self.sheet;
        let em = f.em;
        let area = em * em;
        let (x, y) = center(c);
        // A few anti-aliased islands belong to a large, already accepted
        // component. Require the original connected stroke, not proximity.
        if c.area >= 20
            && marked * 4 >= 3 * c.area
            && selected * 5 >= 4 * c.area
            && (c.area - selected) * 10 <= area
        {
            return Some(Kind::Continuation);
        }
        // Only round a clipped vertical note's height if enough of the
        // original stroke is already registered. It must never vouch for
        // another unmarked dot.
        let clipped = 10 * c.height() > 11 * em;
        let small = self.ruby
            && 5 * c.width() <= 3 * em
            && 10 * c.height() <= 11 * em + 5
            && (!clipped
                || (c.width() * 2 <= em
                    && c.area * 5 >= area
                    && marked * 4 >= c.area
                    && selected * 2 >= c.area))
            && c.area * 10 <= 4 * area
            && x >= f.word.x + em;
        let end = self.ending
            && x <= f.word.x + em
            && f.word.y + f.word.h - y <= em * 2
            && c.width() * 3 >= em
            && c.height() * 2 >= em
            && 4 * c.width() <= 5 * em
            && 4 * c.height() <= 5 * em
            && c.area * 10 >= area
            && c.area * 4 <= 3 * area
            && marked * 8 >= c.area;
        if !end && !small {
            return None;
        }
        let axis = self.axis(c);
        if end
            && axis.above * 20 >= area
            && axis.near >= 4
            && (c.width() * 5 >= 3 * em || axis.right * 30 >= area)
        {
            return Some(Kind::Terminal);
        }
        if !small || axis.left * 5 < area || axis.near < 3 {
            return None;
        }
        if marked != 0 && (marked * 20 >= c.area || selected * 4 >= c.area) {
            return Some(if clipped {
                Kind::Continuation
            } else {
                Kind::Note
            });
        }
        (c.area * 45 >= area && c.height().max(c.width()) * 5 >= em).then_some(Kind::Neighbour)
    }
}
