//! A balloon outline can interrupt one of the paper banks. Check the
//! unprinted stock before the host registers detector masks, then separate
//! type from the projecting rim using the original ownership and distance
//! tests. Detector hits count byte values. Ownership counts pixels.
use super::letter_body;
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
    dialogue::{compact, detached, paper_color, repeated},
    masks::distances,
    pattern::Frame,
    stroke::{ink_pixels, threshold},
    white_paper::Region,
};

const LIMIT: usize = 90_000;

pub fn stock(
    width: usize,
    bitmap: &[u8],
    owner: &[u8],
    plan: &[u32],
    tone: &mut [u8],
) -> Option<usize> {
    let page = Frame::page(bitmap, width)?;
    let frame = Rect::read(plan)?;
    let word = Rect::read(plan.get(4..)?)?;
    let owner = Region::read(width, page.h, owner, plan.get(8..)?)?;
    if plan.len() != 12
        || tone.len() > LIMIT
        || frame.pixels()? != tone.len()
        || !frame.inside(width, page.h)
        || frame.intersection(word) != Some(word)
    {
        return None;
    }
    let Some([_, white, _]) = paper_color(bitmap, width, word, 0).filter(|color| color[1] >= 252)
    else {
        return Some(0);
    };
    let mut outside = 0usize;
    for (y, row) in frame.rows().zip(tone.chunks_exact_mut(frame.w)) {
        for (col, level) in row.iter_mut().enumerate() {
            let x = frame.x + col;
            let &[b, g, r, alpha] = page.pixel(x, y);
            if alpha != 255 || b != g || r != g {
                return Some(0);
            }
            *level = g;
            if g < 140 && !owner.contains(x, y) {
                outside += 1;
            }
        }
    }
    Some(if outside * 2 >= word.w.max(word.h) {
        usize::from(white)
    } else {
        0
    })
}

struct Field<'a> {
    frame: Rect,
    word: Rect,
    em: f64,
    text: Region<'a>,
    owner: Region<'a>,
    tone: &'a [u8],
    white: u8,
}

#[derive(Default)]
struct Support {
    hits: usize,
    owned: usize,
    inside: usize,
    depth: usize,
    bold: usize,
}

enum Kind {
    Ignore,
    Rim,
    Mark,
    Letter,
}

impl Field<'_> {
    fn heavy(&self) -> bool {
        let w = self.word;
        self.em >= 28. && w.w as f64 <= self.em * 2. && 2 * w.h >= 3 * w.w
    }

    fn support(&self, runs: &[Run], weight: Option<&[f32]>) -> Support {
        let r = self.frame;
        let w = self.word;
        let t = self.text.bounds;
        let mut s = Support::default();
        for i in ink_pixels(runs) {
            let x = r.x + i % r.w;
            let y = r.y + i / r.w;
            if !w.contains(x, y, 0) {
                continue;
            }
            let depth = (x - w.x)
                .min(y - w.y)
                .min(w.x + w.w - 1 - x)
                .min(w.y + w.h - 1 - y);
            s.inside += 1;
            s.depth = s.depth.max(depth);
            if t.contains(x, y, 0) {
                s.hits += usize::from(self.text.data[(y - t.y) * t.w + x - t.x]);
            }
            s.owned += usize::from(self.owner.contains(x, y));
            s.bold += usize::from(weight.is_some_and(|d| d[i] >= 2.));
        }
        s
    }

    fn side_mark(&self, p: Component) -> bool {
        let center = (self.frame.x + p.left) as f64 + p.width() as f64 / 2.;
        p.area as f64 <= self.em
            && p.width().max(p.height()) as f64 <= 0.35 * self.em
            && (center - self.word.x as f64 - self.word.w as f64 / 2.).abs() > 0.3 * self.em
    }

    fn classify(&self, p: Component, s: &Support, heavy: bool) -> Option<Kind> {
        if s.inside == 0 {
            return Some(Kind::Ignore);
        }
        if s.inside < p.area {
            return (s.depth as f64 <= self.em * 0.8).then_some(Kind::Rim);
        }
        if p.area < 3 && s.hits == 0 {
            return Some(Kind::Ignore);
        }
        let ratio = if letter_body(p) { 0.4 } else { 0.25 };
        if !detached(p, self.frame, self.word)
            || p.width().max(p.height()) as f64 > 2.1 * self.em
            || p.width().min(p.height()) as f64 > 1.35 * self.em
            || (s.hits as f64) < ratio * p.area as f64
            || (s.owned as f64) < 0.4 * p.area as f64
        {
            return None;
        }
        if !heavy {
            return Some(Kind::Letter);
        }
        if s.bold == 0 && self.side_mark(p) {
            return Some(Kind::Mark);
        }
        (s.bold as f64 >= 0.12 * p.area as f64).then_some(Kind::Letter)
    }

    fn separated(&self, p: Component, index: usize, parts: &[Component]) -> bool {
        if p.area as f64 > 2. * self.em {
            return false;
        }
        let near = p.padded(self.frame.w, self.frame.h, (0.6 * self.em).ceil() as usize);
        !parts.iter().enumerate().any(|(j, &other)| {
            j != index
                && letter_body(other)
                && other.left <= near.x + near.w
                && other.right >= near.x
                && other.top <= near.y + near.h
                && other.bottom >= near.y
        })
    }
}

#[derive(Default)]
struct Content {
    border: usize,
    unowned: usize,
    contact: usize,
    marks: usize,
    detected: usize,
    owned: usize,
    letters: Vec<Component>,
}

