//! Score Korean and multilingual line breaks inside a finite list of bubble slots.
//! The host owns Unicode segmentation, permitted boundaries and language penalties.
//! Indices here always refer to graphemes, never UTF-8 bytes or UTF-16 units.

const SPACE: u8 = 1;
const CONTENT: u8 = 2;
const CLOSING: u8 = 4;
const OPENING: u8 = 8;
const PUNCT: u8 = 16;
const PREFERRED: u8 = 32;

#[derive(Clone, Copy)]
struct Stop {
    end: usize,
    following: usize,
    visible: usize,
    ordinary: usize,
}

// Whitespace before/after a legal boundary belongs to neither line. Equivalent
// boundaries give the exact same transition and have the same overfill cutoff.
fn stops(flags: &[u8], allowed: &[u8]) -> Vec<Stop> {
    let mut result = Vec::with_capacity(flags.len() + 1);
    let mut stop = Stop {
        end: 0,
        following: 0,
        visible: 0,
        ordinary: 0,
    };
    result.push(stop);
    for (i, &value) in flags.iter().enumerate() {
        if value & SPACE != 0 {
            continue;
        }
        stop.visible += usize::from(value & CONTENT != 0);
        stop.ordinary += usize::from(value & PUNCT == 0);
        stop.end = i + 1;
        let mut following = i + 1;
        while following < flags.len() && flags[following] & SPACE != 0 {
            following += 1;
        }
        if allowed[i..following].contains(&1) {
            stop.following = following;
            result.push(stop);
        }
    }
    result
}

struct Paragraph<'a> {
    flags: &'a [u8],
    advance: Vec<f64>,
    penalty: &'a [f64],
    spacing: f64,
    scale: f64,
    minimum: usize,
    single: bool,
}

impl Paragraph<'_> {
    fn complete(&self, start: usize, end: usize) -> bool {
        (start == 0 || self.flags[start - 1] & PREFERRED != 0)
            && (end == self.flags.len() || self.flags[end - 1] & PREFERRED != 0)
    }

    // Match measureNaturalGraphemeSlice's order. Subtracting prefix widths
    // can change a tie by one ulp, notably with negative letter spacing.
    fn extend(&self, mut measured: f64, start: usize, from: usize, end: usize) -> f64 {
        for cursor in from..end {
            if cursor > start {
                measured += self.spacing;
            }
            measured += self.advance[cursor];
        }
        measured
    }

    fn score_row(
        &self,
        stops: &[Stop],
        slot: [f64; 2],
        (line, after): (usize, usize),
        tail: &[f64],
        scores: &mut [f64],
        next: &mut [u16],
    ) {
        let [width, changes_region] = slot;
        let last = after == 0;
        let cutoff = width * 1.15;
        let limit = width + 1e-6;
        let full = width.max(1.);
        let end_index = stops.len() - 1 - after;
        let total = stops.last().unwrap().visible;
        scores.fill(f64::INFINITY);
        // Only states reachable by nonempty preceding lines can affect row zero.
        for i in line..if line == 0 { 1 } else { end_index } {
            let base = stops[i];
            let start = base.following;
            if self.flags[start] & CLOSING != 0 {
                continue;
            }
            let mut cursor = start;
            let mut measured = 0.;
            let mut overfull = false;
            for j in i + 1..=end_index {
                if overfull {
                    break;
                }
                let stop = stops[j];
                measured = self.extend(measured, start, cursor, stop.end);
                cursor = stop.end;
                let used = measured * self.scale;
                overfull = used > cutoff;
                if used > limit || !tail[j].is_finite() {
                    continue;
                }
                let boundary = stop.end - 1;
                if !last && self.flags[boundary] & OPENING != 0 {
                    continue;
                }
                let visible = stop.visible - base.visible;
                if visible == 1 && self.single {
                    if !self.complete(start, stop.end) {
                        continue;
                    }
                } else if visible < self.minimum {
                    continue;
                }
                let delta = 1. - used / full;
                let mut cost = (if last { 38. } else { 100. }) * (delta * delta) + 8.;
                cost += self.penalty[boundary];
                if changes_region == 1. && self.flags[boundary] & PREFERRED == 0 {
                    cost += 320.;
                }
                if stop.ordinary == base.ordinary {
                    cost += 500.;
                }
                if visible == 1 {
                    cost += 48.;
                }
                if !last && total - stop.visible == after * self.minimum {
                    cost += 16.;
                }
                let value = tail[j] + cost;
                if value < scores[i] {
                    scores[i] = value;
                    // At most 512 graphemes, plus the opening state.
                    next[i] = j as u16;
                }
            }
        }
    }

    fn solve(&self, allowed: &[u8], slots: &[[f64; 2]], out: &mut [f64]) -> Option<usize> {
        let states = stops(self.flags, allowed);
        let n = states.len();
        if n <= slots.len() || states.last()?.following != self.flags.len() {
            return Some(0);
        }
        // Keep two cost rows and just the winning successor per state.
        let mut next = vec![0u16; n * slots.len()];
        let mut tail = vec![f64::INFINITY; n];
        let mut scores = vec![f64::INFINITY; n];
        tail[n - 1] = 0.;
        for (line, &slot) in slots.iter().enumerate().rev() {
            self.score_row(
                &states,
                slot,
                (line, slots.len() - line - 1),
                &tail,
                &mut scores,
                &mut next[line * n..][..n],
            );
            if !scores.iter().any(|c| c.is_finite()) {
                return Some(0);
            }
            std::mem::swap(&mut scores, &mut tail);
        }
        let mut i = 0;
        out[0] = tail[0];
        for (line, chunk) in out[1..].as_chunks_mut::<2>().0.iter_mut().enumerate() {
            let start = states[i].following;
            i = usize::from(next[line * n + i]);
            chunk[0] = states[i].following as f64;
            // Recompute only the chosen widths, at most a paragraph's worth.
            chunk[1] = self.extend(0., start, start, states[i].end) * self.scale;
        }
        Some(1)
    }
}

