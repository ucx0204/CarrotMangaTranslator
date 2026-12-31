//! Isolated vertical handwriting can have white paper only a couple of
//! pixels wide before reaching speed lines, a face or a jagged balloon.
//! Work inside that collar; neither the OCR box nor a dilation of the
//! detector is permission to change the contour on the other side.
use super::{Field, loose::within};
use crate::{
    components::{Component, Neighbors, Run, scan},
    masks::distances,
};

#[derive(Default)]
struct Reading {
    strokes: usize,
    body: usize,
    selected: usize,
    ink: usize,
    specks: usize,
    reaches: bool,
    tails: Vec<(Component, Vec<Run>)>,
}

fn boundary(f: &Field<'_>, c: Component) -> bool {
    let r = f.word;
    c.height() >= 2 * f.em
        && c.top < r.y + r.h
        && c.bottom > r.y
        && c.left < r.x + r.w
        && c.right > r.x
}

impl Reading {
    fn measure(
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
        if boundary(f, part) && seen * 16 <= part.area {
            self.reaches = true;
            return Some(());
        }
        let width = part.width();
        let height = part.height();
        let span = width.max(height);
        if seen == 0 {
            if span <= 4 && within(part, f.word) {
                self.specks += 1;
            }
            return Some(());
        }
        if !within(part, f.word)
            || !part.interior(f.frame.w, f.frame.h)
            || span > 2 * f.em
            || seen * 5 < 2 * part.area
            || (dark * 4 < part.area && part.area > 6)
        {
            return None;
        }
        self.strokes += 1;
        self.selected += seen;
        self.ink += part.area;
        self.body += usize::from(span * 2 >= f.em && dark * 3 >= part.area);
        for r in runs {
            ink[r.range()].fill(1)
        }
        // A detached last segment of a broken balloon edge can be
        // classified as punctuation. Look for a continuing contour.
        if part.bottom + f.em / 2 >= f.word.y + f.word.h
            && span * 3 >= f.em
            && height > width
            && part.area <= height * 4
            && seen * 4 < part.area * 3
            && self.tails.len() < 4
        {
            self.tails.push((part, runs.to_vec()));
        }
        Some(())
    }
    fn accepted(&self, f: &Field<'_>) -> bool {
        let a = f.word.w * f.word.h;
        self.reaches
            && self.strokes >= 4
            && self.body >= 3
            && self.specks <= (a / 700).max(4)
            && self.ink * 22 > a
            && self.ink * 4 < a
            && self.selected * 5 >= self.ink * 4
            && self.selected * 2 >= f.mark.iter().filter(|&&v| v != 0).count()
    }
}

fn joins(f: &Field<'_>, part: Component, runs: &[Run], protected: &[u8]) -> bool {
    let w = f.frame.w;
    if runs.len() != part.height() || runs.iter().any(|s| s.range().len() > 6) {
        return false;
    }
    let endpoint = |y: usize| {
        runs.iter()
            .map(|r| r.range())
            .find(|r| r.start / w == y)
            .map(|r| (r.start + r.end - 1) / 2 % w)
    };
    let (Some(head), Some(foot)) = (endpoint(part.top), endpoint(part.bottom - 1)) else {
        return false;
    };
    if head.abs_diff(foot) * 3 < part.height() {
        return false;
    }
    let dx = head as isize - foot as isize;
    let slope = dx as f32 / (part.height() - 1) as f32;
    let x_at = |dy: isize| head as isize + (slope * dy as f32).round() as isize;
    if runs.iter().map(|r| r.range()).any(|a| {
        let x = (a.start + a.end - 1) / 2 % w;
        x_at(part.top as isize - (a.start / w) as isize).abs_diff(x as isize) > 3
    }) {
        return false;
    }
    let mut supported = 0;
    for d in 1..=(f.em / 3).min(part.top) {
        let x = x_at(d as isize);
        let start = x.saturating_sub(4).max(0) as usize;
        let end = (x + 5).clamp(0, w as isize) as usize;
        let row = (part.top - d) * w;
        if start < end && protected[row + start..row + end].contains(&1) {
            supported += 1;
        }
    }
    supported >= 3
}

