//! Compression fringes on white speech paper. Keep every decision in
//! crop space. Even a late component limit leaves the caller's image
//! untouched, so the portable implementation can take over safely.
use crate::{
    Component, Rect,
    components::{Neighbors, Run, plane, scan},
    masks::distances,
    rgba::{Histogram, Pixel, Rgb, order_index},
};

struct Paper {
    levels: Rgb,
    detached: bool,
    local: bool,
}

impl Paper {
    // All three attempts use the same ring and the same medians. Count
    // samples once. Do not round the quantile index to the nearest bin.
    fn read(rect: Rect, stride: usize, image: &[Pixel], distance: &[f32]) -> Option<Self> {
        let mut hist = [[0u32; 256]; 3];
        let mut n = 0usize;
        for (i, &d) in distance.iter().enumerate() {
            if d <= 10. || d >= 18. {
                continue;
            }
            let pixel = image[rect.index(i, stride)];
            if pixel[1] <= 223 {
                continue;
            }
            for (bins, level) in hist.iter_mut().zip(pixel) {
                bins[level as usize] += 1;
            }
            n += 1;
        }
        if n < 32 {
            return None;
        }
        let levels = std::array::from_fn(|c| order_index(&hist[c], n >> 1));
        if levels.iter().any(|&v| v < 249) {
            return None;
        }
        let supported = |q: f64| {
            let pos = (q * n as f64).floor() as usize;
            hist.iter()
                .zip(levels)
                .all(|(bins, v): (&Histogram, _)| order_index(bins, pos) >= v - 3)
        };
        let detached = supported(0.07);
        let local = detached || supported(0.22);
        (local || supported(0.45)).then_some(Self {
            levels,
            detached,
            local,
        })
    }

    fn contrast(&self, p: &Pixel) -> u8 {
        self.levels[0]
            .saturating_sub(p[0])
            .max(self.levels[1].saturating_sub(p[1]))
            .max(self.levels[2].saturating_sub(p[2]))
    }
}

struct Crop<'a> {
    rect: Rect,
    stride: usize,
    source: &'a [Pixel],
    distance: Vec<f32>,
    ink: usize,
}

impl<'a> Crop<'a> {
    fn create(
        rect: Rect,
        stride: usize,
        source: &'a [Pixel],
        image: &[Pixel],
    ) -> Option<Option<Self>> {
        let mut mask = plane(rect.pixels()?)?;
        let mut ink = 0;
        for (row, y) in mask.chunks_exact_mut(rect.w).zip(rect.rows()) {
            let left = y * stride + rect.x;
            for (x, v) in row.iter_mut().enumerate() {
                *v = u8::from(source[left + x][1] < 208 && image[left + x][1] >= 245);
                ink += *v as usize;
            }
        }
        if ink == 0 {
            return Some(None);
        }
        let distance = distances(&mask, rect.w)?;
        Some(Some(Self {
            rect,
            stride,
            source,
            distance,
            ink,
        }))
    }

    fn white_banks(&self, cx: usize, cy: usize) -> bool {
        let mut counts = [0usize; 4];
        let mut light = [0usize; 4];
        let mut white = [0usize; 4];
        let rect = self.rect;
        for y in (cy.saturating_sub(23)..(cy + 24).min(rect.h)).step_by(2) {
            for x in (cx.saturating_sub(23)..(cx + 24).min(rect.w)).step_by(2) {
                let d = self.distance[y * rect.w + x] as f64;
                if !(4.1..=30.).contains(&d) {
                    continue;
                }
                let dx = x.abs_diff(cx);
                let dy = y.abs_diff(cy);
                if !(36..=529).contains(&(dx * dx + dy * dy)) {
                    continue;
                }
                let sector = if dx >= dy {
                    usize::from(x < cx)
                } else {
                    2 + usize::from(y < cy)
                };
                let p = self.source[(rect.y + y) * self.stride + rect.x + x];
                let level = p[0].min(p[1]).min(p[2]);
                counts[sector] += 1;
                light[sector] += usize::from(level >= 249);
                white[sector] += usize::from(level >= 253);
            }
        }
        (0..4)
            .filter(|&i| {
                counts[i] >= 4
                    && light[i] as f64 > 0.78 * counts[i] as f64
                    && white[i] * 2 >= counts[i]
            })
            .count()
            >= 2
    }