impl Content {
    fn registered(&self, f: &Field<'_>) -> bool {
        let word = f.word;
        if f.heavy() {
            if self.marks < 3 || self.contact as f64 > 0.1 * self.border as f64 {
                return false;
            }
        } else if self.contact > 0 {
            return false;
        }
        if 2 * self.border < word.w.max(word.h) || 2 * self.unowned < self.border {
            return false;
        }
        let bodies = self.letters.iter().filter(|&&p| letter_body(p)).count();
        let area = self.letters.iter().map(|p| p.area).sum::<usize>() as f64;
        let total = (word.w * word.h) as f64;
        if bodies < 5
            || self.letters.len() > 6 * bodies
            || area < 0.05 * total
            || area > 0.35 * total
            || (self.detected as f64) < 0.9 * area
            || (self.owned as f64) < 0.94 * area
        {
            return false;
        }
        let compact: Vec<_> = self
            .letters
            .iter()
            .copied()
            .filter(|&p| compact(p))
            .collect();
        !repeated(&compact)
            && self.letters.iter().enumerate().all(|(i, &p)| {
                p.left + f.frame.x >= word.x + 2
                    && p.top + f.frame.y >= word.y + 2
                    && p.right + f.frame.x + 2 <= word.x + word.w
                    && p.bottom + f.frame.y + 2 <= word.y + word.h
                    && !f.separated(p, i, &self.letters)
            })
    }
}

#[derive(Default)]
struct Samples {
    close: bool,
    samples: usize,
    still: usize,
    light: usize,
    active: usize,
    near: usize,
}

impl Samples {
    fn consistent(&self, word: Rect) -> bool {
        self.close
            && self.samples as f64 >= 0.1 * word.w as f64 * word.h as f64
            && self.still as f64 >= 0.9 * self.samples as f64
            && self.light as f64 >= 0.965 * self.samples as f64
            && self.near as f64 >= 0.8 * self.active as f64
    }
}

impl Field<'_> {
    fn separate(&self, rim: &mut [u8], ink: &mut [u8]) -> Option<bool> {
        let w = self.frame.w;
        let weight = if self.heavy() {
            for (v, &bit) in ink.iter_mut().zip(rim.iter()) {
                *v = 1 - bit;
            }
            Some(distances(ink, w)?)
        } else {
            None
        };
        ink.fill(0);
        let mut scratch = rim.to_vec();
        let mut content = Content::default();
        let (mut n, mut valid) = (0, true);
        scan(&mut scratch, w, Neighbors::Eight, 1, |part, runs| {
            n += 1;
            if !valid || n > 320 {
                return Some(());
            }
            let check = self.support(runs, weight.as_deref());
            match self.classify(part, &check, weight.is_some()) {
                None => valid = false,
                Some(Kind::Ignore) => {}
                Some(Kind::Rim) => {
                    content.border += check.inside;
                    content.unowned += check.inside - check.owned;
                    content.contact += check.hits;
                }
                Some(Kind::Mark) => content.marks += 1,
                Some(Kind::Letter) => {
                    content.detected += check.hits;
                    content.owned += check.owned;
                    content.letters.push(part);
                    for run in runs {
                        ink[run.range()].fill(1);
                        rim[run.range()].fill(0);
                    }
                }
            }
            Some(())
        })?;
        Some(valid && n <= 320 && content.registered(self))
    }

    fn mask(&self, strokes: &[f32], edge: &[f32], data: &mut [u8]) -> bool {
        let gap = 5.5_f64.min(self.em * 0.23);
        let mut samples = Samples::default();
        let mut missing = 0;
        data.fill(0);
        for y in self.word.rows() {
            let offset = self.frame.row(y, self.word).start;
            for u in 0..self.word.w {
                let i = offset + u;
                let x = self.word.x + u;
                let a = f64::from(strokes[i]);
                let d = f64::from(edge[i]);
                let g = self.tone[i];
                let delta = g.abs_diff(self.white);
                let detected = self.text.contains(x, y);
                let owned = self.owner.contains(x, y);
                samples.close |= a == 0. && d <= 4.;
                if detected {
                    samples.active += 1;
                    samples.near += usize::from(a <= 3.5);
                } else if owned && a.min(d) >= gap {
                    samples.samples += 1;
                    samples.still += usize::from(delta <= 1);
                    samples.light += usize::from(delta <= 5);
                }
                if owned && a.min(d) >= 2.5 && g < 220 {
                    return false;
                }
                if a > 5.5 || d <= a + 0.6 || delta <= 1 || (d <= 2. && a > 0.) {
                    continue;
                }
                if owned {
                    data[i] = 1;
                } else if g < 220 && a <= 1.5 {
                    missing += 1;
                    if detected || missing > 8 {
                        return false;
                    }
                }
            }
        }
        samples.consistent(self.word)
    }
}

pub fn letters(
    width: usize,
    tone: &[u8],
    owner: &[u8],
    text: &[u8],
    plan: &[u32],
    params: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let frame = Rect::read(plan)?;
    let word = Rect::read(plan.get(4..)?)?;
    let &[em, white] = params else { return None };
    if plan.len() != 16
        || tone.len() > LIMIT
        || width != frame.w
        || frame.pixels()? != tone.len()
        || out.len() != tone.len()
        || !frame.inside(65535, 65535)
        || frame.intersection(word) != Some(word)
        || !(12.0..=64.0).contains(&em)
        || !(252.0..=255.0).contains(&white)
        || white.fract() != 0.
    {
        return None;
    }
    let field = Field {
        frame,
        word,
        em,
        tone,
        white: white as u8,
        owner: Region::read(65535, 65535, owner, &plan[8..])?,
        text: Region::read(65535, 65535, text, &plan[12..])?,
    };
    let mut rim = threshold(tone, 140)?;
    if !field.separate(&mut rim, out)? {
        return Some(0);
    }
    let strokes = distances(out, width)?;
    let border = distances(&rim, width)?;
    Some(usize::from(field.mask(&strokes, &border, out)))
}
