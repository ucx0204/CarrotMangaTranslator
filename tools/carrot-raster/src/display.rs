//! Large printed titles. Recover only flat ink with a white keyline and
//! independent peers, or a broken crossbar backed by an upright column.
//! Thin and thick strokes share one 8-connected visit.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dilate_disk,
    masks::distances,
    stroke::{frames, ink_pixels, threshold},
};

struct Field<'a> {
    window: Rect,
    source: Rect,
    tone: &'a [u8],
    distance: Vec<f32>,
}

struct Letter {
    bounds: Component,
    thickness: f64,
    missing: usize,
    runs: Vec<Run>,
}

impl Letter {
    fn peer(&self, other: &Self) -> bool {
        let a = self.bounds;
        let b = other.bounds;
        let span = a.width().max(a.height()) as f64;
        let size = b.width().max(b.height()) as f64;
        !std::ptr::eq(self, other)
            && other.thickness > 0.4 * self.thickness
            && other.thickness < 2.5 * self.thickness
            && size > 0.25 * span
            && size < 4. * span
            && (a.left.abs_diff(b.left).min(a.top.abs_diff(b.top)) as f64) < 1.15 * span
    }
}

fn flat(histogram: &[usize; 256], interior: usize, near: f64) -> bool {
    let mut modes = [0; 142];
    for (v, mode) in modes.iter_mut().enumerate() {
        *mode = histogram[v.saturating_sub(4)..=v + 4].iter().sum::<usize>();
    }
    let dominant = modes.iter().copied().max().unwrap_or_default();
    if dominant as f64 >= 0.78 * interior as f64 {
        return true;
    }
    if (dominant as f64) < 0.46 * interior as f64 || near < 0.82 {
        return false;
    }
    // The first peak wins a tie, as in the portable histogram.
    let peak = modes
        .iter()
        .position(|&v| v == dominant)
        .unwrap_or_default();
    modes[peak.saturating_sub(13)..142.min(peak + 14)].fill(0);
    let second = modes.into_iter().max().unwrap_or_default();
    (dominant + second) as f64 >= 0.94 * interior as f64
}

impl Field<'_> {
    fn candidate(&self, part: Component) -> bool {
        let (w, h) = (part.width(), part.height());
        let (x, y) = (self.window.x + part.left, self.window.y + part.top);
        part.margin(self.window.w, self.window.h) > 2
            && w.min(h) >= 30
            && (48..=430).contains(&w.max(h))
            && self.source.contains(x, y, 3)
            && self.source.contains(x + w - 1, y + h - 1, 3)
    }

    fn keyline(&self, part: Component, runs: &[Run]) -> Option<bool> {
        let w = self.window.w;
        let box_ = part.padded(w, self.window.h, 2);
        let inner = box_.raster(runs, w)?;
        let mut outer = plane(inner.len())?;
        dilate_disk(&inner, box_.w, 2, &mut outer).then_some(())?;
        let (mut white, mut total) = (0, 0);
        for (i, (&a, &b)) in outer.iter().zip(&inner).enumerate() {
            if a == 0 || b != 0 {
                continue;
            }
            total += 1;
            white += usize::from(self.tone[box_.index(i, w)] > 223);
        }
        Some(white as f64 >= 0.62 * total as f64)
    }

    fn measure(
        &self,
        part: Component,
        runs: &[Run],
        depth: &[f32],
        letters: &mut Vec<Letter>,
    ) -> Option<()> {
        let mut hist = [0; 256];
        let mut widths = Vec::new();
        widths.try_reserve_exact(part.area).ok()?;
        let (mut covered, mut near, mut missing, mut interior) = (0, 0, 0, 0);
        for i in ink_pixels(runs) {
            let d = f64::from(self.distance[i]);
            covered += usize::from(d == 0.);
            near += usize::from(d <= 4.3);
            missing += usize::from(d > 2.8);
            widths.push(depth[i]);
            if depth[i] >= 2.5 {
                interior += 1;
                hist[self.tone[i] as usize] += 1;
            }
        }
        let area = part.area as f64;
        if (covered as f64) < 0.48 * area
            || (near as f64) < 0.57 * area
            || (interior as f64) < 0.24 * area
            || !flat(&hist, interior, near as f64 / area)
            || !self.keyline(part, runs)?
        {
            return Some(());
        }
        let rank = (0.78 * (widths.len() - 1) as f64) as usize;
        let thickness = f64::from(*widths.select_nth_unstable_by(rank, f32::total_cmp).1);
        letters.push(Letter {
            bounds: part,
            thickness,
            missing,
            runs: runs.to_vec(),
        });
        Some(())
    }

    fn bar_candidate(&self, p: Component) -> bool {
        let (w, h) = (p.width(), p.height());
        (22..=95).contains(&w)
            && (2..=12).contains(&h)
            && w as f64 >= 4.1 * h as f64
            && p.area as f64 >= 0.54 * w as f64 * h as f64
            && p.margin(self.window.w, self.window.h) >= 7
            && p.bottom + w + 7 <= self.window.h
    }

    fn partial_bar(&self, p: Component, runs: &[Run]) -> bool {
        let w = p.width();
        let mut touched = 0;
        for i in ink_pixels(runs) {
            let d = f64::from(self.distance[i]);
            if d > 0.46 * w as f64 {
                return false;
            }
            touched += usize::from(d == 0.);
        }
        touched as f64 >= 0.08 * p.area as f64 && touched as f64 <= 0.83 * p.area as f64
    }

    fn backed_by_print(&self, p: Component) -> bool {
        let stride = self.window.w;
        let (mut white, mut bank) = (0, 0);
        for y in p.top - 5..p.bottom + 5 {
            for x in p.left - 5..p.right + 5 {
                if p.rect().contains(x, y, 2) {
                    continue;
                }
                bank += 1;
                white += usize::from(self.tone[y * stride + x] > 237);
            }
        }
        if (white as f64) < 0.92 * bank as f64 {
            return false;
        }
        let mut lower = 0;
        let limit = p.height() as f64 + 0.68 * p.width() as f64;
        for dy in p.height() + 3..limit.ceil() as usize {
            for x in p.left..p.right {
                let i = (p.top + dy) * stride + x;
                lower += usize::from(self.tone[i] < 142 && self.distance[i] <= 1.);
            }
        }
        lower as f64 >= 0.8 * p.width() as f64
    }
}