// Blank collars also occur on top of gray and stippled panels. Test
// smooth pixels behind the collar, not the slope of the speed lines.
fn gray_bank(f: &Field<'_>, stroke: &[f32], edge: &[f32]) -> bool {
    let w = f.frame.w;
    let mut flat = 0;
    let mut gray = 0;
    for i in w..f.gray.len() - w {
        if !(1..w - 1).contains(&(i % w)) {
            continue;
        }
        if stroke[i] <= 3.5 || stroke[i] >= 9. || edge[i] <= 2.5 {
            continue;
        }
        let v = f.gray[i];
        if [i - 1, i + 1, i - w, i + w]
            .iter()
            .all(|&j| v.abs_diff(f.gray[j]) < 7)
        {
            flat += 1;
            gray += usize::from(v <= 242)
        }
    }
    flat < 36 || gray * 12 > flat
}

// Small detached asides can be wedged between a panel rule and a
// character. The larger sample area then measures the character's
// clothing. Only replace the inner, enclosed strokes if the available
// paper is almost white everywhere around them and the illustration
// stops us from sampling a wider bank.
fn narrow_paper(f: &Field<'_>, stroke: &[f32], edge: &[f32], data: &mut [u8]) -> bool {
    if f.em > 24 || f.word.h > 6 * f.em {
        return false;
    }

    // A white keyline over artwork has the same bright inner two pixels
    // as an enclosed aside. Require the white paper to reappear beyond
    // that keyline, away from the neighbouring drawn contours.
    let (mut paper, mut exposed) = (0usize, 0usize);
    let bank = (0.35 * f.em as f32).max(5.)..f.em as f32;
    let (mut clear, mut bright, mut walls, mut outer) = (0usize, 0, 0, 0);
    for (i, &d) in stroke.iter().enumerate() {
        if bank.contains(&d) && edge[i] > 1. {
            exposed += 1;
            paper += usize::from(f.gray[i] >= 244);
        }
        if (2.0..3.0).contains(&d) && edge[i] > 2. {
            if f.gray[i] < 235 {
                return false;
            }
            clear += 1;
            bright += usize::from(f.gray[i] >= 244);
        }
        if (3.0..=5.0).contains(&d) {
            outer += 1;
            walls += usize::from(edge[i] <= 2.);
        }
        if d >= 2. {
            data[i] = 0;
        }
    }
    exposed >= 64
        && paper * 3 >= exposed * 2
        && clear >= 80
        && bright * 100 >= clear * 99
        && walls * 3 >= outer
        && outer > 64
}

fn verify(f: &Field<'_>, ink: &[u8], art: &[u8]) -> Option<Vec<u8>> {
    let w = f.frame.w;
    let stroke = distances(ink, w)?;
    let edge = distances(art, w)?;
    let mut data = vec![0; ink.len()];
    let (mut samples, mut blank, mut marked, mut missing, mut contact) = (0, 0, 0, 0, 0);
    for (i, &d) in stroke.iter().enumerate() {
        if f.mark[i] != 0 {
            marked += 1;
            missing += usize::from(d > 3.5 && edge[i] > 2.);
            contact += usize::from(edge[i] < 1.5);
        }
        if d > 3.5 {
            continue;
        }
        if d >= 1.5 && edge[i] > 2. {
            samples += 1;
            blank += usize::from(f.gray[i] >= 244);
        }
        if d <= 2.5 && (edge[i] > 1.5 || ink[i] != 0) {
            data[i] = 1
        }
    }
    if samples < 48 || missing * 100 > marked || contact * 12 > marked {
        return None;
    }
    let broad = blank * 100 >= samples * 98 && !gray_bank(f, &stroke, &edge);
    (broad
        || (missing == 0
            && contact * 100 <= marked
            && blank * 20 >= 19 * samples
            && narrow_paper(f, &stroke, &edge, &mut data)))
    .then_some(data)
}