    fn allow(&self, i: usize, memo: &mut [u8]) -> bool {
        if memo.is_empty() {
            return true;
        }
        let x = i % self.rect.w / 6;
        let y = i / self.rect.w / 6;
        let stamp = &mut memo[y * self.rect.w.div_ceil(6) + x];
        if *stamp == 0 {
            *stamp = if self.white_banks(x * 6 + 3, y * 6 + 3) {
                1
            } else {
                2
            };
        }
        *stamp == 1
    }

    // Tiny alternating corners can reach a higher contrast than ordinary
    // ringing. A single straight diagonal must never be mistaken for one.
    fn checker(&self, part: Component, runs: &[Run], shade: &[u8]) -> bool {
        if part.width().max(part.height()) > 6 {
            return false;
        }
        let mut count = 0;
        let mut points = [(0i32, 0i32); 7];
        for i in runs.iter().flat_map(|run| run.range()) {
            if shade[i] < 16 {
                continue;
            }
            if count >= points.len() {
                return false;
            }
            let x = (i % self.rect.w) as i32;
            let y = (i / self.rect.w) as i32;
            if count > 0 && (x + y - points[0].0 - points[0].1) & 1 != 0 {
                return false;
            }
            points[count] = (x, y);
            count += 1;
        }
        if count < 3 {
            return false;
        }
        let (x, y) = points[0];
        let dx = points[1].0 - x;
        let dy = points[1].1 - y;
        points[2..count]
            .iter()
            .any(|&(a, b)| (a - x) * dy != (b - y) * dx)
    }

    fn fragments(&self, shade: &[u8], threshold: u8, accepted: &mut [u8]) -> Option<()> {
        let mut marks = plane(shade.len())?;
        for (m, &v) in marks.iter_mut().zip(shade) {
            *m = u8::from(v >= threshold);
        }
        scan(
            &mut marks,
            self.rect.w,
            Neighbors::Eight,
            1,
            |part, runs| {
                let mut near = f64::INFINITY;
                let mut far = 0f64;
                let mut tail = 0usize;
                let mut peak = 0u8;
                for i in runs.iter().flat_map(|run| run.range()) {
                    let d = self.distance[i] as f64;
                    near = near.min(d);
                    far = far.max(d);
                    tail += usize::from(d > 11.4);
                    peak = peak.max(shade[i]);
                    if peak > 42 || far > 16.2 {
                        return Some(());
                    }
                }
                let ok = if threshold == 2 {
                    near <= 8.5 && far <= 11.5 && peak <= 34
                } else {
                    near <= 7.5
                        && tail as f64 <= 0.07 * part.area as f64
                        && (peak <= 32
                            || (near <= 5.3 && far <= 8.7 && self.checker(part, runs, shade)))
                };
                if ok {
                    for run in runs {
                        accepted[run.range()].fill(1);
                    }
                }
                Some(())
            },
        )
    }

    fn extends(&self, i: usize, shade: &[u8]) -> bool {
        let w = self.rect.w;
        let (x, y) = (i % w, i / w);
        for path in rays() {
            let mut count = 0;
            let mut end = i;
            for &(dx, dy) in path {
                let a = x.wrapping_add_signed(dx);
                let b = y.wrapping_add_signed(dy);
                if a >= w || b >= self.rect.h {
                    break;
                }
                end = b * w + a;
                count += usize::from(shade[end] > 0);
            }
            if count >= 12 && self.distance[end] > 12. {
                return true;
            }
        }
        false
    }

