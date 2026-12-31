//! Ink on exposed white stock, for example a slanted exclamation between
//! a burst and a face. The white collars are local to the individual
//! strokes. A nearby illustration must not lower the threshold for them.
use super::Field;
use crate::{
    Rect,
    components::{Component, Neighbors, Run, scan},
    masks::distances,
};

#[derive(Default)]
struct Reading {
    body: Vec<Component>,
    dots: Vec<(Component, Vec<Run>)>,
    coverage: usize,
    selected: usize,
    strong: usize,
    unmarked_dots: usize,
}

pub(super) fn within(c: Component, r: Rect) -> bool {
    c.left >= r.x && c.right <= r.x + r.w && c.top >= r.y && c.bottom <= r.y + r.h
}

fn punctuation(c: Component, em: usize) -> bool {
    let w = c.width();
    let h = c.height();
    w.max(h) * 10 <= em * 4 && 5 * c.area >= 2 * w * h && c.area >= 3
}

fn aligned(dot: Component, known: Component, em: usize) -> bool {
    if !punctuation(known, em) {
        return false;
    }
    let x = (known.left + known.right).abs_diff(dot.left + dot.right);
    let y = (known.top + known.bottom).abs_diff(dot.top + dot.bottom);
    x.min(y) * 3 <= em && x.max(y) <= em && dot.area <= known.area * 3 && known.area <= 3 * dot.area
}

impl Reading {
    fn inspect(
        &mut self,
        f: &Field<'_>,
        part: Component,
        runs: &[Run],
        ink: &mut [u8],
    ) -> Option<()> {
        let mut seen = 0;
        let mut dark = 0;
        for i in runs.iter().flat_map(|r| r.range()) {
            seen += usize::from(f.mark[i] != 0);
            dark += usize::from(f.gray[i] < 103);
        }
        if seen == 0 {
            // A sparse screen can have white rings around all glyphs. Its
            // repeated unselected dots are artwork, not blank paper.
            if part.width().max(part.height()) <= 4 && within(part, f.word) {
                self.unmarked_dots += 1;
                if self.unmarked_dots >= 8 {
                    return None;
                }
            }
            return Some(());
        }
        let span = part.width().max(part.height());
        if !within(part, f.word)
            || !part.interior(f.frame.w, f.frame.h)
            || span > 2 * f.em
            || dark * 4 < part.area
        {
            return (seen <= 2 && seen * 50 < part.area).then_some(());
        }
        if seen * 5 < part.area * 2 {
            if self.dots.len() >= 4 || !punctuation(part, f.em) {
                return None;
            }
            self.dots.push((part, runs.to_vec()));
            return Some(());
        }
        for r in runs {
            ink[r.range()].fill(1)
        }
        self.strong += usize::from(span * 2 >= f.em && dark * 2 >= part.area);
        self.coverage += part.area;
        self.selected += seen;
        self.body.push(part);
        Some(())
    }
    fn supported(&self, f: &Field<'_>) -> bool {
        let area = f.word.w * f.word.h;
        self.strong >= 3
            && self.body.len() >= 5
            && self.selected >= 95
            && self.coverage * 24 >= area
            && self.coverage * 3 < area
            && self.selected * 4 >= self.coverage * 3
            && self.selected * 5 >= f.mark.iter().filter(|&&v| v != 0).count() * 3
    }

    fn components(f: &Field<'_>) -> Option<(Vec<u8>, Vec<u8>)> {
        let mut ink = vec![0; f.gray.len()];
        let mut dark: Vec<_> = f.gray.iter().map(|&v| u8::from(v < 175)).collect();
        let mut word = Self::default();
        scan(&mut dark, f.frame.w, Neighbors::Eight, 2, |c, runs| {
            word.inspect(f, c, runs, &mut ink)
        })?;
        if !word.supported(f) {
            return None;
        }
        // A faint second stop can miss the detector by all but a pixel.
        // Require a separate measured stop in the same row or column.
        for (dot, runs) in word.dots {
            if !word.body.iter().any(|&p| aligned(dot, p, f.em)) {
                return None;
            }
            for r in runs {
                ink[r.range()].fill(1)
            }
        }
        for ((v, &g), &a) in dark.iter_mut().zip(f.gray).zip(&ink) {
            *v = u8::from(g < 175 && a == 0)
        }
        Some((ink, dark))
    }
}

fn propose(f: &Field<'_>) -> Option<(Vec<u8>, Vec<u8>)> {
    let w = f.frame.w;
    let r = f.word;
    if r.h.max(r.w) < 2 * f.em
        || r.h.min(r.w) < 13
        || r.x < 4
        || r.y < 4
        || r.x + r.w + 4 > f.frame.w
        || r.y + r.h + 4 > f.frame.h
    {
        return None;
    }
    let (ink, art) = Reading::components(f)?;
    let away = distances(&art, w)?;
    let stroke = distances(&ink, w)?;
    let mut data = vec![0; ink.len()];
    let (mut white, mut rim, mut contacts, mut marked) = (0, 0, 0, 0);
    for (i, &d) in stroke.iter().enumerate() {
        let protected = away[i] <= 1.5;
        if f.mark[i] != 0 {
            if d > 4. {
                return None;
            }
            marked += 1;
            contacts += usize::from(protected)
        }
        if d > 8. {
            continue;
        }
        if d >= 2.5 && away[i] > 2. {
            rim += 1;
            white += usize::from(f.gray[i] >= 246)
        }
        if d <= 3. && (!protected || ink[i] != 0) {
            data[i] = 1
        }
    }
    if contacts * 100 > marked || rim < 80 || white * 200 < rim * 197 {
        return None;
    }
    Some((ink, data))
}

/// No external owner may be ignored. The caller supplies an unassigned
/// original word and applies the normal peer protection after this proof.
pub fn loose_print(
    width: usize,
    gray: &[u8],
    mark: &[u8],
    plan: &[u32],
    masks: &mut [u8],
) -> Option<usize> {
    let (plan, ending) = match plan {
        [spec @ .., tail @ (1 | 2)] if spec.len() == 9 => (spec, *tail),
        _ if plan.len() == 9 => (plan, 0),
        _ => return None,
    };
    if masks.len() != gray.len().checked_mul(2)? {
        return None;
    }
    let f = Field::read(width, gray, mark, &[0], plan)?;
    let Some((ink, data)) = propose(&f).or_else(|| super::collars::enclosed_ink(&f, ending)) else {
        return Some(0);
    };
    let (registered, patch) = masks.split_at_mut(gray.len());
    registered.copy_from_slice(&ink);
    patch.copy_from_slice(&data);
    Some(1)
}
