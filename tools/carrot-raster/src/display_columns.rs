//! Vertical columns with a continuous white rim and mixed-tone title masks.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dilate_disk,
    masks::distances,
    stroke::{enclosed, frames, ink_pixels},
    windows::mask_bounds,
};

struct Field<'a> {
    tone: &'a [u8],
    distance: Vec<f32>,
    w: usize,
    h: usize,
}

impl<'a> Field<'a> {
    fn new(gray: &'a [u8], owned: &[u8], w: usize) -> Option<Self> {
        Some(Self {
            tone: gray,
            distance: distances(owned, w)?,
            w,
            h: gray.len() / w,
        })
    }
    fn selected(&self, p: Component, runs: &[Run], fraction: f64) -> bool {
        let (mut close, mut distant) = (0, 0);
        for i in ink_pixels(runs) {
            let d = self.distance[i];
            close += usize::from(d <= 3.5);
            distant += usize::from(d > 23.);
        }
        close as f64 >= fraction * p.area as f64 && distant as f64 <= 0.03 * p.area as f64
    }

    fn boundary(
        &self,
        p: Component,
        runs: &[Run],
        level: u8,
        covered: Option<&[u8]>,
    ) -> Option<f64> {
        let (pad, radius) = if covered.is_some() {
            (4, 3.1)
        } else {
            (3, 2.85)
        };
        let rect = p.padded(self.w, self.h, pad);
        let mask = rect.raster(runs, self.w)?;
        let d = distances(&mask, rect.w)?;
        let (mut total, mut dark) = (0, 0);
        for (i, v) in d.into_iter().enumerate() {
            if v == 0. || f64::from(v) > radius {
                continue;
            }
            let pos = rect.index(i, self.w);
            if covered.is_some_and(|core| core[pos] != 0) {
                continue;
            }
            total += 1;
            dark += i32::from(self.tone[pos] < level);
        }
        Some(if total < 12 {
            0.
        } else {
            f64::from(dark) / f64::from(total)
        })
    }

    fn printed(&self, rect: Rect, part: &[u8], fill: &[u8]) -> Option<bool> {
        let mut dark = plane(fill.len())?;
        let (mut area, mut letters) = (0usize, 0usize);
        for (i, &inside) in fill.iter().enumerate() {
            if inside == 0 {
                continue;
            }
            area += 1;
            if part[i] == 0 && self.tone[rect.index(i, self.w)] < 80 {
                dark[i] = 1;
                letters += 1;
            }
        }
        if (letters as f64) < 0.07 * area as f64 {
            return Some(false);
        }
        let mut cores = 0;
        scan(&mut dark, rect.w, Neighbors::Eight, 9, |p, _| {
            cores += usize::from(p.width() >= 2 && p.height() >= 3);
            Some(())
        })?;
        Some(cores >= 5)
    }

    fn columns(&self, selected: Rect, complete: &mut [u8]) -> Option<bool> {
        let mut anchors = Vec::new();
        let mut paired = false;
        let mut work: Vec<_> = self.tone.iter().map(|&v| u8::from(v >= 226)).collect();
        scan(&mut work, self.w, Neighbors::Eight, 5, |p, runs| {
            if p.margin(self.w, self.h) <= 3 || !self.selected(p, runs, 0.26) {
                return Some(());
            }
            let edge = self.boundary(p, runs, 190, None)?;
            if edge < 0.47 {
                return Some(());
            }
            let rect = p.rect();
            let data = rect.raster(runs, self.w)?;
            let fill = enclosed(&data, rect.w)?;
            if !paired
                && column_shape(rect, selected)
                && edge >= 0.73
                && self.selected(p, runs, 0.43)
                && self.printed(rect, &data, &fill)?
            {
                paired = anchors.iter().any(|&other| neighboring(rect, other));
                anchors.push(rect);
            }
            rect.merge(&fill, complete, self.w);
            Some(())
        })?;
        Some(paired)
    }

