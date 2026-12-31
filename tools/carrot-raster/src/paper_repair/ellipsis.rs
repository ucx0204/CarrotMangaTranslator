//! Confirm runs of three or six dots independently of writing direction.
//! Work in the selection only. Keep runs for the few surviving dots, never
//! a separate rectangle-sized bitmap per connected component.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    masks::dilate_disk,
    rgba::Image,
    stroke::ink_pixels,
    white_paper::Region,
};

struct Reading<'a> {
    page: Image<'a>,
    frame: Rect,
    selected: Region<'a>,
    balloon: Region<'a>,
}

struct Dot {
    part: Component,
    runs: Vec<Run>,
    witnessed: bool,
}

impl Dot {
    fn similar(&self, other: &Self) -> bool {
        let (a, b) = (self.part, other.part);
        a.width().abs_diff(b.width()) <= 2
            && a.height().abs_diff(b.height()) <= 2
            && a.area.min(b.area) as f64 >= 0.57 * a.area.max(b.area) as f64
    }
}

#[derive(Default)]
struct Strokes {
    letters: Vec<Component>,
    fragments: Vec<Component>,
    dots: Vec<Dot>,
}

impl Reading<'_> {
    fn tone(&self, x: usize, y: usize) -> u8 {
        let p = self.page.pixels[(self.frame.y + y) * self.page.width + self.frame.x + x];
        p[0].max(p[1]).max(p[2])
    }

    fn owned(&self, runs: &[Run], area: usize) -> bool {
        let r = self.frame;
        let hits = ink_pixels(runs)
            .filter(|&i| self.selected.contains(r.x + i % r.w, r.y + i / r.w))
            .count();
        hits as f64 >= 0.6 * area as f64
    }

    fn paper_dot(&self, p: Component) -> bool {
        let small = p.width().min(p.height());
        let large = p.width().max(p.height());
        if small < 2
            || large > 8
            || large as f64 > 1.55 * small as f64
            || (p.area as f64) < 0.48 * p.width() as f64 * p.height() as f64
            || p.margin(self.frame.w, self.frame.h) < 3
        {
            return false;
        }
        let (mut shell, mut light) = (0, 0);
        for y in p.top - 3..p.bottom + 3 {
            for x in p.left - 3..p.right + 3 {
                if !self.balloon.contains(self.frame.x + x, self.frame.y + y) {
                    return false;
                }
                if p.rect().contains(x, y, 1) {
                    continue;
                }
                let shade = self.tone(x, y);
                if shade < 228 {
                    return false;
                }
                shell += 1;
                light += usize::from(shade >= 241);
            }
        }
        light as f64 >= 0.9 * shell as f64
    }

    // Query the radius-three disk only around confirmed dots. Its entire
    // extent lies in the projected frame by the paper-dot margin check.
    fn witnessed(&self, runs: &[Run]) -> bool {
        let r = self.frame;
        ink_pixels(runs).any(|i| {
            let x = r.x + i % r.w;
            let y = r.y + i / r.w;
            (y - 3..=y + 3).any(|row| {
                let reach = [3, 2, 2, 0][row.abs_diff(y)];
                (x - reach..=x + reach).any(|col| self.selected.contains(col, row))
            })
        })
    }

    fn classify(&self, scratch: &mut [u8]) -> Option<Strokes> {
        let r = self.frame;
        for (y, row) in scratch.chunks_exact_mut(r.w).enumerate() {
            for (x, pixel) in row.iter_mut().enumerate() {
                *pixel = u8::from(self.tone(x, y) < 150);
            }
        }
        let mut ink = Strokes::default();
        scan(scratch, r.w, Neighbors::Eight, 3, |p, runs| {
            if ink.dots.len() > 180 {
                return Some(());
            }
            let small = p.width().min(p.height());
            let large = p.width().max(p.height());
            if small >= 7 && large <= 65 && p.area >= 28 && self.owned(runs, p.area) {
                ink.letters.push(p);
            } else if self.paper_dot(p) {
                ink.dots.push(Dot {
                    part: p,
                    runs: runs.to_vec(),
                    witnessed: self.witnessed(runs),
                });
            } else if small >= 3
                && (7..=32).contains(&large)
                && p.area >= 12
                && self.owned(runs, p.area)
            {
                ink.fragments.push(p);
            }
            Some(())
        })?;
        Some(ink)
    }
}

#[derive(Clone, Copy)]
struct Axis {
    vertical: bool,
}

impl Axis {
    fn center(self, p: Component) -> usize {
        // Twice the center retains half-pixel baselines.
        if self.vertical {
            p.top + p.bottom
        } else {
            p.left + p.right
        }
    }

