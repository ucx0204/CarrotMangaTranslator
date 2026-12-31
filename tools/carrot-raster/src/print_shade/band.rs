//! Black lettering on white stock crossing onto a flat gray panel strip.
//! Only the measured type and its light keyline may replace source pixels.
use super::{Field, Proposal, lettering::Print};
use crate::{
    Rect,
    components::{Component, Neighbors, scan},
    mask_bounds,
    masks::expand_chamfer,
};

const EDGE: f64 = 1.5;

// Accept a faint disconnected fleck only inside a glyph, with registered
// black strokes on both sides and underneath.
fn inside_letter(f: &Field<'_>, c: Component, ink: &[u8]) -> bool {
    let w = f.frame.w;
    let x = (c.left + c.right) / 2;
    let y = (c.top + c.bottom) / 2;
    let r = f.em / 4;
    c.width() <= 2
        && c.height() <= 2
        && (x.saturating_sub(r)..x).any(|k| ink[y * w + k] != 0)
        && (x + 1..w.min(x + r + 1)).any(|k| ink[y * w + k] != 0)
        && (y + 1..f.frame.h.min(y + f.em / 3 + 1)).any(|k| ink[k * w + x] != 0)
}

// Grow registered strokes through their antialiased ends. Require almost
// all the dark core to be registered even after these components merge.
fn lettering(f: &Field<'_>) -> Option<(Vec<u8>, Vec<u8>)> {
    let w = f.frame.w;
    let print = Print::locate(f)?;
    let mut bits: Vec<_> = f.gray.iter().map(|&v| u8::from(v < 198)).collect();
    let mut ink = vec![0; bits.len()];
    let mut other = vec![0; bits.len()];
    let mut groups = 0;
    scan(&mut bits, w, Neighbors::Eight, 1, |c, runs| {
        let mut dark = 0;
        let mut found = 0;
        for i in runs.iter().flat_map(|run| run.range()) {
            dark += usize::from(f.gray[i] < 128);
            found += usize::from(print.ink[i] != 0);
        }
        let target = if found > 0 {
            if found * 10 < dark * 9
                || found * 3 < c.area
                || !c.interior(w, f.frame.h)
                || c.width().max(c.height()) > f.em * 2
                || runs
                    .iter()
                    .flat_map(|run| run.range())
                    .any(|i| print.distance[i] > f.em as f32 * 0.45)
            {
                return None;
            }
            groups += 1;
            &mut ink
        } else if dark == 0 && inside_letter(f, c, &print.ink) {
            &mut ink
        } else {
            &mut other
        };
        for r in runs {
            target[r.range()].fill(1);
        }
        Some(())
    })?;
    (groups >= 3).then_some((ink, other))
}

fn flat(line: &[u8]) -> Option<u8> {
    let mean =
        ((line.iter().map(|&v| usize::from(v)).sum::<usize>() + line.len() / 2) / line.len()) as u8;
    line.iter().all(|&v| v.abs_diff(mean) <= 5).then_some(mean)
}

struct Stock {
    levels: Vec<u8>,
    step: usize,
}

impl Stock {
    fn read(f: &Field<'_>, text: Rect, reach: usize, inset: usize) -> Option<Self> {
        let w = f.frame.w;
        let span = f.em.div_ceil(3).clamp(8, 16);
        let tab = inset + span;
        if text.x < tab
            || text.x + text.w + tab > w
            || f.word.x < tab
            || f.word.x + f.word.w + tab > w
        {
            return None;
        }
        let mut levels = Vec::new();
        let mut step = None;
        let bottom = text.y + text.h;
        for y in text.y..f.frame.h.min(bottom + reach + 1) {
            let row = &f.gray[y * w..y * w + w];
            let left = flat(&row[inset..tab])?;
            let right = flat(&row[w - tab..w - inset])?;
            if left.abs_diff(right) > 2 {
                return None;
            }
            let tone = u8::midpoint(left, right);
            if step.is_some() || tone < 251 {
                let (at, initial) = *step.get_or_insert((y, tone));
                if at < text.y + f.em / 3
                    || at + f.em / 3 > bottom
                    || !(210..=237).contains(&tone)
                    || tone.abs_diff(initial) > 3
                {
                    return None;
                }
                // A completely exposed row of the same stock is required
                // *before* the panel line, including its antialiased edge.
                if y >= bottom
                    && row
                        .iter()
                        .enumerate()
                        .all(|(x, &v)| f.allows(x, y) && v.abs_diff(tone) <= 6)
                {
                    return Some(Self { levels, step: at });
                }
            }
            levels.push(tone);
        }
        None
    }
}

