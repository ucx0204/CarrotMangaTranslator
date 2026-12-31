//! Print glow and white keylines. A connected group must contain at least
//! three independently measured letters. Its anchors live on actual ink,
//! which prevents nested bounding boxes from sharing another group's vote.
use crate::{
    Component, Neighbors,
    components::{Run, scan},
    knockout::pale_rings,
    masks::expand_chamfer,
    press::Kernel,
};

struct Glyph {
    component: Component,
    first: usize,
    // Only the 4 extremal sets are needed for both tone passes.
    edges: Vec<Edge>,
}
struct Edge {
    origin: usize,
    horizontal: bool,
    positive: bool,
    soft: bool,
}
struct Ray {
    radius: usize,
    horizontal: bool,
    terminal: usize,
}
struct Anchor {
    first: usize,
    rays: Vec<Ray>,
}

impl Edge {
    /// Only rays free of other ink for 16 samples can vote on a hard
    /// keyline. A soft falloff needs the full 32. The two tone passes
    /// share this geometric check at the original component boundary.
    fn exposed(
        origin: usize,
        horizontal: bool,
        positive: bool,
        ink: &[u8],
        w: usize,
        hard_only: bool,
    ) -> Option<Self> {
        let (at, size, step) = if horizontal {
            (origin % w, w, 1)
        } else {
            (origin / w, ink.len() / w, w)
        };
        let room = if positive { size - 1 - at } else { at };
        if room < 16 {
            return None;
        }
        let mut soft = !hard_only && room >= 32;
        // Each horizontal interval lies on one contiguous row. Test the
        // second half only when this edge can still vote for a soft halo.
        if horizontal {
            let clear = |n: usize| {
                let start = if positive {
                    origin + 1 + n
                } else {
                    origin - n - 16
                };
                ink[start..start + 16] == [0; 16]
            };
            if !clear(0) {
                return None;
            }
            return Some(Self {
                origin,
                horizontal,
                positive,
                soft: soft && clear(16),
            });
        }
        for n in 1..=if soft { 32 } else { 16 } {
            let i = if positive {
                origin + n * step
            } else {
                origin - n * step
            };
            if ink[i] != 0 {
                if n <= 16 {
                    return None;
                }
                soft = false;
                break;
            }
        }
        Some(Self {
            origin,
            horizontal,
            positive,
            soft,
        })
    }
}

impl Glyph {
    // The detector only accepts components up to 66 pixels. Measure the
    // extremal samples on alternate rows and columns directly on their
    // horizontal runs, keeping holes and neighboring strokes independent.
    fn read(
        component: Component,
        runs: &[Run],
        ink: &[u8],
        stride: usize,
        hard_only: bool,
    ) -> Self {
        let mut first = ink.len();
        let mut rows = [(usize::MAX, 0); 33];
        let mut columns = rows;
        for run in runs {
            let r = run.range();
            first = first.min(r.start);
            let y = r.start / stride - component.top;
            if y.is_multiple_of(2) {
                let (left, right) = &mut rows[y / 2];
                *left = (*left).min(r.start);
                *right = (*right).max(r.end - 1);
            }
            let x = r.start % stride - component.left;
            let span = x.div_ceil(2)..(x + r.len()).div_ceil(2);
            let start = r.start + x % 2;
            for (j, (top, bottom)) in columns[span].iter_mut().enumerate() {
                *top = (*top).min(start + 2 * j);
                *bottom = (*bottom).max(start + 2 * j);
            }
        }
        let mut edges = Vec::new();
        for (horizontal, extents) in [(true, &rows), (false, &columns)] {
            for &(start, last) in extents {
                if start == usize::MAX {
                    continue;
                }
                for (origin, positive) in [(last, true), (start, false)] {
                    if let Some(edge) =
                        Edge::exposed(origin, horizontal, positive, ink, stride, hard_only)
                    {
                        edges.push(edge);
                    }
                }
            }
        }
        Self {
            component,
            first,
            edges,
        }
    }
}

