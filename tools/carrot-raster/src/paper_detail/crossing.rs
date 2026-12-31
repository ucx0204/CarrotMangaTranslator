//! Read vertical lettering across a panel rule and the two punctuation
//! stops that can detach from the foot of a handwritten column.
use super::crop;
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dilate_disk,
    masks::distances,
    pattern::lettering_gray,
    stroke::ink_pixels,
    white_paper::Region,
};

struct Reading<'a> {
    bounds: Rect,
    word: Rect,
    gray: Vec<u8>,
    selected: Region<'a>,
}

impl<'a> Reading<'a> {
    fn read(
        stride: usize,
        bitmap: &[u8],
        instance: &'a [u8],
        layout: &[u32],
        len: usize,
    ) -> Option<Self> {
        let bounds = Rect::read(layout)?;
        if layout.len() != 12 || bounds.pixels()? != len || len > 65_536 {
            return None;
        }
        let word = Rect::read(&layout[4..])?;
        let view = crop(bitmap, stride, bounds)?;
        let selected = Region::read(stride, bitmap.len() / 4 / stride, instance, &layout[8..])?;
        let mut gray = plane(len)?;
        lettering_gray(view, stride, bounds.w, &mut gray).then_some(())?;
        Some(Self {
            bounds,
            word,
            gray,
            selected,
        })
    }

    fn selected(&self, i: usize) -> bool {
        self.selected.contains(
            self.bounds.x + i % self.bounds.w,
            self.bounds.y + i / self.bounds.w,
        )
    }

    fn threshold(&self, bits: &mut [u8], level: u8) {
        for (bit, &gray) in bits.iter_mut().zip(&self.gray) {
            *bit = u8::from(gray < level);
        }
    }

    fn between_edges(&self, part: Component, pad: usize) -> bool {
        let frame = self.bounds;
        let word = self.word;
        part.top + frame.y + pad >= word.y
            && part.left + frame.x + pad >= word.x
            && part.right + frame.x <= word.x + word.w + pad
    }

    fn crossing_stem(&self, p: Component) -> bool {
        p.width() <= 81
            && (10..=91).contains(&p.height())
            && p.top >= 8
            && p.top + self.bounds.y <= self.word.y + 34
            && self.between_edges(p, 3)
    }

    fn shoulder(&self, x: usize, y: usize, right: bool) -> Option<usize> {
        let w = self.bounds.w;
        let origin = y * w + x;
        let position = |offset| {
            if right {
                origin + offset
            } else {
                origin - offset
            }
        };
        let (mut dark, mut paper) = (0, 0);
        for d in 7..=19 {
            let i = position(d);
            dark += usize::from(self.gray[i] < 105) + usize::from(self.gray[i + w] < 105);
            for up in 6..=8 {
                paper += usize::from(self.gray[i - up * w] > 228);
            }
        }
        if (dark as f64) < 0.63 * 26. || (paper as f64) < 0.7 * 39. {
            return None;
        }
        let (mut pale, mut peak, mut end) = (0, 0, 0);
        for d in 1..=7 {
            let level = self.gray[position(d)];
            pale += usize::from(level > 210);
            if (2..=5).contains(&d) {
                peak = peak.max(level);
            }
            if level > 175 {
                end = d;
            }
        }
        (pale >= 2 && peak >= 239 && (2..=6).contains(&end)).then_some(end)
    }

    // A stroke may have a counter. Use its outermost runs on each row,
    // exactly as the tight component bitmap would do.
    fn shoulders(&self, p: Component, runs: &[Run]) -> Option<[usize; 7]> {
        let w = self.bounds.w;
        let start = p.top + 3;
        let count = 25.min(p.height() - 5) - 3;
        let mut spans = [(usize::MAX, 0); 22];
        for run in runs {
            let r = run.range();
            let y = r.start / w;
            if !(start..start + count).contains(&y) {
                continue;
            }
            let (left, right) = &mut spans[y - start];
            *left = (*left).min(r.start % w);
            *right = (*right).max((r.end - 1) % w);
        }
        let mut radii = [0; 7];
        for (j, &(left, right)) in spans[..count].iter().enumerate() {
            if left == usize::MAX || right - left > 18 || left < 20 || right + 20 >= w {
                continue;
            }
            if let Some(a) = self.shoulder(left, start + j, false)
                && let Some(b) = self.shoulder(right, start + j, true)
            {
                radii[a] += 1;
                radii[b] += 1;
            }
        }
        (radii.iter().sum::<usize>() >= 4).then_some(radii)
    }