    fn terminals(&self, core: &mut [u8]) -> Option<()> {
        let distance = distances(core, self.w)?;
        let mut work: Vec<_> = self
            .tone
            .iter()
            .zip(core.iter())
            .map(|(&v, &bit)| u8::from(v > 22 && bit == 0))
            .collect();
        let mut candidates = Vec::new();
        scan(&mut work, self.w, Neighbors::Eight, 240, |p, runs| {
            if p.margin(self.w, self.h) <= 3 || p.area > 3500 || p.width().max(p.height()) > 88 {
                return Some(());
            }
            let mut tones = Vec::with_capacity(p.area);
            let (mut attached, mut far) = (0, 0);
            for i in ink_pixels(runs) {
                if distance[i] > 41. {
                    return Some(());
                }
                tones.push(self.tone[i]);
                attached += usize::from(f64::from(distance[i]) < 2.15);
                far += usize::from(distance[i] > 30.);
            }
            let last = p.area - 1;
            if (attached as f64) < 5f64.max(0.12 * (p.width() + p.height()) as f64)
                || far > last - (0.94 * last as f64) as usize
            {
                return Some(());
            }
            tones.sort_unstable();
            if tones[3 * last / 4] - tones[last / 4] >= 40 {
                candidates.push((p, runs.to_vec()));
            }
            Some(())
        })?;
        // The covered pixels affect the next boundary. Use stable descending area
        // order, matching maskComponents even for equal-size terminals.
        candidates.sort_by_key(|(p, _)| std::cmp::Reverse(p.area));
        for (p, runs) in candidates {
            if self.boundary(p, &runs, 16, Some(core))? < 0.72 {
                continue;
            }
            let rect = p.rect();
            let fill = enclosed(&rect.raster(&runs, self.w)?, rect.w)?;
            rect.merge(&fill, core, self.w);
        }
        Some(())
    }

    fn attached(&self, p: Component, runs: &[Run], d: &[f32]) -> Option<Option<Vec<u8>>> {
        let (mut inside, mut near, mut beyond) = (0, 0, 0);
        for i in ink_pixels(runs) {
            if d[i] > 24. {
                return Some(None);
            }
            inside += usize::from(d[i] == 0.);
            near += usize::from(d[i] <= 1.);
            beyond += usize::from(d[i] > 15.);
        }
        if (inside as f64) < 0.59 * p.area as f64
            || p.area - inside < 3
            || beyond as f64 > 0.025 * p.area as f64
        {
            return Some(None);
        }
        let rect = p.rect();
        let data = rect.raster(runs, self.w)?;
        let fill = enclosed(&data, rect.w)?;
        if rect.w < 38 && rect.h < 48 && near as f64 > 0.75 * p.area as f64 {
            return Some(Some(fill));
        }
        let letters = fill
            .iter()
            .enumerate()
            .filter(|&(i, &v)| v != 0 && data[i] == 0 && self.tone[rect.index(i, self.w)] < 140)
            .take(6)
            .count();
        Some((letters >= 6).then_some(fill))
    }

    fn bright_rims(&self, core: &mut [u8]) -> Option<()> {
        let d = distances(core, self.w)?;
        let mut extras = plane(core.len())?;
        let mut work = plane(core.len())?;
        let mut attached = false;
        for level in [242, 250] {
            for (dst, &v) in work.iter_mut().zip(self.tone) {
                *dst = u8::from(v >= level);
            }
            scan(&mut work, self.w, Neighbors::Eight, 12, |p, runs| {
                if p.width() > 118 || p.height() > 420 || p.width().min(p.height()) < 3 {
                    return Some(());
                }
                if let Some(fill) = self.attached(p, runs, &d)? {
                    p.rect().merge(&fill, &mut extras, self.w);
                    attached = true;
                }
                Some(())
            })?;
        }
        drop(d);
        if attached {
            let fringe = distances(&extras, self.w)?;
            for (v, f) in core.iter_mut().zip(fringe) {
                *v = u8::from(*v != 0 || f64::from(f) < 2.6);
            }
        }
        Some(())
    }

    fn uniform(&self, rect: Rect, runs: &[Run]) -> Option<bool> {
        let mut outside = rect.raster(runs, self.w)?;
        for v in &mut outside {
            *v ^= 1;
        }
        let inside = distances(&outside, rect.w)?;
        let mut hist = [0u32; 256];
        let mut samples = 0;
        for (i, &d) in inside.iter().enumerate() {
            if outside[i] == 0 && f64::from(d) >= 2.2 {
                samples += 1;
                hist[self.tone[rect.index(i, self.w)] as usize] += 1;
            }
        }
        if samples < 40 {
            return Some(false);
        }
        let mut mass = 0;
        for (i, &count) in hist.iter().enumerate() {
            mass += count;
            if i >= 11 {
                mass -= hist[i - 11];
            }
            if f64::from(mass) >= 0.69 * f64::from(samples) {
                return Some(true);
            }
        }
        Some(false)
    }

