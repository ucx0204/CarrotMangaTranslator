//! Measure agreement on unblurred context after fitting a smoothed pair.
//! Thresholds, protection policy and diagnostics remain with the host.
use super::{Gray, Sample, Samples, Size, Warp, fit_pair};
use crate::{
    Rect,
    model_frame::opaque_pixels,
    rgba::{Image, Pixel},
};

#[inline]
fn luminance([r, g, b, _]: Pixel) -> f32 {
    ((f64::from(r) * 0.2126 + f64::from(g) * 0.7152 + f64::from(b) * 0.0722) / 255.) as f32
}

impl Samples for Image<'_> {
    fn size(&self) -> Size {
        Size {
            w: self.width,
            h: self.height,
        }
    }
    fn at(&self, index: usize) -> f64 {
        f64::from(luminance(self.pixels[index]))
    }
}

#[inline(always)]
fn tone_row(src: &[Pixel], dst: &mut [f32]) {
    // Ignore alpha exactly as the original RGB calculation does.
    if crate::rgba::gray_block(src) {
        for (pixel, v) in src.iter().zip(dst) {
            *v = f32::from(pixel[0]) / 255.;
        }
    } else {
        for (&pixel, v) in src.iter().zip(dst) {
            *v = luminance(pixel);
        }
    }
}

// Nonzero luminance is at least 0.0722 / 255 (the blue channel). In this
// range all nine weighted f32 samples fit exactly in a double sum. Keep
// three horizontal sums and overwrite each previous row only after it
// has been consumed. This factorization is only valid for the
// RGBA input path, not the unrestricted floating-point registration API.
fn smooth_pixels(image: Image<'_>, buffer: &mut [f64]) -> Gray {
    let size = image.size();
    let w = size.w;
    let mut data = vec![0f32; image.pixels.len()];
    #[inline(always)]
    fn fill(image: Image<'_>, buffer: &mut [f64], data: &mut [f32], w: usize) {
        let mut rows = buffer.chunks_exact_mut(w);
        let [mut a, mut b, mut c] = std::array::from_fn(|_| rows.next().unwrap());
        for (y, src) in image.pixels.chunks_exact(w).enumerate() {
            let row = &mut data[y * w..(y + 1) * w];
            tone_row(src, row);
            for x in 1..w - 1 {
                c[x] = f64::from(row[x - 1]) + 2. * f64::from(row[x]) + f64::from(row[x + 1]);
            }
            if y >= 2 {
                let dst = &mut data[(y - 1) * w..y * w];
                for x in 1..w - 1 {
                    dst[x] = ((a[x] + 2. * b[x] + c[x]) / 16.) as f32;
                }
            }
            (a, b, c) = (b, c, a);
        }
    }
    crate::pattern::raster_rows(|| fill(image, buffer, &mut data, w));
    Gray { data, size }
}