/// The plan holds font size, letter spacing, style scale, minimum content count,
/// single-unit permission and one (width, region change) pair per line.
/// Return 0 for no fit, 1 for a cost and (next grapheme, measured width) pairs.
pub fn natural_lines(
    lines: usize,
    flags: &[u8],
    em: &[f64],
    penalty: &[f64],
    allowed: &[u8],
    plan: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let n = flags.len();
    if !(1..=12).contains(&lines)
        || !(1..=512).contains(&n)
        || em.len() != n
        || penalty.len() != n
        || allowed.len() != n
        || plan.len() != 5 + 2 * lines
        || out.len() != 1 + 2 * lines
        || flags[0] & SPACE != 0
        || flags[n - 1] & SPACE != 0
        || flags
            .iter()
            .any(|&x| x >= 64 || (x & SPACE != 0 && x & CONTENT != 0))
        || allowed.iter().any(|&x| x > 1)
        || em.iter().any(|&x| !(0.0..=10.).contains(&x))
        || penalty.iter().any(|&x| !(0.0..=1e6).contains(&x))
        || plan.iter().any(|&x| !x.is_finite() || x.abs() > 1e9)
    {
        return None;
    }
    let &[font, spacing, scale, minimum, single, ref rest @ ..] = plan else {
        return None;
    };
    let slots = rest.as_chunks::<2>().0;
    if font <= 0.
        || scale <= 0.
        || minimum.fract() != 0.
        || !(1.0..=512.).contains(&minimum)
        || !matches!(single, 0. | 1.)
        || slots
            .iter()
            .any(|&[w, change]| w <= 0. || !matches!(change, 0. | 1.))
        || slots.last()?[1] != 0.
    {
        return None;
    }
    let paragraph = Paragraph {
        flags,
        advance: em.iter().map(|value| value * font).collect(),
        penalty,
        spacing,
        scale,
        minimum: minimum as usize,
        single: single != 0.,
    };
    paragraph.solve(allowed, slots, out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitespace_at_either_boundary_has_no_width_or_crossing_penalty() {
        let flags = [
            CONTENT,
            CONTENT | PREFERRED,
            SPACE,
            CONTENT,
            CONTENT | PREFERRED,
        ];
        let plan = [10., 0., 1., 2., 0., 20., 1., 20., 0.];
        for allowed in [[0, 1, 0, 0, 1], [0, 0, 1, 0, 1], [1; 5]] {
            let mut out = [-1.; 5];
            assert_eq!(
                natural_lines(2, &flags, &[1.; 5], &[0.; 5], &allowed, &plan, &mut out),
                Some(1)
            );
            assert_eq!(out, [32., 3., 20., 5., 20.]);
        }
    }

    #[test]
    fn a_single_character_must_be_a_whole_unit_when_requested() {
        let mut flags = [CONTENT, CONTENT, CONTENT | PREFERRED];
        let mut plan = [10., 0., 1., 2., 1., 10., 0., 20., 0.];
        let mut out = [0.; 5];
        let mut run =
            |f: &[u8], p: &[f64]| natural_lines(2, f, &[1.; 3], &[0.; 3], &[1; 3], p, &mut out);
        assert_eq!(run(&flags, &plan), Some(0));
        flags[0] |= PREFERRED;
        assert_eq!(run(&flags, &plan), Some(1));
        flags[1] |= CLOSING;
        assert_eq!(run(&flags, &plan), Some(0));
        flags[1] = CONTENT;
        plan[4] = 0.;
        assert_eq!(run(&flags, &plan), Some(0));
    }

    #[test]
    fn strict_ties_keep_the_earliest_boundary_with_negative_tracking() {
        // Every nonempty line has the same measured width. Both two/three
        // and three/two have the same score, without the single-unit penalty.
        let mut out = [0.; 5];
        let plan = [12., -12., 1., 1., 0., 12., 0., 12., 0.];
        assert_eq!(
            natural_lines(
                2,
                &[CONTENT; 5],
                &[1.; 5],
                &[0.; 5],
                &[1; 5],
                &plan,
                &mut out
            ),
            Some(1)
        );
        assert_eq!(out, [16., 2., 12., 5., 12.]);
        let mut charge = [0.; 5];
        charge[1] = 160.;
        assert_eq!(
            natural_lines(
                2,
                &[CONTENT; 5],
                &[1.; 5],
                &charge,
                &[1; 5],
                &plan,
                &mut out
            ),
            Some(1)
        );
        assert_eq!(out, [16., 3., 12., 5., 12.]);
    }

    #[test]
    fn reject_malformed_buffers_and_distinguish_a_valid_no_fit() {
        let plan = [12., 0., 1., 1., 0., 1., 0.];
        let mut out = [42.; 3];
        for (lines, flags, em, p) in [
            (0, CONTENT, 1., &plan[..]),
            (1, SPACE, 1., &plan[..]),
            (1, CONTENT, f64::NAN, &plan[..]),
            (1, CONTENT, 1., &plan[1..]),
        ] {
            assert_eq!(
                natural_lines(lines, &[flags], &[em], &[0.], &[1], p, &mut out),
                None
            );
        }
        assert_eq!(
            natural_lines(1, &[CONTENT], &[1.], &[0.], &[1], &plan, &mut out[..2]),
            None
        );
        assert_eq!(
            natural_lines(1, &[CONTENT], &[1.], &[0.], &[1], &plan, &mut out),
            Some(0)
        );
        assert_eq!(out, [42.; 3]);
    }
}