    fn glyphs(&self, height: usize, light: bool) -> Option<Vec<usize>> {
        let mut sizes = Vec::new();
        let mut work: Vec<_> = self
            .tone
            .iter()
            .map(|&v| u8::from(if light { v > 221 } else { v < 105 }))
            .collect();
        scan(&mut work, self.w, Neighbors::Eight, 170, |p, runs| {
            let span = p.width().max(p.height());
            if p.margin(self.w, self.h) <= 3
                || p.width().min(p.height()) < 13
                || span < 31
                || span as f64 > 0.8 * height as f64
                || p.area > 8200
                || !self.selected(p, runs, 0.55)
            {
                return Some(());
            }
            let dark = self.boundary(p, runs, if light { 119 } else { 216 }, None)?;
            if (if light { dark } else { 1. - dark }) >= 0.55 && self.uniform(p.rect(), runs)? {
                sizes.push(span);
            }
            Some(())
        })?;
        Some(sizes)
    }

    fn pale_type(&self, radius: usize, mask: &mut [u8]) -> Option<()> {
        let mut work = plane(self.tone.len())?;
        for y in 4..self.h.saturating_sub(4) {
            for x in 4..self.w.saturating_sub(4) {
                let i = y * self.w + x;
                let v = self.tone[i];
                if !(65..=215).contains(&v) || f64::from(self.distance[i]) > 4.5 * radius as f64 {
                    continue;
                }
                let mut sum = 0u32;
                let start = i - 4 * self.w - 4;
                for dy in (0..=8).step_by(2) {
                    for dx in (0..=8).step_by(2) {
                        sum += u32::from(self.tone[start + dy * self.w + dx]);
                    }
                }
                work[i] = u8::from(sum > 25 * (u32::from(v) + 10));
            }
        }
        scan(&mut work, self.w, Neighbors::Eight, 5, |p, runs| {
            let (w, h) = (p.width(), p.height());
            if p.area <= 950
                && w <= 48
                && (2..=41).contains(&h)
                && w.max(h) >= 4
                && p.area as f64 <= 0.91 * w as f64 * h as f64
                && self.boundary(p, runs, 229, None)? < 0.31
            {
                for run in runs {
                    mask[run.range()].fill(1);
                }
            }
            Some(())
        })
    }
}

fn column_shape(r: Rect, selected: Rect) -> bool {
    r.w >= 14
        && r.h as f64 >= 78f64.max(0.28 * selected.h as f64)
        && r.h as f64 > 1.75 * r.w as f64
        && (r.w as f64) < 0.82 * selected.w as f64
        && r.h < selected.h + 33
}

fn neighboring(a: Rect, b: Rect) -> bool {
    let separation = (2 * a.x + a.w).abs_diff(2 * b.x + b.w) as f64 / 2.;
    let needed = 35f64.max(0.18 * a.h.min(b.h) as f64);
    separation > 0.62 * a.w.min(b.w) as f64
        && a.y.max(b.y) as f64 + needed < (a.y + a.h).min(b.y + b.h) as f64
}

fn request(w: usize, gray: &[u8], owned: &[u8], args: &[u32], out: &[u8]) -> Option<Rect> {
    let (_, selected) = frames(w, gray.len(), args)?;
    (gray.len() <= 2_000_000 && gray.len() == owned.len() && out.len() == owned.len())
        .then_some(selected)
}

pub fn columns(w: usize, gray: &[u8], owned: &[u8], args: &[u32], out: &mut [u8]) -> Option<usize> {
    let selected = request(w, gray, owned, args, out)?;
    let field = Field::new(gray, owned, w)?;
    let mut complete = owned.to_vec();
    if !field.columns(selected, &mut complete)? {
        return Some(0);
    }
    if !dilate_disk(&complete, w, 3, out) {
        return None;
    }
    drop(complete);
    field.terminals(out)?;
    field.bright_rims(out)?;
    Some(1)
}

pub fn layered(w: usize, gray: &[u8], owned: &[u8], args: &[u32], out: &mut [u8]) -> Option<usize> {
    let selected = request(w, gray, owned, args, out)?;
    let h = owned.len() / w;
    let Some(original) = mask_bounds(owned, w, Rect { x: 0, y: 0, w, h })? else {
        return Some(0);
    };
    let field = Field::new(gray, owned, w)?;
    let mut sizes = field.glyphs(selected.h, false)?;
    if sizes.len() < 3 {
        return Some(0);
    }
    let paper = field.glyphs(selected.h, true)?;
    if paper.len() < 2 {
        return Some(0);
    }
    sizes.extend(paper);
    sizes.sort_unstable();
    let radius = (sizes[sizes.len() / 2] as f64 * 0.27)
        .round()
        .clamp(8., 22.) as usize;
    out.copy_from_slice(owned);
    field.pale_type(radius, out)?;
    drop(field);
    let d = distances(out, w)?;
    for (i, v) in out.iter_mut().enumerate() {
        *v = u8::from(d[i] <= radius as f32 && original.contains(i % w, i / w, radius));
    }
    Some(1)
}
