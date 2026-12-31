//! Split line profiles at ink valleys and tile a known number of letters.
//! Unicode normalization and the list of printable glyphs stay in imprint.py.
use super::{Crop, spans};
use std::ops::Range;

const MAX_LETTERS: usize = 180;

#[derive(Debug)]
struct Choice {
    bounds: Vec<usize>,
    cost: f64,
}

fn split(profile: &[u32], width: usize, run: Range<usize>, letters: usize) -> Option<Choice> {
    let width = width as f64;
    let pitch = run.len() as f64 / letters as f64;
    if !(0.5 * width..=2.05 * width).contains(&pitch) {
        return None;
    }
    let mut bounds = Vec::with_capacity(letters + 1);
    let mut previous = run.start;
    bounds.push(previous);
    let mut cost = 0.;
    for i in 1..letters {
        let expected = run.start as f64 + i as f64 * pitch;
        let radius = 0.27 * pitch;
        let first = (previous + 1).max((expected - radius).round_ties_even() as usize);
        let end = run
            .end
            .min((expected + radius).round_ties_even() as usize + 1);
        if first >= end {
            return None;
        }
        let mut best = f64::INFINITY;
        for (offset, &ink) in profile[first..end].iter().enumerate() {
            let x = first + offset;
            let score = f64::from(ink) / width + 0.23 * (x as f64 - expected).abs() / pitch;
            // argmin picks the earliest valley on an exact tie.
            if score < best {
                best = score;
                previous = x;
            }
        }
        bounds.push(previous);
        cost += best;
    }
    bounds.push(run.end);
    cost += 0.5 * letters as f64 * ((pitch / width).max(0.1) / 1.06).ln().abs();
    Some(Choice { bounds, cost })
}

struct Line {
    span: Range<usize>,
    choices: Vec<Choice>,
}

fn lines(crop: &Crop<'_>, vertical: bool, letters: usize) -> Option<Vec<Line>> {
    let (across, length) = crop.projection(vertical);
    let mut bands = spans(across, length as f64 * 0.012);
    let largest = bands.iter().map(Range::len).max()?;
    bands.retain(|span| span.len() as f64 >= (largest as f64 * 0.53).max(4.));
    if bands.is_empty() || bands.len() > letters {
        return None;
    }
    if vertical {
        bands.reverse();
    }
    let single = bands.len() == 1;
    let mut lines = Vec::with_capacity(bands.len());
    for span in bands {
        let profile = crop.band(vertical, span.clone());
        let first = profile.iter().position(|v| *v != 0)?;
        let end = profile.iter().rposition(|v| *v != 0)? + 1;
        let width = span.len();
        let nominal =
            (((end - first) as f64 / (1.04 * width as f64)).round_ties_even() as usize).max(1);
        let min = nominal.saturating_sub(4).max(1);
        let max = (nominal + 5).min(letters);
        // The only feasible path for one line already has a known length.
        let mut choices = Vec::new();
        for count in min..=max {
            if single && count != letters {
                continue;
            }
            if let Some(candidate) = split(&profile, width, first..end, count) {
                choices.push(candidate);
            }
        }
        if choices.is_empty() {
            return None;
        }
        lines.push(Line { span, choices });
    }
    Some(lines)
}

// Keep one predecessor per (line, used) and reconstruct just the winning
// path. The frontier follows insertion order, as in the worker's dictionary.
fn assign(lines: &[Line], letters: usize, vertical: bool, boxes: &mut [u32]) -> Option<f64> {
    let mut frontier = vec![0];
    let mut costs = vec![f64::INFINITY; letters + 1];
    costs[0] = 0.;
    let mut back = vec![0u8; (letters + 1) * lines.len()];
    for (index, line) in lines.iter().enumerate() {
        let mut next = Vec::new();
        let mut best = vec![f64::INFINITY; letters + 1];
        for &used in &frontier {
            for (i, choice) in line.choices.iter().enumerate() {
                let total = used + choice.bounds.len() - 1;
                if total > letters {
                    break;
                }
                let cost = costs[used] + choice.cost;
                if cost < best[total] {
                    if !best[total].is_finite() {
                        next.push(total);
                    }
                    best[total] = cost;
                    back[index * (letters + 1) + total] = i as u8;
                }
            }
        }
        if next.is_empty() {
            return None;
        }
        frontier = next;
        costs = best;
    }
    let score = costs[letters];
    if score / letters as f64 > 0.39 {
        return None;
    }
    let mut used = letters;
    for (index, line) in lines.iter().enumerate().rev() {
        let choice = &line.choices[back[index * (letters + 1) + used] as usize];
        let start = used - (choice.bounds.len() - 1);
        let (a, b) = (line.span.start, line.span.end);
        for (dst, pair) in boxes[start * 4..used * 4]
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(choice.bounds.windows(2))
        {
            let (lo, hi) = (pair[0], pair[1]);
            let rect = if vertical {
                [a, lo, b, hi]
            } else {
                [lo, a, hi, b]
            };
            *dst = rect.map(|n| n as u32);
        }
        used = start;
    }
    Some(score)
}

/// Bit 0 is vertical, bit 1 horizontal. Each successful direction writes
/// the cost and one exclusive pixel box per character in reading order.
/// An empty match is valid and distinct from a declined input.
pub fn impressions(
    width: usize,
    mask: &[u8],
    plan: &[u32],
    boxes: &mut [u32],
    costs: &mut [f64],
) -> Option<usize> {
    let &[count] = plan else {
        return None;
    };
    let letters = count as usize;
    if !(1..=MAX_LETTERS).contains(&letters) || boxes.len() != letters * 8 || costs.len() != 2 {
        return None;
    }
    let crop = Crop::new(width, mask)?;
    let mut flags = 0;
    for (index, vertical) in [true, false].into_iter().enumerate() {
        let dst = &mut boxes[index * letters * 4..(index + 1) * letters * 4];
        if let Some(lines) = lines(&crop, vertical, letters)
            && let Some(cost) = assign(&lines, letters, vertical, dst)
        {
            flags |= 1 << index;
            costs[index] = cost;
        }
    }
    Some(flags)
}