fn collect(
    ink: &[u8],
    width: usize,
    hard_only: bool,
    scratch: Option<&mut [u8]>,
) -> Option<Vec<Glyph>> {
    let mut local;
    let work = match scratch {
        Some(work) if work.len() == ink.len() => {
            work.copy_from_slice(ink);
            work
        }
        Some(_) => return None,
        None => {
            local = ink.to_vec();
            &mut local
        }
    };
    let mut glyphs = Vec::new();
    scan(work, width, Neighbors::Eight, 9, |component, runs| {
        if component.width().max(component.height()) <= 66
            && component.width().min(component.height()) >= 3
        {
            glyphs.push(Glyph::read(component, runs, ink, width, hard_only));
        }
        Some(())
    })?;
    Some(glyphs)
}

fn keyline(sample: impl Fn(usize) -> f64) -> Option<usize> {
    let edge = (2..=11).find(|&j| sample(j) <= 150.)?;
    let white = (0..edge).map(&sample).sum::<f64>() / edge as f64;
    let bank: [f64; 4] = std::array::from_fn(|j| sample(j + edge));
    (white >= 239. && bank.iter().all(|&v| v <= 171.) && bank.iter().sum::<f64>() / 4. <= 107.)
        .then_some(edge + 1)
}

fn falloff(sample: impl Fn(usize) -> f64) -> Option<usize> {
    let mut bank: [f64; 9] = std::array::from_fn(|j| sample(j + 23));
    // A strict majority above 209 fixes the median above the brightest
    // acceptable base, including perfectly white blank margins.
    if bank.iter().filter(|&&level| level > 209.).nth(4).is_some() {
        return None;
    }
    bank.sort_unstable_by(f64::total_cmp);
    let base = bank[4];
    if 255. - base < 46. || bank[8] - bank[0] > 15. {
        return None;
    }
    let fraction =
        |i: usize| ((sample(i) + sample(i + 1) + sample(i + 2)) / 3. - base) / (255. - base);
    let (near, mid, outer) = (fraction(0), fraction(4), fraction(9));
    if near < 0.52
        || mid < 0.24
        || outer < 0.06
        || near - mid < 0.025
        || mid - outer < 0.09
        || outer - fraction(15) < 0.036
    {
        return None;
    }
    if (3..20).any(|i| (sample(i) - sample(i - 3)) / 3. > 4.) {
        return None;
    }
    let cutoff = base + 0.035 * (255. - base);
    let radius = (0..32).rfind(|&i| sample(i) > cutoff)? + 1;
    (radius <= 27).then_some(radius)
}

struct Raster<'a> {
    width: usize,
    ink: &'a [u8],
    tone: &'a [f32],
    hard: bool,
}
impl Raster<'_> {
    fn ray(&self, edge: &Edge) -> Option<Ray> {
        if !self.hard && !edge.soft {
            return None;
        }

        let (pos, step) = if edge.horizontal {
            (edge.origin % self.width, 1)
        } else {
            (edge.origin / self.width, self.width)
        };
        // A hard ray first looks for a dark edge. A soft ray checks its
        // far bank first. Read only the samples needed by each test.
        let sample = |j: usize| {
            let offset = (j + 1) * step;
            let i = if edge.positive {
                edge.origin + offset
            } else {
                edge.origin - offset
            };
            f64::from(self.tone[i])
        };
        let radius = if self.hard {
            keyline(sample)?
        } else {
            falloff(sample)?
        };
        let terminal = if edge.positive {
            pos + radius
        } else {
            pos - radius
        };
        Some(Ray {
            radius,
            horizontal: edge.horizontal,
            terminal,
        })
    }

    fn surround(&self, glyphs: &[Glyph], out: &mut [u8]) -> Option<bool> {
        let mut anchors = Vec::new();
        let mut radii = Vec::new();
        let minimum = if self.hard { 2 } else { 3 };
        for glyph in glyphs {
            let rays: Vec<_> = glyph.edges.iter().filter_map(|e| self.ray(e)).collect();
            if rays.len() >= minimum {
                radii.extend(rays.iter().map(|r| r.radius));
                anchors.push(Anchor {
                    first: glyph.first,
                    rays,
                });
            }
        }
        if anchors.len() < 3 {
            return Some(false);
        }
        let q = if self.hard { 0.5 } else { 0.88 };
        let rank = (q * (radii.len() - 1) as f64) as usize;
        let radius = *radii.select_nth_unstable(rank).1 + if self.hard { 1 } else { 2 };
        let mut field = expand_chamfer(self.ink, self.width, radius as f64)?;
        anchors.sort_unstable_by_key(|a| a.first);
        out.fill(0);
        let mut selected = false;
        scan(&mut field, self.width, Neighbors::Eight, 1, |part, runs| {
            if part.area < 3 {
                return Some(());
            }
            let mut edges = Group::default();
            for run in runs {
                let range = run.range();
                let start = anchors.partition_point(|a| a.first < range.start);
                for a in anchors[start..].iter().take_while(|a| a.first < range.end) {
                    edges.add(a);
                }
                if edges.matches(self.hard) {
                    for row in runs {
                        out[row.range()].fill(1);
                    }
                    selected = true;
                    break;
                }
            }
            Some(())
        })?;
        Some(selected)
    }
}