fn paint(out: &mut Vec<u8>, len: usize, runs: &[Run]) -> Option<()> {
    if out.is_empty() {
        *out = plane(len)?;
    }
    for run in runs {
        out[run.range()].fill(1);
    }
    Some(())
}

pub fn complete(
    width: usize,
    tone: &[u8],
    owned: &[u8],
    words: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    if tone.len() != out.len() || tone.len() != owned.len() {
        return None;
    }
    let completed = selected(width, tone, words, || distances(owned, width))?;
    finish(&completed, width, out)
}

/// Ordinary text windows often have no plausible title stroke. Defer
/// projecting the owner, both distance fields and the completion plane
/// until a connected shape can use them.
pub(crate) fn selected(
    width: usize,
    tone: &[u8],
    words: &[u32],
    mut owner_distance: impl FnMut() -> Option<Vec<f32>>,
) -> Option<Vec<u8>> {
    let (window, source) = frames(width, tone.len(), words)?;
    if tone.len() > 1_500_000 {
        return None;
    }
    let upright = source.h >= 320 && source.h as f64 >= 2.5 * source.w as f64;
    let mut dark = threshold(tone, 142)?;
    let mut completed = Vec::new();
    let mut letters = Vec::new();
    let mut field = Field {
        window,
        source,
        tone,
        distance: Vec::new(),
    };
    let mut depth = None;
    scan(
        &mut dark,
        width,
        Neighbors::Eight,
        if upright { 65 } else { 360 },
        |p, runs| {
            let bar = upright && field.bar_candidate(p);
            let letter = p.area >= 360 && field.candidate(p);
            if !bar && !letter {
                return Some(());
            }
            if field.distance.is_empty() {
                field.distance = owner_distance()?;
                if field.distance.len() != tone.len() {
                    return None;
                }
            }
            if bar && field.partial_bar(p, runs) && field.backed_by_print(p) {
                paint(&mut completed, tone.len(), runs)?;
            }
            if letter {
                if depth.is_none() {
                    let paper: Vec<_> = tone.iter().map(|&v| u8::from(v >= 142)).collect();
                    depth = Some(distances(&paper, width)?);
                }
                field.measure(p, runs, depth.as_deref()?, &mut letters)?;
            }
            Some(())
        },
    )?;
    for letter in &letters {
        if letter.missing >= 20
            && letters
                .iter()
                .filter(|other| letter.peer(other))
                .nth(1)
                .is_some()
        {
            paint(&mut completed, tone.len(), &letter.runs)?;
        }
    }
    Some(completed)
}

pub(crate) fn finish(completed: &[u8], width: usize, out: &mut [u8]) -> Option<usize> {
    if completed.is_empty() {
        return Some(0);
    }
    dilate_disk(completed, width, 2, out).then_some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_words_do_not_request_a_distance_plane() {
        let words = [3, 7, 48, 52, 12, 10, 40, 36];
        let mut tone = vec![255; 48 * 52];
        // Large enough to be scanned, too narrow to be title lettering.
        for y in 10..39 {
            tone[48 * y + 12..48 * y + 26].fill(42);
        }
        let strokes = selected(48, &tone, &words, || panic!("unnecessary owner projection"));
        assert_eq!(strokes, Some(vec![]));
    }

    #[test]
    fn first_mode_and_split_ink_follow_print_ownership() {
        let mut hist = [0; 256];
        hist[7] = 47;
        hist[72] = 47;
        hist[98] = 6;
        assert!(flat(&hist, 100, 0.82));
        assert!(!flat(&hist, 100, 0.819));
        hist[7] = 46;
        assert!(!flat(&hist, 100, 1.));
    }

    #[test]
    fn malformed_windows_never_touch_the_destination() {
        let mut result = [83; 16];
        let words = [0, 0, 4, 4, 0, 0, 4, 4];
        assert_eq!(complete(4, &[0; 16], &[1; 15], &words, &mut result), None);
        assert_eq!(
            complete(4, &[0; 16], &[1; 16], &words[..7], &mut result),
            None
        );
        assert_eq!(result, [83; 16]);
    }
}
