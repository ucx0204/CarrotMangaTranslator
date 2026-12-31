//! Gray caption stock behind outlined black type. Registration, paper
//! estimation and writing are separate. A successful fit is a proposal
//! for the usual neighbouring-block and selection checks, never a page edit.
use crate::{Rect, white_paper::Region};

mod band;
mod collars;
mod dots;
pub mod fade;
mod lettering;
pub mod loose;
pub mod notes;
mod pitch;
mod plaid;
mod samples;
mod surface;

const MAX_FIELD: usize = 112_000;

struct Field<'a> {
    gray: &'a [u8],
    mark: &'a [u8],
    frame: Rect,
    word: Rect,
    em: usize,
    limit: Option<Region<'a>>,
}

impl<'a> Field<'a> {
    fn read(
        width: usize,
        gray: &'a [u8],
        mark: &'a [u8],
        owner: &'a [u8],
        plan: &[u32],
    ) -> Option<Self> {
        let frame = Rect::read(plan)?;
        let mut word = Rect::read(plan.get(4..)?)?;
        let em = *plan.get(8)? as usize;
        let limit = match &plan[9..] {
            [] if owner == [0] => None,
            shape if shape.len() == 4 => {
                let bounds = Rect::read(shape)?;
                if bounds.pixels()? != owner.len() {
                    return None;
                }
                Some(Region {
                    bounds,
                    data: owner,
                })
            }
            _ => return None,
        };
        word.x = word.x.checked_sub(frame.x)?;
        word.y = word.y.checked_sub(frame.y)?;
        if width != frame.w
            || !word.inside(width, frame.h)
            || frame.pixels()? != gray.len()
            || mark.len() != gray.len()
            || gray.len() > MAX_FIELD
            || frame.w < 8
            || frame.h < 8
            || frame.w.max(frame.h) > 2048
            || !(9..=88).contains(&em)
        {
            return None;
        }
        Some(Self {
            gray,
            mark,
            frame,
            word,
            em,
            limit,
        })
    }

    fn allows(&self, x: usize, y: usize) -> bool {
        self.limit
            .is_none_or(|mask| mask.contains(self.frame.x + x, self.frame.y + y))
    }

    // White balloons vastly outnumber shaded ones. Require some flat
    // midtones between the glyphs before allocating any auxiliary planes.
    fn varied(&self) -> bool {
        let Rect { x, w, .. } = self.word;
        let goal = (w * self.word.h / 65).max(36);
        let mut count = 0;
        for y in self.word.rows() {
            let row = y * self.frame.w + x;
            for i in row + 1..row + w - 1 {
                let g = self.gray[i];
                if self.mark[i] == 0
                    && (12..=244).contains(&g)
                    && g.abs_diff(self.gray[i - 1]) < 6
                    && g.abs_diff(self.gray[i + 1]) < 6
                {
                    count += 1;
                    if count >= goal {
                        return true;
                    }
                }
            }
        }
        false
    }

    fn render(&self) -> Option<Proposal> {
        if let Some(screen) = dots::restore(self) {
            return Some(screen);
        }
        if let Some(sheet) = plaid::restore(self) {
            return Some(sheet);
        }
        if self.word.w > self.word.h * 2 {
            return band::restore(self);
        }
        if self.word.w < 16 || self.word.h < 25 || !self.varied() {
            return None;
        }
        let print = lettering::Print::locate(self)?;
        let samples = samples::Paper::read(self, &print)?;
        samples.restore(self, print)
    }
}

struct Proposal {
    ink: Vec<u8>,
    data: Vec<u8>,
    tone: Vec<u8>,
}

/// A zero result is an ordinary abstention. Only publish after the entire
/// reading is accounted for, including punctuation inside the white halo.
pub fn print_shade(
    width: usize,
    gray: &[u8],
    mark: &[u8],
    owner: &[u8],
    plan: &[u32],
    masks: &mut [u8],
    pixels: &mut [u8],
) -> Option<usize> {
    let f = Field::read(width, gray, mark, owner, plan)?;
    let n = gray.len();
    if masks.len() != 2 * n || pixels.len() != 3 * n {
        return None;
    }
    let Some(p) = f.render() else { return Some(0) };
    let (ink, data) = masks.split_at_mut(n);
    ink.copy_from_slice(&p.ink);
    data.copy_from_slice(&p.data);
    for (rgb, v) in pixels.as_chunks_mut::<3>().0.iter_mut().zip(p.tone) {
        rgb.fill(v)
    }
    Some(1)
}

#[cfg(test)]
mod tests;