// For a complete span of 32 interior pixels, the horizontal neighbours
// overlap the span except for two bytes. Every vertical neighbour lies in
// the same span one row above or below. All other positions are irrelevant.
#[inline]
fn empty_neighbours(mask: &[u8], w: usize, start: usize) -> bool {
    let clear = |i: usize| mask[i..].first_chunk::<32>() == Some(&[0; 32]);
    mask[start - 1] | mask[start + 32] == 0 && clear(start) && clear(start - w) && clear(start + w)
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
    source: Image<'a>,
    candidate: Image<'a>,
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
        let Size { w, h } = self.source.size();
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
        let Size { w, h } = self.source.size();
        let mut total = Errors::default();
        let mut worst = 0f64;
        // The host groups the boundary into 16x16 cells in first-seen
        // order, then flattens each group before summing. A single band
        // preserves that order without keeping a page-sized sample list.
        let mut groups = vec![Vec::new(); w.div_ceil(16)];
        let mut active = Vec::with_capacity(groups.len());
        for top in (0..h - 1).step_by(16) {
            for y in top.max(1)..(top + 16).min(h - 1) {
                // A boundary must touch an enabled sample in one of three rows.
                for left in (1..w - 1).step_by(32) {
                    let right = (left + 32).min(w - 1);
                    let i = y * w + left;
                    if right - left == 32 && empty_neighbours(mask, w, i) {
                        continue;
                    }
                    for x in left..right {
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
    if !fit_pair(size, erase, permission, transform, || {
        let mut buffer = vec![0.; width * 3];
        (
            smooth_pixels(original, &mut buffer),
            smooth_pixels(other, &mut buffer),
        )
    }) {
        return None;
    }
    let plan = if transform[3] == 0. {
        &transform[..6]
    } else {
        &*transform
    };
    let warp = Warp::read(size, plan)?;
    let survey = Survey {
        source: original,
        candidate: other,
        warp,
    };
    report[..3].copy_from_slice(&survey.context(erase, permission));
    report[3..7].copy_from_slice(&survey.sides(erase));
    report[7..10].copy_from_slice(&permission.map_or([0.; 3], |m| survey.contour(m)));
    report[10] = f64::from(opaque_pixels(other.pixels));
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streamed_rows_match_full_luminance_and_nine_tap_blur() {
        for w in [5, 11, 32, 117, 256] {
            let size = Size { w, h: 11 };
            let pixels: Vec<_> = (0..w * size.h)
                .map(|i| {
                    let v = i as u8;
                    match i / w % 4 {
                        0 => [v, v, v, v],
                        1 => [v, v.wrapping_mul(17), !v, 255],
                        2 => [0, 0, (i % 2) as u8, 0],
                        _ => [255, 255, 255, 0],
                    }
                })
                .collect();
            let image = Image {
                pixels: &pixels,
                width: w,
                height: size.h,
            };
            let plain = Gray {
                data: pixels.iter().copied().map(luminance).collect(),
                size,
            };
            let expected = Gray::smooth(&plain.data, size);
            let mut scratch = vec![f64::NAN; w * 3];
            assert_eq!(smooth_pixels(image, &mut scratch).data, expected.data);
            for y in 1..size.h - 1 {
                for x in 1..w - 1 {
                    let (a, b) = (image.point(x, y), plain.point(x, y));
                    assert_eq!((a.value, a.weight), (b.value, b.weight));
                    assert_eq!(
                        image.sample(a.x + 0.25, a.y - 0.375),
                        plain.sample(a.x + 0.25, a.y - 0.375)
                    );
                }
            }
        }
    }

    #[test]
    fn contour_skips_only_spans_away_from_every_visible_neighbour() {
        let w = 36;
        let start = 2 * w + 2;
        let mut mask = vec![0; 5 * w];
        assert!(empty_neighbours(&mask, w, start));
        for i in 0..mask.len() {
            mask[i] = 128;
            let touches = (start..start + 32).any(|p| [p, p - 1, p + 1, p - w, p + w].contains(&i));
            assert_eq!(empty_neighbours(&mask, w, start), !touches);
            mask[i] = 0;
        }
    }

    #[test]
    fn protected_context_keeps_the_original_four_pixel_margin_even_at_the_border() {
        for w in [5, 8, 9, 10, 17, 95] {
            let size = Size { w, h: 17 };
            let rect = Rect {
                x: 0,
                y: 0,
                w: 1,
                h: 1,
            };
            let image = Gray {
                data: vec![0.; w * size.h],
                size,
            };
            for (u, v) in [(0, 0), (2, 2), (w / 2, 8), (w - 1, 0), (w - 1, 16)] {
                let mut mask = vec![0; image.data.len()];
                mask[v * w + u] = 255;
                let mut actual = Vec::new();
                image.visit_context(rect, Some(&mask), |p| {
                    actual.push((p.x as usize, p.y as usize))
                });
                let expected: Vec<_> = (2..size.h - 2)
                    .flat_map(|y| (2..w - 2).map(move |x| (x, y)))
                    .filter(|&(x, y)| x.abs_diff(u) > 4 || y.abs_diff(v) > 4)
                    .collect();
                assert_eq!(actual, expected);
            }
        }
    }
}