    fn across(self, p: Component) -> f64 {
        let extent = if self.vertical {
            p.left + p.right
        } else {
            p.top + p.bottom
        };
        extent as f64 / 2.0
    }

    fn extent(self, p: Component) -> f64 {
        if self.vertical {
            p.height() as f64
        } else {
            p.width() as f64
        }
    }

    fn preceded(self, first: Component, strokes: &Strokes) -> bool {
        let size = first.width().max(first.height());
        strokes.letters.iter().any(|&letter| {
            let end = if self.vertical {
                letter.bottom
            } else {
                letter.right
            };
            let center = self.center(first);
            if center < 2 * end || center > 2 * end + 8 * size {
                return false;
            }
            let offset = self.across(first) - self.across(letter);
            let cross = if self.vertical {
                letter.width()
            } else {
                letter.height()
            };
            if offset.abs() <= 0.35 * cross as f64 {
                return true;
            }
            // Two separate sub-strokes can bracket the dot train.
            let extent = self.extent(letter);
            offset.abs() <= 0.55 * extent
                && strokes.fragments.iter().any(|&other| {
                    self.center(other).abs_diff(self.center(letter)) as f64 / 2.0 <= 0.3 * extent
                        && (self.across(other) - self.across(first)) * offset > 0.
                        && (self.across(other) - self.across(letter)).abs() <= extent
                        && self.extent(other) >= 0.45 * extent
                })
        })
    }

    fn register(self, first: &Dot, strokes: &Strokes, out: &mut [u8]) -> bool {
        if !self.preceded(first.part, strokes) {
            return false;
        }
        let start = self.center(first.part);
        let mut rest: Vec<_> = strokes
            .dots
            .iter()
            .filter(|dot| {
                self.center(dot.part) > start
                    && (self.across(first.part) - self.across(dot.part)).abs() <= 1.5
                    && first.similar(dot)
            })
            .collect();
        // The application sorts connected parts by descending area, then
        // does a stable sort by position along the writing axis.
        rest.sort_by_key(|dot| (self.center(dot.part), std::cmp::Reverse(dot.part.area)));
        let Some(next) = rest.first() else {
            return false;
        };
        let pitch = (self.center(next.part) - start) as f64 / 2.0;
        let size = first.part.width().max(first.part.height()) as f64;
        if pitch < 1.6 * size || pitch > 4.8 * size {
            return false;
        }
        let mut last = first;
        let mut count = 1usize;
        for &dot in &rest {
            let step = (self.center(dot.part) - self.center(last.part)) as f64 / 2.0;
            if (step - pitch).abs() > 1.25_f64.max(0.15 * pitch) {
                break;
            }
            last = dot;
            count += 1;
        }
        if !count.is_multiple_of(3) || !last.witnessed {
            return false;
        }
        for dot in std::iter::once(first).chain(rest).take(count) {
            for run in &dot.runs {
                out[run.range()].fill(1);
            }
        }
        true
    }
}

pub fn register(
    width: usize,
    bitmap: &[u8],
    instance: &[u8],
    paper: &[u8],
    plan: &[u32],
    data: &mut [u8],
) -> Option<usize> {
    let page = Image::new(width, bitmap)?;
    let (&fringe, words) = plan.split_first()?;
    let frame = Rect::read(words)?;
    if words.len() != 12
        || fringe > 64
        || !frame.inside(width, page.height)
        || data.len() != frame.pixels()?
        || data.len() > 600_000
        || frame.w.max(frame.h) < 25
    {
        return None;
    }
    let reading = Reading {
        page,
        frame,
        selected: Region::read(width, page.height, instance, &words[4..])?,
        balloon: Region::read(width, page.height, paper, &words[8..])?,
    };
    // scan consumes the scratch plane, leaving it clear for accepted runs.
    let strokes = reading.classify(data)?;
    if strokes.dots.len() > 180
        || strokes.letters.is_empty()
        || strokes.dots.iter().filter(|d| d.witnessed).count() < 2
    {
        return Some(0);
    }
    let mut found = false;
    for first in strokes.dots.iter().filter(|d| d.witnessed) {
        for vertical in [true, false] {
            found |= Axis { vertical }.register(first, &strokes, data);
        }
    }
    if found && fringe > 0 {
        let mut source = plane(data.len())?;
        source.copy_from_slice(data);
        dilate_disk(&source, frame.w, fringe as usize, data).then_some(())?;
    }
    Some(usize::from(found))
}