pub(super) fn restore(f: &Field<'_>) -> Option<Proposal> {
    let word = f.word;
    if f.em < 14
        || word.w < 3 * word.h
        || word.w < 4 * f.em
        || 3 * word.h < 2 * f.em
        || word.h > 5 * f.em / 2
    {
        return None;
    }
    let w = f.frame.w;
    // Each probe is at most five levels from its side mean and six
    // from the two-sided midpoint. Both must cross 244 on the same row
    // for a drop from 251 or more to 237 or less. Test before registration.
    let inset = (f.em / 6).clamp(3, 8);
    let falls = |i: usize| f.gray[i - w] >= 244 && f.gray[i] < 244;
    if !word
        .rows()
        .skip(1)
        .any(|y| falls(y * w + inset) && falls((y + 1) * w - 1 - inset))
    {
        return None;
    }
    let (ink, other) = lettering(f)?;
    let mut text = mask_bounds(
        &ink,
        w,
        Rect {
            x: 0,
            y: 0,
            ..f.frame
        },
    )??;
    let fringe = expand_chamfer(&ink, w, EDGE)?;
    let guard = expand_chamfer(&other, w, 2.)?;
    // A faint pixel above the first stroke needs its own verified row.
    if let Some(y) = text.y.checked_sub(1)
        && (y * w..y * w + w).any(|i| fringe[i] != 0 && guard[i] == 0 && f.gray[i] < 249)
    {
        text.y = y;
        text.h += 1;
    }
    if text.w * 4 < 3 * word.w
        || text.x + f.em / 3 < word.x
        || text.x + text.w > word.x + word.w + f.em / 3
        || text.y < word.y
        || text.y + text.h > word.y + word.h
    {
        return None;
    }
    let reach = (f.em * 18).div_ceil(100).clamp(5, 9);
    let stock = Stock::read(f, text, reach, inset)?;
    let halo = expand_chamfer(&ink, w, reach as f64)?;
    if f.mark.iter().zip(&halo).any(|(&v, &ok)| v != 0 && ok == 0) {
        return None;
    }
    let mut data = vec![0; ink.len()];
    let mut tone = f.gray.to_vec();
    let mut crossing = [0; 2];
    let (mut exposed, mut noisy) = (0, 0);
    let mut lights = [0; 2];
    for (k, level) in stock.levels.into_iter().enumerate() {
        let y = text.y + k;
        let lower = y >= stock.step;
        for x in 0..w {
            let i = y * w + x;
            if !f.allows(x, y) {
                return None;
            }
            let v = f.gray[i];
            let diff = v.abs_diff(level);
            let side = usize::from(x >= w / 2);
            if y == stock.step && ink[i] != 0 && ink[i - w] != 0 {
                crossing[side] += 1;
            }
            if guard[i] != 0 {
                if lower || (fringe[i] != 0 && diff > 5) {
                    return None;
                }
                continue;
            }
            if lower && halo[i] == 0 {
                exposed += 1;
                noisy += usize::from(diff >= 3);
            }
            let keyline = lower && halo[i] != 0 && v > level;
            if !keyline && fringe[i] == 0 {
                if diff > 6 {
                    return None;
                }
                continue;
            }
            if keyline && v - level >= 15 {
                lights[side] += 1;
            }
            if diff > 2 {
                data[i] = 1;
                tone[i] = level;
            }
        }
    }
    // Both halves must have ink crossing the step and a real white outline.
    // Require exposed paper between and beneath the glyphs to agree too.
    if crossing.iter().any(|&n| n * 24 < word.w)
        || lights.iter().any(|&n| n * 2 < word.w)
        || exposed < 2 * word.w
        || noisy * 10 > exposed
    {
        return None;
    }
    Some(Proposal { ink, data, tone })
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 196;
    const H: usize = 76;
    const N: usize = W * H;
    const PLAN: [u32; 9] = [400, 200, W as u32, H as u32, 418, 218, 160, 40, 20];

    // Two ink rails and a bar, including a weak fleck inside the first
    // glyph, over a horizontal edge. The narrow line on the left and both
    // panel strokes belong to the illustration.
    fn caption(step: usize, level: u8) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        let mut paper = vec![255; N];
        for (y, row) in paper.as_chunks_mut::<W>().0.iter_mut().enumerate() {
            match y {
                52 => row.fill(241),
                53 | 54 | 62 => row.fill(8),
                _ if (step..52).contains(&y) => row.fill(level - (y % 2) as u8),
                _ => {}
            }
            if y < 32 {
                row[20..23].copy_from_slice(&[186, 32, 197]);
            }
        }
        let mut gray = paper.clone();
        let mut mark = vec![0; N];
        for cx in (32usize..=164).step_by(22) {
            for y in 25usize..=47 {
                for x in cx - 9..=cx + 9 {
                    let (dx, dy) = (x.abs_diff(cx), y.abs_diff(36));
                    let i = y * W + x;
                    if (dx.abs_diff(5) <= 1 && dy <= 8) || (dx <= 5 && dy <= 1) {
                        gray[i] = 16;
                        mark[i] = 1;
                    } else if (dx.abs_diff(5) <= 4 && dy <= 11) || (dx <= 8 && dy <= 4) {
                        gray[i] = 255;
                    }
                }
            }
        }
        gray[27 * W + 27] = 219;
        gray[32 * W + 32] = 166;
        (paper, gray, mark)
    }

    #[test]
    fn restores_the_two_paper_levels_and_preserves_nearby_art() {
        for (y, v) in [(34, 216), (36, 237), (38, 224)] {
            let (paper, gray, mark) = caption(y, v);
            let f = Field::read(W, &gray, &mark, &[0], &PLAN).unwrap();
            let p = restore(&f).unwrap();
            for i in 0..N {
                assert_eq!(p.data[i], u8::from(gray[i] != paper[i]), "pixel {i}");
                assert_eq!(p.tone[i], paper[i], "tone {i}");
                assert!(p.ink[i] <= p.data[i] && p.ink[i] >= mark[i]);
            }
        }
    }

    #[test]
    fn requires_matching_margins_and_clear_paper_before_the_panel_rule() {
        let (paper, src, mark) = caption(36, 224);
        let reject = |case: &str, edit: &dyn Fn(&mut [u8])| {
            let mut gray = src.clone();
            edit(&mut gray);
            let f = Field::read(W, &gray, &mark, &[0], &PLAN).unwrap();
            assert!(restore(&f).is_none(), "{case}");
        };
        reject("no step", &|g| {
            for v in &mut g[36 * W..52 * W] {
                if *v >= 210 {
                    *v = 255;
                }
            }
        });
        reject("uneven step", &|g| g[37 * W - 16..37 * W].fill(255));
        reject("second step", &|g| g[39 * W..40 * W].fill(216));
        reject("rule touches the keyline", &|g| g[46 * W..47 * W].fill(0));
        reject("unregistered ink below", &|g| g[42 * W + 16] = 16);
        reject("figure joined to print", &|g| {
            for y in 0..28 {
                g[y * W + 27] = 12;
            }
        });
        reject("only one half crosses the step", &|g| {
            for v in &mut g[36 * W + W / 2..37 * W] {
                if *v < 100 {
                    *v = 255;
                }
            }
        });
        reject("no white border", &|g| {
            for i in 36 * W..52 * W {
                if g[i] == 255 {
                    g[i] = paper[i];
                }
            }
        });
        reject("pattern between the glyphs", &|g| {
            for i in 36 * W..52 * W {
                if (18..W - 18).contains(&(i % W)) && g[i] == paper[i] {
                    g[i] = if i % 2 == 0 { 219 } else { 228 };
                }
            }
        });
    }

    #[test]
    fn rejects_an_unregistered_or_clipped_reading() {
        let (_, src, mark) = caption(36, 224);
        let missing = vec![0; N];
        assert!(restore(&Field::read(W, &src, &missing, &[0], &PLAN).unwrap()).is_none());
        let mut owner = vec![1; N];
        let plan = [&PLAN[..], &PLAN[..4]].concat();
        assert!(restore(&Field::read(W, &src, &mark, &owner, &plan).unwrap()).is_some());
        owner[41 * W + 40] = 0;
        let f = Field::read(W, &src, &mark, &owner, &plan).unwrap();
        assert!(restore(&f).is_none());
    }
}
