//! Determine the connected paper under OCR prompts. A single byte plane
//! carries the eligibility, visited and final flags. The same queue is
//! reused for enclosed text and for the flood from all visible prompts.
use crate::{Component, Rect};

const DARK: u8 = 0;
const PAPER: u8 = 1;
const SEEN: u8 = 2;
const SELECTED: u8 = 3;

struct Page<'a> {
    pixels: &'a [u8],
    stride: usize,
    crop: Rect,
    prompts: &'a [[f64; 4]],
}

fn light(b: f64, g: f64, r: f64) -> f64 {
    r * 0.2126 + g * 0.7152 + b * 0.0722
}

fn intersection(crop: Rect, [x, y, w, h]: [f64; 4]) -> Option<Rect> {
    let left = crop.x.max(x.floor() as usize);
    let top = crop.y.max(y.floor() as usize);
    let right = (crop.x + crop.w).min((x + w).ceil() as usize);
    let bottom = (crop.y + crop.h).min((y + h).ceil() as usize);
    if right <= left || bottom <= top {
        return None;
    }
    Some(Rect {
        x: left - crop.x,
        y: top - crop.y,
        w: right - left,
        h: bottom - top,
    })
}

fn enqueue(plane: &mut [u8], queue: &mut Vec<u32>, i: usize, from: u8, to: u8) {
    if plane[i] == from {
        plane[i] = to;
        queue.push(i as u32);
    }
}

fn expand(plane: &mut [u8], queue: &mut Vec<u32>, w: usize, i: usize, from: u8, to: u8) {
    let x = i % w;
    if x > 0 {
        enqueue(plane, queue, i - 1, from, to);
    }
    if x + 1 < w {
        enqueue(plane, queue, i + 1, from, to);
    }
    if i >= w {
        enqueue(plane, queue, i - w, from, to);
    }
    if i + w < plane.len() {
        enqueue(plane, queue, i + w, from, to);
    }
}

impl Page<'_> {
    fn classify(&self, reference: [f64; 3], tolerance: f64, mask: &mut [u8]) -> f64 {
        let [b, g, r] = reference;
        let paper = light(b, g, r);
        for (y, row) in mask.chunks_exact_mut(self.crop.w).enumerate() {
            let source = &self.pixels[4 * y * self.stride..];
            for (v, &[blue, green, red, _]) in row.iter_mut().zip(source.as_chunks::<4>().0) {
                let (x, y, z) = (f64::from(blue), f64::from(green), f64::from(red));
                let distance = (((z - r).powi(2) + (y - g).powi(2) + (x - b).powi(2)) / 3.).sqrt();
                *v = u8::from(
                    distance <= tolerance
                        && (paper < 205. || light(x, y, z) >= (paper - 95.).max(110.)),
                );
            }
        }
        paper
    }

    fn fits(&self, c: Component) -> bool {
        let area = self.crop;
        let x = (area.x + c.left) as f64;
        let y = (area.y + c.top) as f64;
        let w = c.width() as f64;
        let h = c.height() as f64;
        self.prompts.iter().any(|&[u, v, a, b]| {
            x >= u - 1.
                && y >= v - 1.
                && x + w <= u + a + 1.
                && y + h <= v + b + 1.
                && (w <= (a * 0.72).max(12.) || h <= (b * 0.72).max(12.))
        })
    }

    fn overlaps(&self, pixels: &[u32]) -> bool {
        let a = self.crop;
        pixels.iter().any(|&v| {
            let x = (a.x + v as usize % a.w) as f64;
            let y = (a.y + v as usize / a.w) as f64;
            self.prompts
                .iter()
                .any(|&[u, v, w, h]| x >= u && y >= v && x < u + w && y < v + h)
        })
    }

    fn repair(&self, mask: &mut [u8], paper: f64, queue: &mut Vec<u32>) -> bool {
        let w = self.crop.w;
        let h = self.crop.h;
        let mut crossed = false;
        for start in 0..mask.len() {
            if mask[start] != DARK {
                continue;
            }
            queue.clear();
            enqueue(mask, queue, start, DARK, SEEN);
            let mut part = Component {
                left: w,
                top: start / w,
                ..Component::default()
            };
            let mut total = 0.;
            // Preserve the accumulation order of the original four-way flood
            // on borderline strokes exactly 36 luma levels below the paper.
            while part.area < queue.len() {
                let i = queue[part.area] as usize;
                let x = i % w;
                let y = i / w;
                let p = 4 * (y * self.stride + x);
                total += light(
                    f64::from(self.pixels[p]),
                    f64::from(self.pixels[p + 1]),
                    f64::from(self.pixels[p + 2]),
                );
                part.left = part.left.min(x);
                part.right = part.right.max(x + 1);
                part.bottom = part.bottom.max(y + 1);
                part.area += 1;
                expand(mask, queue, w, i, DARK, SEEN);
            }
            if part.interior(w, h) {
                if part.area as f64 <= (mask.len() as f64 * 0.12).max(24.)
                    && total / part.area as f64 <= paper - 36.
                    && self.fits(part)
                {
                    for &index in queue.iter() {
                        mask[index as usize] = PAPER;
                    }
                }
            } else if !crossed && self.overlaps(queue) {
                crossed = true;
            }
        }
        crossed
    }

    fn seeded(&self, mask: &mut [u8], queue: &mut Vec<u32>) {
        let crop = self.crop;
        queue.clear();
        for &prompt in self.prompts {
            let Some(area) = intersection(crop, prompt) else {
                continue;
            };
            for row in 1..=5 {
                let y = area.y + area.h * row / 6;
                for col in 1..=5 {
                    let x = area.x + area.w * col / 6;
                    enqueue(mask, queue, y * crop.w + x, PAPER, SELECTED);
                }
            }
        }
        if queue.is_empty() {
            enqueue(
                mask,
                queue,
                (crop.h / 2) * crop.w + crop.w / 2,
                PAPER,
                SELECTED,
            );
        }
        let mut cursor = 0;
        while cursor < queue.len() {
            let i = queue[cursor] as usize;
            expand(mask, queue, crop.w, i, PAPER, SELECTED);
            cursor += 1;
        }
        for p in mask {
            *p = u8::from(*p == SELECTED);
        }
    }

    fn coverage(&self, mask: &[u8]) -> f64 {
        let (mut hits, mut probes) = (0usize, 0usize);
        for &prompt in self.prompts {
            let Some(a) = intersection(self.crop, prompt) else {
                continue;
            };
            for y in a.rows().step_by(2) {
                let start = y * self.crop.w + a.x;
                for &on in mask[start..start + a.w].iter().step_by(2) {
                    probes += 1;
                    hits += on as usize;
                }
            }
        }
        hits as f64 / probes.max(1) as f64
    }
}

