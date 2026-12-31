//! Small neighbouring type on white paper. Work from whole source strokes:
//! after compositing, a surviving half of a kana can look like a new dot.
//! No output reaches the caller until its source and surrounding paper agree.
use super::Field;
use crate::components::{Component, Neighbors, Run, scan};
mod evidence;
use evidence::{Candidate, Kind};

struct Print<'a> {
    sheet: Field<'a>,
    data: &'a [u8],
    ruby: bool,
    ending: bool,
}

impl Print<'_> {
    // The ordinary paper fitter already chose the substrate. Never extend
    // its decision from a white highlight across a gradient or a screen.
    fn white(&self, rgb: &[u8]) -> bool {
        if rgb.len() == 3 {
            return rgb == [255; 3];
        }
        self.data
            .iter()
            .zip(rgb.as_chunks::<3>().0)
            .all(|(&d, &[b, g, r])| d == 0 || (b >= 252 && b == g && g == r))
    }

    fn anchors(&self) -> Option<usize> {
        let f = &self.sheet;
        let mut cleared = 0;
        let mut hits = 0;
        let mut left = 0;
        let x = f.word.x;
        for y in f.word.rows() {
            let line = y * f.frame.w + x;
            for i in line..line + f.word.w {
                if f.gray[i] >= 180 {
                    continue;
                }
                if self.data[i] != 0 {
                    cleared += 1;
                    hits += usize::from(f.mark[i] != 0);
                } else if f.allows(i % f.frame.w, y) {
                    left += 1;
                }
            }
        }
        (left > 0
            && left * 3 < cleared
            && cleared * 4 >= 5 * f.em * f.em
            && hits * 10 >= cleared * 7)
            .then_some(cleared)
    }

    fn propose(&self, c: Component, runs: &[Run]) -> Option<Candidate> {
        let f = &self.sheet;
        let word = f.word;
        if c.left < word.x
            || c.right > word.x + word.w
            || c.top < word.y
            || c.bottom > word.y + word.h
            || c.left < 3
            || c.top < 3
            || c.right + 3 > f.frame.w
            || c.bottom + 3 > f.frame.h
            || c.width() * 5 > 9 * f.em
            || c.height() * 5 > 9 * f.em
            || c.area > 2 * f.em * f.em
        {
            return None;
        }
        let mut selected = 0;
        let mut marked = 0;
        let mut missing = 0;
        let mut dark = 0;
        let mut minimum = u8::MAX;
        for i in runs.iter().flat_map(|r| r.range()) {
            if !f.allows(i % f.frame.w, i / f.frame.w) {
                return None;
            }
            marked += usize::from(f.mark[i] != 0);
            selected += usize::from(self.data[i] != 0);
            dark += usize::from(f.gray[i] < 162);
            minimum = minimum.min(f.gray[i]);
            missing += usize::from(self.data[i] == 0 && f.gray[i] < 180);
        }
        if missing == 0 || minimum >= 135 || dark * 4 < c.area {
            return None;
        }
        let mut kind = self.support(c, marked, selected)?;
        // A faint detached accent needs its own detector vote as well as
        // a larger, partially printed note enclosing its entire footprint.
        if minimum >= 123 {
            if kind != Kind::Note
                || selected != 0
                || marked * 4 < c.area
                || dark * 4 < c.area * 3
                || c.width().min(c.height()) < 2
                || c.width().max(c.height()) * 4 > f.em
            {
                return None;
            }
            kind = Kind::Accent;
        }
        let positions = runs
            .iter()
            .flat_map(|r| r.range())
            .filter(|&i| self.data[i] == 0)
            .collect();
        Some(Candidate {
            bounds: c,
            kind,
            positions,
        })
    }

    fn candidates(&self) -> Option<Vec<Candidate>> {
        let f = &self.sheet;
        let mut mask: Vec<u8> = f.gray.iter().map(|v| u8::from(*v < 225)).collect();
        let mut parts = Vec::new();
        scan(&mut mask, f.frame.w, Neighbors::Eight, 4, |c, runs| {
            if let Some(candidate) = self.propose(c, runs) {
                if parts.len() >= 96 {
                    return None;
                }
                parts.push(candidate);
            }
            Some(())
        })?;
        Some(parts)
    }

    fn allowed(&self, i: usize) -> bool {
        let f = &self.sheet;
        let x = i % f.frame.w;
        let y = i / f.frame.w;
        x >= f.word.x
            && y >= f.word.y
            && x < f.word.x + f.word.w
            && y < f.word.y + f.word.h
            && f.allows(x, y)
    }

    // Check the *joint* exterior of the strokes. A rule or unrecognised
    // drawing close to the proposed region is a reason to leave it alone.
    fn checked(&self, parts: &[Candidate], cap: usize) -> Option<Vec<usize>> {
        let f = &self.sheet;
        let w = f.frame.w;
        let mut draft = Vec::new();
        for p in parts {
            if !p.supported(parts, f.em) {
                continue;
            }
            if draft.len() + p.positions.len() > cap {
                return None;
            }
            draft.extend_from_slice(&p.positions);
        }
        if draft.is_empty() {
            return None;
        }
        let mut selected = vec![false; self.data.len()];
        for &i in &draft {
            selected[i] = true
        }
        let mut touch = 0;
        let mut bright = 0;
        for k in 0..draft.len() {
            let i = draft[k];
            for dy in 0..5 {
                let start = i - 2 * w - 2 + dy * w;
                for j in start..start + 5 {
                    if self.data[j] != 0 {
                        touch += 1;
                        bright += 1;
                        continue;
                    }
                    if selected[j] {
                        continue;
                    }
                    let v = f.gray[j];
                    if v < 225 {
                        return None;
                    }
                    if dy.abs_diff(2) == 2 || j.abs_diff(start + 2) == 2 {
                        touch += 1;
                        bright += usize::from(v >= 242);
                    }
                    if v < 253
                        && dy.abs_diff(2) <= 1
                        && j.abs_diff(start + 2) <= 1
                        && self.allowed(j)
                    {
                        if draft.len() == cap {
                            return None;
                        }
                        selected[j] = true;
                        draft.push(j);
                    }
                }
            }
        }
        (touch >= 16 && bright * 10 >= touch * 9).then_some(draft)
    }
}

pub fn complete(
    width: usize,
    gray: &[u8],
    mark: &[u8],
    owner: &[u8],
    plan: &[u32],
    paper: (&[u8], &[u8]),
    indices: &mut [u32],
) -> Option<usize> {
    let (&flags, layout) = plan.split_last()?;
    let sheet = Field::read(width, gray, mark, owner, layout)?;
    let (data, rgb) = paper;
    if sheet.limit.is_none()
        || data.len() != gray.len()
        || flags > 3
        || !(rgb.len() == 3 || rgb.len() == 3 * gray.len())
        || indices.is_empty()
    {
        return None;
    }
    let p = Print {
        sheet,
        data,
        ruby: flags & 1 != 0,
        ending: flags & 2 != 0,
    };
    let Some(cleared) = p.anchors() else {
        return Some(0);
    };
    if !p.white(rgb) {
        return Some(0);
    }
    let Some(parts) = p.candidates() else {
        return Some(0);
    };
    if parts.is_empty() {
        return Some(0);
    }
    let cap = (cleared / 4).min(indices.len()).min(3072);
    let Some(chosen) = p.checked(&parts, cap) else {
        return Some(0);
    };
    for (&i, word) in chosen.iter().zip(indices) {
        *word = i as u32
    }
    Some(chosen.len())
}

#[cfg(test)]
mod tests;