    fn crossing_ink(&self, scratch: &mut [u8], ink: &mut [u8]) -> Option<[usize; 7]> {
        let mut radii = [0; 7];
        self.threshold(scratch, 128);
        scan(scratch, self.bounds.w, Neighbors::Eight, 12, |p, runs| {
            if !self.crossing_stem(p) {
                return Some(());
            }
            let overlap = ink_pixels(runs).filter(|&i| self.selected(i)).count();
            if overlap as f64 >= 0.12 * p.area as f64
                && let Some(support) = self.shoulders(p, runs)
            {
                for (n, k) in radii.iter_mut().zip(support) {
                    *n += k;
                }
                paint(ink, runs);
            }
            Some(())
        })?;
        Some(radii)
    }

    fn has_paper_border(&self, p: Component, runs: &[Run]) -> Option<bool> {
        let r = p.padded(self.bounds.w, self.bounds.h, 4);
        let shape = r.raster(runs, self.bounds.w)?;
        let d = distances(&shape, r.w)?;
        let (mut samples, mut pale) = (0, 0);
        for (i, v) in d.into_iter().enumerate() {
            if (2.0..=3.85).contains(&f64::from(v)) {
                samples += 1;
                pale += usize::from(self.gray[r.index(i, self.bounds.w)] > 236);
            }
        }
        Some(samples >= 10 && pale as f64 >= 0.86 * samples as f64)
    }

    fn paper_ink(
        &self,
        scratch: &mut [u8],
        ink: &mut [u8],
        distance: &[f32],
        radius: f64,
    ) -> Option<()> {
        self.threshold(scratch, 155);
        ink.fill(0);
        scan(scratch, self.bounds.w, Neighbors::Eight, 8, |p, runs| {
            if !self.between_edges(p, 2) || p.bottom + self.bounds.y > self.word.y + self.word.h + 2
            {
                return Some(());
            }
            let near = ink_pixels(runs)
                .filter(|&i| self.selected(i) || f64::from(distance[i]) <= radius)
                .count();
            if near as f64 >= 0.82 * p.area as f64 && self.has_paper_border(p, runs)? {
                paint(ink, runs);
            }
            Some(())
        })
    }
}

fn paint(ink: &mut [u8], runs: &[Run]) {
    for run in runs {
        ink[run.range()].fill(1);
    }
}

pub fn panel_crossing(
    stride: usize,
    bitmap: &[u8],
    instance: &[u8],
    layout: &[u32],
    data: &mut [u8],
) -> Option<usize> {
    let reading = Reading::read(stride, bitmap, instance, layout, data.len())?;
    let mut ink = plane(data.len())?;
    let radii = reading.crossing_ink(data, &mut ink)?;
    let count = radii.iter().sum::<usize>();
    if count == 0 {
        return Some(0);
    }
    // The original list contains integer shoulders 2..6. Select the
    // same sorted rank without allocating one record for every sample.
    let index = (0.8 * count as f64) as usize;
    let mut total = 0;
    let radius = radii.into_iter().position(|n| {
        total += n;
        total > index
    })? as f64
        + 1.7;
    let width = reading.bounds.w;
    let distance = distances(&ink, width)?;
    reading.paper_ink(data, &mut ink, &distance, radius)?;
    let edge = distances(&ink, width)?;
    for (i, bit) in data.iter_mut().enumerate() {
        let d = f64::from(distance[i]);
        *bit =
            u8::from(d <= radius || (d <= radius + 1.5 && reading.gray[i] > 205) || edge[i] <= 2.5);
    }
    Some(1)
}