    fn clear_faint(&self, shade: &[u8], local: bool, write: &mut [u8]) -> Option<()> {
        if self.ink < 5 {
            return Some(());
        }
        let clean = self
            .distance
            .iter()
            .zip(shade)
            .filter(|&(&d, &v)| d == 0. && v <= 3)
            .count();
        if (clean as f64) < 0.82 * self.ink as f64 {
            return Some(());
        }
        let mut accepted = plane(shade.len())?;
        self.fragments(shade, 5, &mut accepted)?;
        let (w, h) = (self.rect.w, self.rect.h);
        let mut banks = if local {
            Vec::new()
        } else {
            plane(w.div_ceil(6) * h.div_ceil(6))?
        };
        let dark = |i: usize| shade[i] > 32 && accepted[i] == 0;
        for (i, &level) in shade.iter().enumerate() {
            if level == 0 {
                continue;
            }
            let (x, y) = (i % w, i / w);
            if accepted[i] != 0 {
                // Chamfer d <= 1.4 includes a side neighbour, not a diagonal.
                if (x > 0 && dark(i - 1))
                    || (x + 1 < w && dark(i + 1))
                    || (y > 0 && dark(i - w))
                    || (y + 1 < h && dark(i + w))
                {
                    continue;
                }
            } else {
                let d = self.distance[i] as f64;
                if level >= 5 || d > 11.4 {
                    continue;
                }
                // d <= 2.5 covers a 5x5 neighbourhood except the four
                // corners. Two dense distance maps would give the same
                // decisions, including on the clipped edges of the crop.
                let mut close = d < 7.5;
                let mut blocked = false;
                'rows: for b in y.saturating_sub(2)..(y + 3).min(h) {
                    let reach = if y.abs_diff(b) == 2 { 1 } else { 2 };
                    for a in x.saturating_sub(reach)..(x + reach + 1).min(w) {
                        let j = b * w + a;
                        if dark(j) {
                            blocked = true;
                            break 'rows;
                        }
                        close |= accepted[j] != 0;
                    }
                }
                if blocked || !close || self.extends(i, shade) {
                    continue;
                }
            }
            if self.allow(i, &mut banks) {
                write[i] = 1;
            }
        }
        Some(())
    }
}

type Rays = [[(isize, isize); 14]; 16];
fn rays() -> &'static Rays {
    static PATHS: std::sync::OnceLock<Rays> = std::sync::OnceLock::new();
    PATHS.get_or_init(|| {
        std::array::from_fn(|turn| {
            let angle = std::f64::consts::PI * turn as f64 / 8.;
            let (dy, dx) = angle.sin_cos();
            std::array::from_fn(|step| {
                let d = (step + 1) as f64;
                ((d * dx).round() as isize, (d * dy).round() as isize)
            })
        })
    })
}

pub fn clean(stride: usize, source: &[u8], frame: &[u32], image: &mut [u8]) -> Option<usize> {
    let rect = Rect::read(frame)?;
    let n = rect.pixels()?;
    if frame.len() != 4
        || n > 2 * 1024 * 1024
        || source.len() != image.len()
        || !source.len().is_multiple_of(4)
    {
        return None;
    }
    let source = source.as_chunks::<4>().0;
    let image = image.as_chunks_mut::<4>().0;
    let height = crate::ocr::shape(source.len(), stride)?;
    if !rect.inside(stride, height) {
        return None;
    }
    let Some(crop) = Crop::create(rect, stride, source, image)? else {
        return Some(0);
    };
    let Some(paper) = Paper::read(rect, stride, image, &crop.distance) else {
        return Some(0);
    };
    let mut shade = plane(n)?;
    let mut write = plane(n)?;
    for (i, out) in shade.iter_mut().enumerate() {
        *out = paper.contrast(&image[rect.index(i, stride)]);
    }
    if paper.detached {
        crop.fragments(&shade, 2, &mut write)?;
        for (v, &clear) in shade.iter_mut().zip(&write) {
            if clear != 0 {
                *v = 0;
            }
        }
    }
    crop.clear_faint(&shade, paper.local, &mut write)?;
    for (i, &clear) in write.iter().enumerate() {
        if clear != 0 {
            image[rect.index(i, stride)][..3].copy_from_slice(&paper.levels);
        }
    }
    Some(1)
}