// Small lettering has room for just one marked dot at the detector's
// lower edge. Require all three stops, the OCR suffix, regular pitch,
// and no ambiguity with another component before extending that mark.
struct Stop {
    part: Component,
    runs: Vec<Run>,
    witnessed: bool,
}

fn follows(a: Component, b: Component) -> bool {
    let dx = (a.left + a.right).abs_diff(b.left + b.right);
    let step = (b.top + b.bottom).saturating_sub(a.top + a.bottom);
    dx <= 4
        && step >= 5
        && step <= 6 * (a.height() + b.height())
        && a.width().abs_diff(b.width()) <= 2
        && a.height().abs_diff(b.height()) <= 2
        && a.area.min(b.area) * 2 >= a.area.max(b.area)
}

fn finish_pause(f: &Field<'_>, stops: &[Stop], ink: &mut [u8]) -> Option<()> {
    let [a, b, c] = stops else { return None };
    let (x, y, z) = (a.part, b.part, c.part);
    let end = f.word.y + f.word.h;
    if !a.witnessed
        || !follows(x, y)
        || !follows(y, z)
        || ((x.top + x.bottom) + (z.top + z.bottom)).abs_diff(2 * (y.top + y.bottom)) > 3
        || ((x.left + x.right) + (z.left + z.right)).abs_diff(2 * (y.left + y.right)) > 3
        || (z.top + z.bottom).abs_diff(2 * end) > f.em
        || z.bottom - x.top > f.em * 3 / 2
    {
        return None;
    }
    for stop in stops {
        for r in &stop.runs {
            ink[r.range()].fill(1);
        }
    }
    Some(())
}

fn pause_candidate(f: &Field<'_>, part: Component) -> bool {
    let r = f.word;
    let end = r.y + r.h;
    part.width().max(part.height()) * 3 <= f.em
        && part.area * 2 >= part.width() * part.height()
        && part.top + f.em >= end
        && part.bottom <= end + f.em / 4
        && part.left >= r.x
        && part.right <= r.x + r.w
        && part.interior(f.frame.w, f.frame.h)
}

pub(super) fn enclosed_ink(f: &Field<'_>, ending: u32) -> Option<(Vec<u8>, Vec<u8>)> {
    if f.word.h < 3 * f.em || f.word.w * 3 > f.word.h * 2 || f.word.w > f.em * 3 || f.em > 64 {
        return None;
    }
    let mut gray: Vec<_> = f.gray.iter().map(|&v| u8::from(v < 175)).collect();
    let mut ink = vec![0; gray.len()];
    let mut reading = Reading::default();
    let mut stops = Vec::new();
    scan(&mut gray, f.frame.w, Neighbors::Eight, 2, |c, r| {
        if ending == 1 && pause_candidate(f, c) {
            if stops.len() >= 3 {
                return None;
            }
            let witnessed = r.iter().flat_map(|run| run.range()).any(|i| f.mark[i] != 0);
            stops.push(Stop {
                part: c,
                runs: r.to_vec(),
                witnessed,
            });
        }
        reading.measure(f, c, r, &mut ink)
    })?;
    if !reading.accepted(f) {
        return None;
    }
    if ending == 1 {
        finish_pause(f, &stops, &mut ink)?;
    }
    for ((v, &g), &i) in gray.iter_mut().zip(f.gray).zip(&ink) {
        *v = u8::from(g < 175 && i == 0);
    }
    for (part, lines) in reading.tails {
        if ending != 2 && joins(f, part, &lines, &gray) {
            for r in lines {
                ink[r.range()].fill(0);
                gray[r.range()].fill(1);
            }
        }
    }
    let mask = verify(f, &ink, &gray)?;
    Some((ink, mask))
}