#[derive(Default)]
struct Group {
    count: usize,
    horizontal: Vec<usize>,
    vertical: Vec<usize>,
}
impl Group {
    fn add(&mut self, anchor: &Anchor) {
        self.count += 1;
        for ray in &anchor.rays {
            let bins = if ray.horizontal {
                &mut self.horizontal
            } else {
                &mut self.vertical
            };
            let index = (ray.terminal + 1) / 3;
            if bins.len() < 4 && !bins.contains(&index) {
                bins.push(index);
            }
        }
    }
    fn matches(&self, hard: bool) -> bool {
        self.count >= 3 && (!hard || (self.horizontal.len() >= 4 && self.vertical.len() >= 4))
    }
}

pub(crate) struct PrintedGlow<'a> {
    width: usize,
    ink: &'a [u8],
    letters: Vec<Glyph>,
    hard_only: bool,
}

impl<'a> PrintedGlow<'a> {
    pub(crate) fn detect(
        width: usize,
        ink: &'a [u8],
        hard_only: bool,
        scratch: Option<&mut [u8]>,
    ) -> Option<Self> {
        if width == 0 || !ink.len().is_multiple_of(width) || ink.len() > 1_500_000 {
            return None;
        }
        Some(Self {
            width,
            ink,
            letters: collect(ink, width, hard_only, scratch)?,
            hard_only,
        })
    }

    // Hard keylines never retry the pale-ring estimate. In that case no
    // tone raster is needed until three possible anchors have been found.
    pub(crate) fn possible(&self) -> bool {
        if self.hard_only {
            self.letters
                .iter()
                .filter(|g| g.edges.len() >= 2)
                .nth(2)
                .is_some()
        } else {
            self.letters.len() >= 3
        }
    }

    fn soft(&self, tone: &[f32], out: &mut [u8]) -> Option<bool> {
        let candidates = self
            .letters
            .iter()
            .filter(|g| g.edges.iter().filter(|e| e.soft).nth(2).is_some());
        if candidates.take(3).count() < 3 {
            return Some(false);
        }
        let mut smooth = vec![0.; tone.len()];
        Kernel::Glow.apply(self.width, tone, &mut smooth)?;
        let soft = Raster {
            width: self.width,
            ink: self.ink,
            tone: &smooth,
            hard: false,
        };
        soft.surround(&self.letters, out)
    }

    pub(crate) fn measure(&self, tone: &[f32], out: &mut [u8]) -> Option<bool> {
        if self.ink.len() != tone.len() || self.ink.len() != out.len() {
            return None;
        }
        if !self.possible() {
            return Some(false);
        }
        if !self.hard_only && self.soft(tone, out)? {
            return Some(true);
        }
        let hard = Raster {
            width: self.width,
            ink: self.ink,
            tone,
            hard: true,
        };
        let ready = hard.surround(&self.letters, out)?;
        if self.hard_only || ready {
            return Some(ready);
        }
        let parts = self.letters.iter().map(|g| g.component);
        pale_rings(self.width, tone, self.ink, parts, out)
    }
}

