//! Vertical columns with a continuous white rim and mixed-tone title masks.
use crate::{
    Component, Neighbors, Rect,
    caption::Print,
    components::{Run, plane, scan},
    dialogue::packed::PackedRows,
    dilate_disk,
    masks::{distances, mask_distances},
    stroke::{enclosed, frames, ink_pixels},
    white_paper::Region,
    windows::mask_bounds,
};

#[derive(Default)]
struct ColumnPair {
    anchors: Vec<Rect>,
    found: bool,
}

impl ColumnPair {
    fn add(&mut self, rect: Rect) {
        self.found = self.anchors.iter().any(|&r| neighboring(rect, r));
        self.anchors.push(rect);
    }
}

fn bright(v: u8) -> bool {
    v >= 226
}

/// The detector and print checks can remove anchors but cannot create a
/// pair. Reject impossible geometry before making a luminance image, an
/// aligned stencil and its distance transform.
pub(crate) fn possible(
    page: &Print<'_>,
    width: usize,
    selected: Rect,
    work: &mut [u8],
) -> Option<bool> {
    let mut pair = ColumnPair::default();
    let height = work.len() / width;
    page.seeds(work, bright);
    scan(work, width, Neighbors::Eight, 5, |p, _| {
        if !pair.found && p.margin(width, height) > 3 && column_shape(p.rect(), selected) {
            pair.add(p.rect());
        }
        Some(())
    })?;
    Some(pair.found)
}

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

    fn boundary(&self, p: Component, runs: &[Run], level: u8, covered: Option<&[u8]>) -> f64 {
        // A diagonal costs sqrt(2). At 2.85 the square corners (2,2)
        // belong to the band. At 3.1 add the four axial tips, not (3,1).
        let rect = p.padded(self.w, self.h, 3);
        let mut stroke = PackedRows::<3>::new(rect.w, rect.h);
        stroke.add_runs(runs, self.w, rect.x, rect.y);
        let (mut total, mut dark) = (0, 0);
        stroke.visit(
            rect,
            |y, col| {
                let outer = if covered.is_some() {
                    stroke.grown(y, col, [3, 2, 2, 0])
                } else {
                    stroke.grown(y, col, [2, 2, 2])
                };
                outer & !(stroke.line(y)[col] >> 3)
            },
            |x, y| {
                let pos = y * self.w + x;
                if covered.is_some_and(|core| core[pos] != 0) {
                    return;
                }
                total += 1;
                dark += i32::from(self.tone[pos] < level);
            },
        );
        if total < 12 {
            0.
        } else {
            f64::from(dark) / f64::from(total)
        }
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
        let mut pair = ColumnPair::default();
        let mut work: Vec<_> = self.tone.iter().map(|&v| u8::from(bright(v))).collect();
        scan(&mut work, self.w, Neighbors::Eight, 5, |p, runs| {
            if p.margin(self.w, self.h) <= 3 || !self.selected(p, runs, 0.26) {
                return Some(());
            }
            let edge = self.boundary(p, runs, 190, None);
            if edge < 0.47 {
                return Some(());
            }
            let rect = p.rect();
            let data = rect.raster(runs, self.w)?;
            let fill = enclosed(&data, rect.w)?;
            if !pair.found
                && column_shape(rect, selected)
                && edge >= 0.73
                && self.selected(p, runs, 0.43)
                && self.printed(rect, &data, &fill)?
            {
                pair.add(rect);
            }
            rect.merge(&fill, complete, self.w);
            Some(())
        })?;
        Some(pair.found)
    }

    fn terminals(&self, core: &mut [u8], work: &mut [u8]) -> Option<bool> {
        let distance = &self.distance;
        for ((dst, &v), &bit) in work.iter_mut().zip(self.tone).zip(core.iter()) {
            *dst = u8::from(v > 22 && bit == 0);
        }
        let mut candidates = Vec::new();
        scan(work, self.w, Neighbors::Eight, 240, |p, runs| {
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
        let mut changed = false;
        for (p, runs) in candidates {
            if self.boundary(p, &runs, 16, Some(core)) < 0.72 {
                continue;
            }
            let rect = p.rect();
            let fill = enclosed(&rect.raster(&runs, self.w)?, rect.w)?;
            rect.merge(&fill, core, self.w);
            changed = true;
        }
        Some(changed)
    }

    fn attached(&self, p: Component, runs: &[Run]) -> Option<Option<Vec<u8>>> {
        let d = &self.distance;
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

    fn bright_rims(&self, core: &mut [u8], work: &mut [u8]) -> Option<()> {
        let window = Rect {
            x: 0,
            y: 0,
            w: self.w,
            h: self.h,
        };
        let mut extras = None;
        for level in [242, 250] {
            for (dst, &v) in work.iter_mut().zip(self.tone) {
                *dst = u8::from(v >= level);
            }
            scan(work, self.w, Neighbors::Eight, 12, |p, runs| {
                if p.width() > 118 || p.height() > 420 || p.width().min(p.height()) < 3 {
                    return Some(());
                }
                if let Some(fill) = self.attached(p, runs)? {
                    extras
                        .get_or_insert_with(|| PackedRows::<2>::new(self.w, self.h))
                        .include(
                            Region {
                                bounds: p.rect(),
                                data: &fill,
                            },
                            window,
                        );
                }
                Some(())
            })?;
        }
        if let Some(extra) = extras {
            // Only the integer offsets (2,2) and beyond miss the 2.6 fringe.
            extra.visit(
                window,
                |y, c| extra.grown(y, c, [2, 2, 1]),
                |x, y| core[y * self.w + x] = 1,
            );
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
            let dark = self.boundary(p, runs, if light { 119 } else { 216 }, None);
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
                && self.boundary(p, runs, 229, None) < 0.31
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
    complete_columns(w, gray, owned.to_vec(), selected, out)
}

pub(crate) fn complete_columns(
    w: usize,
    gray: &[u8],
    mut complete: Vec<u8>,
    selected: Rect,
    out: &mut [u8],
) -> Option<usize> {
    let mut field = Field::new(gray, &complete, w)?;
    if !field.columns(selected, &mut complete)? {
        return Some(0);
    }
    if !dilate_disk(&complete, w, 3, out) {
        return None;
    }
    // The completed stencil can serve as scratch from here on. Refresh
    // distances only after a change to the core, in the existing buffer.
    mask_distances(out, w, &mut field.distance).then_some(())?;
    if field.terminals(out, &mut complete)? {
        mask_distances(out, w, &mut field.distance).then_some(())?;
    }
    field.bright_rims(out, &mut complete)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipped_title_bands_match_chamfer_across_words() {
        for w in [1, 2, 23, 57, 58, 59, 60, 61, 188] {
            let h = 37;
            let bounds = Rect { x: 7, y: 13, w, h };
            let mut data = vec![0; w * h];
            for i in (0..data.len()).step_by(97) {
                let len = (w - i % w).min(1 + i % 5);
                data[i..i + len].fill(255);
            }
            let d = distances(&data, w).unwrap();
            let mask = Region {
                bounds,
                data: &data,
            };
            let stroke = PackedRows::<3>::from_region(mask, bounds);
            let extra = PackedRows::<2>::from_region(mask, bounds);
            let mut fringe = vec![false; data.len()];
            extra.visit(
                bounds,
                |y, c| extra.grown(y, c, [2, 2, 1]),
                |x, y| fringe[(y - bounds.y) * w + x - bounds.x] = true,
            );
            for (i, &v) in d.iter().enumerate() {
                let y = i / w;
                let col = i % w / PackedRows::<3>::SPAN;
                let bit = 1 << (i % w % PackedRows::<3>::SPAN);
                assert_eq!(fringe[i], f64::from(v) < 2.6);
                assert_eq!(
                    stroke.grown(y, col, [2, 2, 2]) & bit != 0,
                    f64::from(v) <= 2.85
                );
                assert_eq!(
                    stroke.grown(y, col, [3, 2, 2, 0]) & bit != 0,
                    f64::from(v) <= 3.1
                );
            }
        }
    }
}
