//! Measure agreement on unblurred context after fitting a smoothed pair.
//! Thresholds, protection policy and diagnostics remain with the host.
use super::{Gray, Sample, Size, Warp, fit_finite};
use crate::{Rect, model_frame::opaque_pixels, rgba::Image};

fn luminance(image: Image<'_>, size: Size) -> Gray {
    let data = image
        .pixels
        .iter()
        .map(|&[r, g, b, _]| {
            ((f64::from(r) * 0.2126 + f64::from(g) * 0.7152 + f64::from(b) * 0.0722) / 255.) as f32
        })
        .collect();
    Gray { data, size }
}

#[derive(Default)]
struct Errors {
    sum: f64,
    weight: f64,
    count: usize,
}

impl Errors {
    fn add(&mut self, weight: f64, error: f64) {
        self.sum += error;
        self.weight += weight;
        self.count += 1;
    }
    fn mean(&self, empty: f64) -> f64 {
        if self.count == 0 {
            empty
        } else {
            self.sum / self.weight
        }
    }
}

struct Survey<'a> {
    source: Gray,
    candidate: Gray,
    warp: Warp<'a>,
}

impl Survey<'_> {
    fn error(&self, p: &Sample) -> f64 {
        // A global fit samples neutral gray outside the crop. Only local
        // seam interpolation clamps a verification point to the last pixel.
        let (x, y) = if self.warp.spacing == 0 {
            self.warp.size.map(p.x, p.y, self.warp.global)
        } else {
            self.warp.position(p.x as usize, p.y as usize)
        };
        p.weight * (self.candidate.sample(x, y) - p.value).abs()
    }
    fn context(&self, erase: Rect, permission: Option<&[u8]>) -> [f64; 3] {
        let mut before = Errors::default();
        let mut after = Errors::default();
        self.source.visit_context(erase, permission, |p| {
            let delta = p.weight * (self.candidate.sample(p.x, p.y) - p.value).abs();
            before.add(p.weight, delta);
            after.add(p.weight, self.error(&p));
        });
        [after.count as f64, before.mean(1.), after.mean(1.)]
    }
    fn sides(&self, r: Rect) -> [f64; 4] {
        let Size { w, h } = self.source.size;
        let mut sides: [Errors; 4] = std::array::from_fn(|_| Errors::default());
        for y in r.y.saturating_sub(5).max(2)..(r.y + r.h + 5).min(h - 2) {
            for x in r.x.saturating_sub(5).max(2)..(r.x + r.w + 5).min(w - 2) {
                let side = if x < r.x {
                    0
                } else if x >= r.x + r.w {
                    1
                } else if y < r.y {
                    2
                } else if y >= r.y + r.h {
                    3
                } else {
                    continue;
                };
                let p = self.source.point(x, y);
                sides[side].add(p.weight, self.error(&p));
            }
        }
        sides.map(|v| v.mean(-1.))
    }

    fn contour(&self, mask: &[u8]) -> [f64; 3] {
        let Size { w, h } = self.source.size;
        let mut total = Errors::default();
        let mut worst = 0f64;
        // The host groups the boundary into 16x16 cells in first-seen
        // order, then flattens each group before summing. A single band
        // preserves that order without keeping a page-sized sample list.
        let mut groups = vec![Vec::new(); w.div_ceil(16)];
        let mut active = Vec::with_capacity(groups.len());
        for top in (0..h - 1).step_by(16) {
            for y in top.max(1)..(top + 16).min(h - 1) {
                for x in 1..w - 1 {
                    let at = y * w + x;
                    if mask[at] != 0
                        || mask[at - 1] | mask[at + 1] | mask[at - w] | mask[at + w] == 0
                    {
                        continue;
                    }
                    let group = &mut groups[x / 16];
                    if group.is_empty() {
                        active.push(x / 16);
                    }
                    group.push(at);
                }
            }
            for k in active.drain(..) {
                let mut local = Errors::default();
                for i in groups[k].drain(..) {
                    let p = self.source.point(i % w, i / w);
                    let error = self.error(&p);
                    local.add(p.weight, error);
                    total.add(p.weight, error);
                }
                worst = worst.max(local.mean(0.));
            }
        }
        [total.count as f64, total.mean(1.), worst]
    }
}

pub fn registration_report(
    width: usize,
    source: &[u8],
    generated: &[u8],
    frame: &[u32],
    mask: &[u8],
    transform: &mut [f64],
    report: &mut [f64],
) -> Option<usize> {
    let erase = Rect::read(frame)?;
    let original = Image::new(width, source)?;
    let other = Image::new(width, generated)?;
    let n = original.pixels.len();
    let size = Size::read(n, width, erase)?;
    if frame.len() != 4 || source.len() != generated.len() || report.len() != 11 {
        return None;
    }
    let permission = if mask.len() == n {
        Some(mask)
    } else if mask == [0] && transform.len() == 6 {
        None
    } else {
        return None;
    };
    let a = luminance(original, size);
    let b = luminance(other, size);
    if !fit_finite(&a.data, &b.data, size, erase, permission, transform) {
        return None;
    }
    let plan = if transform[3] == 0. {
        &transform[..6]
    } else {
        &*transform
    };
    let warp = Warp::read(size, plan)?;
    let survey = Survey {
        source: a,
        candidate: b,
        warp,
    };
    report[..3].copy_from_slice(&survey.context(erase, permission));
    report[3..7].copy_from_slice(&survey.sides(erase));
    report[7..10].copy_from_slice(&permission.map_or([0.; 3], |m| survey.contour(m)));
    report[10] = f64::from(opaque_pixels(other.pixels));
    Some(1)
}