pub fn measure(
    width: usize,
    ink: &[u8],
    tone: &[f32],
    flag: &[u8],
    out: &mut [u8],
) -> Option<usize> {
    if ink.len() != tone.len() || ink.len() != out.len() || !matches!(flag, [0] | [1]) {
        return None;
    }
    PrintedGlow::detect(width, ink, flag[0] == 1, None)?
        .measure(tone, out)
        .map(usize::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn component_extremes_keep_alternate_rows_columns_and_both_ray_lengths() {
        let w = 150;
        let mut ink = vec![0; w * 141];
        for y in 35..101 {
            for x in 41..107 {
                if y == 35 || x == 41 || x == 106 || (x + y) % 4 == 0 {
                    ink[y * w + x] = 1;
                }
            }
        }
        // Two unrelated dots stop a horizontal ray just inside or
        // outside the hard sample length, on two different scan lines.
        ink[39 * w + 122] = 1;
        ink[43 * w + 123] = 1;
        let glyphs = collect(&ink, w, false, None).unwrap();
        assert_eq!(glyphs.len(), 1);
        let glyph = &glyphs[0];
        assert_eq!(glyph.first, 35 * w + 41);
        assert_eq!(glyph.edges.len(), 131);
        assert!(
            !glyph
                .edges
                .iter()
                .any(|e| e.horizontal && e.positive && e.origin == 39 * w + 106)
        );
        assert!(
            glyph
                .edges
                .iter()
                .any(|e| e.horizontal && e.positive && !e.soft && e.origin == 43 * w + 106)
        );
        assert!(
            glyph
                .edges
                .iter()
                .any(|e| !e.horizontal && e.positive && e.soft && e.origin == 99 * w + 105)
        );
    }

    #[test]
    fn blank_margins_only_need_the_bank_or_edge_window() {
        assert_eq!(
            falloff(|i| {
                assert!((23..32).contains(&i));
                255.
            }),
            None
        );
        assert_eq!(
            keyline(|i| {
                assert!((2..12).contains(&i));
                242.
            }),
            None
        );
        for edge in 2..=11 {
            let paper = |i| if i < edge { 239. } else { 107. };
            assert_eq!(keyline(paper), Some(edge + 1));
        }
    }

    #[test]
    fn reject_flat_ramps_and_art_edges() {
        let mut ramp = [170.; 32];
        for (i, v) in ramp.iter_mut().enumerate().take(16) {
            *v += 5. * (16 - i) as f64;
        }
        assert_eq!(falloff(|i| ramp[i]), Some(16));
        ramp[9] = 250.;
        assert_eq!(falloff(|i| ramp[i]), None);
        let mut line = [244.; 16];
        line[5..].fill(41.);
        assert_eq!(keyline(|i| line[i]), Some(6));
        line[7] = 175.;
        assert_eq!(keyline(|i| line[i]), None);
    }

    #[test]
    fn hard_and_soft_rays_stop_at_each_covered_endpoint() {
        for forward in [true, false] {
            for distance in 1..=33 {
                let mut ink = [0; 67];
                ink[if forward {
                    33 + distance
                } else {
                    33 - distance
                }] = 180;
                let candidate = Edge::exposed(33, true, forward, &ink, 67, false);
                assert_eq!(
                    candidate.as_ref().map(|e| e.soft),
                    (distance > 16).then_some(distance > 32)
                );
                let hard = Edge::exposed(33, true, forward, &ink, 67, true);
                assert_eq!(
                    hard.as_ref().map(|e| e.soft),
                    (distance > 16).then_some(false)
                );
            }
        }
    }

    #[test]
    fn disconnected_letters_on_the_page_boundary_do_not_wrap() {
        for w in [3, 4, 5, 11, 20] {
            let ink: Vec<_> = (0..w * 44).map(|i| u8::from(i / w % 5 < 3)).collect();
            let mut out = vec![8; ink.len()];
            assert_eq!(
                measure(w, &ink, &vec![249.; ink.len()], &[0], &mut out),
                Some(0)
            );
        }
    }
}