fn touch(mask: &[u8], w: usize) -> f64 {
    let mut hit = 0;
    for (i, row) in mask.chunks_exact(w).enumerate() {
        if i == 0 || (i + 1) * w == mask.len() {
            hit += row.iter().map(|&v| v as usize).sum::<usize>();
        } else {
            hit += (row[0] + row[w - 1]) as usize;
        }
    }
    hit as f64 / (2 * (w + mask.len() / w) - 4) as f64
}

#[derive(Debug)]
pub struct Flood {
    pub area: usize,
    pub coverage: f64,
    pub edge: f64,
    pub crossed: bool,
}

/// The crop starts at the first supplied pixel. Keep the crop and the
/// original fractional prompt coordinates in page space for containment.
pub fn balloon_flood(
    pixels: &[u8],
    stride: usize,
    crop: Rect,
    request: &[f64],
    mask: &mut [u8],
) -> Option<Flood> {
    let n = crop.pixels()?;
    let (&[b, g, r, tolerance, repair], prompts) = request.split_at_checked(5)? else {
        return None;
    };
    let (prompts, extra) = prompts.as_chunks::<4>();
    if n != mask.len()
        || n > 4_000_000
        || crop.w.min(crop.h) < 8
        || crop.x + crop.w > stride
        || (crop.h - 1)
            .checked_mul(stride)?
            .checked_add(crop.w)?
            .checked_mul(4)?
            != pixels.len()
        || !extra.is_empty()
        || prompts.len() > 128
        || !request.iter().all(|v| v.is_finite())
        || !matches!(repair, 0.0 | 1.0)
    {
        return None;
    }
    let page = Page {
        pixels,
        stride,
        crop,
        prompts,
    };
    let paper = page.classify([b, g, r], tolerance, mask);
    let mut queue = Vec::new();
    let crossed = repair == 1. && page.repair(mask, paper, &mut queue);
    page.seeded(mask, &mut queue);
    Some(Flood {
        area: queue.len(),
        coverage: page.coverage(mask),
        edge: touch(mask, crop.w),
        crossed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn heals_only_enclosed_strokes_and_preserves_crossing_rule() {
        let area = Rect {
            x: 1,
            y: 3,
            w: 40,
            h: 20,
        };
        let mut bytes = vec![255; 4 * (19 * 48 + 40)];
        for y in 0..20 {
            bytes[4 * (48 * y + 21)..4 * (48 * y + 22)].fill(0);
            if (6..14).contains(&y) {
                bytes[4 * (48 * y + 10)..4 * (48 * y + 12)].fill(0);
            }
        }
        let mut mask = vec![0; 800];
        let mut input = [255., 255., 255., 24., 1., 8.25, 7.5, 14., 13.];
        let f = balloon_flood(&bytes, 48, area, &input, &mut mask).unwrap();
        assert_eq!(f.area, 420);
        assert!(f.crossed);
        assert_eq!(mask[8 * 40 + 10], 1);
        assert_eq!(mask[8 * 40 + 22], 0);
        input[4] = 0.;
        let f = balloon_flood(&bytes, 48, area, &input, &mut mask).unwrap();
        assert_eq!(f.area, 404);
        assert!(!f.crossed);
        assert_eq!(mask[8 * 40 + 10], 0);
        assert!(balloon_flood(&bytes, 48, area, &input[1..], &mut mask).is_none());
    }
    #[test]
    fn missing_prompts_use_center_but_cannot_establish_coverage() {
        let area = Rect {
            x: 0,
            y: 0,
            w: 10,
            h: 10,
        };
        let bytes = [255; 400];
        let mut mask = [0; 100];
        let f = balloon_flood(&bytes, 10, area, &[255., 255., 255., 24., 0.], &mut mask).unwrap();
        assert_eq!((f.area, f.edge, f.coverage), (100, 1., 0.));
    }
}