struct Stem {
    bounds: Component,
    tip: f64,
}

impl Stem {
    fn selected(r: &Reading<'_>, p: Component, runs: &[Run]) -> Option<Self> {
        let (w, h) = (p.width(), p.height());
        if !(6..=32).contains(&h)
            || w < 2
            || (h as f64) < 1.3 * w as f64
            || (p.bottom as f64) < 0.36 * r.bounds.h as f64
            || p.bottom + 3 > r.bounds.h
        {
            return None;
        }
        let (mut owned, mut sum, mut n) = (0, 0, 0);
        for i in ink_pixels(runs) {
            owned += usize::from(r.selected(i));
            if i / r.bounds.w >= p.bottom - 2 {
                sum += i % r.bounds.w;
                n += 1;
            }
        }
        (n > 0 && owned as f64 >= 0.58 * p.area as f64).then(|| Self {
            bounds: p,
            tip: sum as f64 / n as f64,
        })
    }

    fn matches(&self, dot: Component) -> bool {
        let b = self.bounds;
        let gap = dot.top.saturating_sub(b.bottom);
        let width = b.width() as f64;
        let center = dot.left as f64 + (dot.width() - 1) as f64 / 2.;
        gap >= 1
            && gap as f64 <= 3.5_f64.max(0.48 * width)
            && dot.height() as f64 <= 0.54 * b.height() as f64
            && dot.width() as f64 <= 3.0_f64.max(0.72 * width)
            && (center - self.tip).abs() <= 2.0_f64.max(0.35 * width)
    }
}

fn round_stop(part: Component) -> bool {
    let w = part.width() as f64;
    let h = part.height() as f64;
    h >= 2. && w >= 0.5 * h && w <= 1.6 * h && part.area as f64 >= 0.48 * w * h
}

struct Dot {
    bounds: Component,
    runs: Vec<Run>,
}

fn paired<'a>(stems: &[Stem], dots: &'a [Dot]) -> Option<[&'a Dot; 2]> {
    let mut stops = stems.iter().filter_map(|stem| {
        let mut candidates = dots.iter().filter(|d| stem.matches(d.bounds));
        let dot = candidates.next()?;
        candidates.next().is_none().then_some((stem.bounds, dot))
    });
    let (s, a) = stops.next()?;
    let (t, b) = stops.next()?;
    let scale = s.height().max(t.height());
    let dx = a.bounds.left.abs_diff(b.bounds.left);
    if stops.next().is_some()
        || std::ptr::eq(a, b)
        || dx < 3
        || dx > scale
        || a.bounds.top.abs_diff(b.bounds.top) as f64 > 0.45 * scale as f64
        || s.top.abs_diff(t.top) as f64 > 0.42 * scale as f64
    {
        return None;
    }
    Some([a, b])
}

pub fn paired_stops(
    stride: usize,
    bitmap: &[u8],
    instance: &[u8],
    layout: &[u32],
    data: &mut [u8],
) -> Option<usize> {
    let reading = Reading::read(stride, bitmap, instance, layout, data.len())?;
    let width = reading.bounds.w;
    reading.threshold(data, 182);
    let mut stems = Vec::new();
    let mut dots = Vec::new();
    scan(data, width, Neighbors::Eight, 3, |p, runs| {
        if let Some(stem) = Stem::selected(&reading, p, runs) {
            stems.push(stem);
        }
        if round_stop(p) {
            dots.push(Dot {
                bounds: p,
                runs: runs.to_vec(),
            });
        }
        Some(())
    })?;
    let Some(pair) = paired(&stems, &dots) else {
        return Some(0);
    };
    let mut mask = plane(data.len())?;
    for stop in pair {
        paint(&mut mask, &stop.runs);
    }
    // At radius two the chamfer field includes exactly the integer disk.
    dilate_disk(&mask, width, 2, data).then_some(1)
}
