//! Image-level calibration for generated pages. Repeating two-colour print
//! is inferred solely from unmasked pixels. An inconsistent match falls
//! through to screen recovery without allocating another full prediction.
use crate::{
    pattern::rounded_luma,
    rgba::{Image, Pixel, quantile, spread},
    white_halo::range,
};

struct Page<'a> {
    src: Image<'a>,
    mask: &'a [u8],
}
impl<'a> Page<'a> {
    fn new(w: usize, src: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        let src = Image::new(w, src)?;
        (src.pixels.len() == mask.len()).then_some(Self { src, mask })
    }
    fn isolated(&self, i: usize) -> bool {
        let w = self.src.width;
        let x = i % w;
        if x < 3 || x + 3 >= w || i < 3 * w || i + 3 * w >= self.mask.len() {
            return false;
        }
        [i, i - 3, i + 3, i - 3 * w, i + 3 * w]
            .into_iter()
            .all(|j| self.mask[j] != 0)
    }
    fn solid(&self) -> bool {
        let base = self.src.pixels[0];
        let (lo, hi) = range(&base);
        let inverse = hi <= 90;
        if self.mask[0] != 0 || (!inverse && lo < 196) {
            return false;
        }
        let (mut active, mut ink, mut strong) = (0., 0., 0.);
        for (i, &p) in self.src.pixels.iter().enumerate() {
            if p[3] != 255 {
                return false;
            }
            active += f64::from(self.mask[i] != 0);
            if p == base {
                continue;
            }
            if !self.isolated(i) {
                return false;
            }
            let (lo, hi) = range(&p);
            if hi - lo > 28
                || (0..3).any(|c| {
                    if inverse {
                        p[c] < base[c]
                    } else {
                        p[c] > base[c]
                    }
                })
            {
                return false;
            }
            strong += f64::from(if inverse { lo > 172 } else { hi < 84 });
            ink += 1.;
        }
        active >= 65536.
            && active <= 0.86 * self.mask.len() as f64
            && ink >= active * 0.025
            && ink <= active * 0.45
            && strong >= 0.66 * ink
    }
    fn palette(&self) -> Option<Palette> {
        let mut colors = [[0; 4]; 2];
        let mut counts = [0.; 2];
        let mut visible = 0.;
        let mut n = 0;
        for (&p, &m) in self.src.pixels.iter().zip(self.mask) {
            if p[3] != 255 {
                return None;
            }
            if m != 0 {
                continue;
            }
            visible += 1.;
            let j = if let Some(i) = colors[..n].iter().position(|&q| q == p) {
                i
            } else {
                if n == 2 {
                    return None;
                }
                colors[n] = p;
                n += 1;
                n - 1
            };
            counts[j] += 1.;
        }
        if visible < (0.15 * self.mask.len() as f64).max(4096.)
            || counts[..n].iter().any(|&count| count < visible * 0.012)
        {
            return None;
        }
        let shift = if n == 2 { Some(self.infer()?) } else { None };
        Some(Palette { colors, shift })
    }
    fn cost(&self, shift: Shift, stride: usize) -> Option<f64> {
        let w = self.src.width;
        let skip = shift.offset(w);
        let mut total = 0.;
        let mut bad = 0.;
        for i in (skip..self.mask.len()).step_by(stride) {
            if (!shift.vertical && i % w < shift.step)
                || self.mask[i] != 0
                || self.mask[i - skip] != 0
            {
                continue;
            }
            total += 1.;
            if self.src.pixels[i] != self.src.pixels[i - skip] {
                bad += 1.;
            }
            if bad > 36. && bad > 0.04 * total {
                return None;
            }
        }
        (total >= (0.06 * w as f64 * self.src.height as f64 / stride as f64).max(128.))
            .then_some(bad / total)
    }
    fn infer(&self) -> Option<Shift> {
        let mut best = f64::INFINITY;
        let mut picked = None;
        for vertical in [true, false] {
            let span = if vertical {
                self.src.height
            } else {
                self.src.width
            };
            for step in 2..=128.min(span / 4) {
                let penalty = 0.00004 * step as f64;
                if penalty >= best {
                    break;
                }
                let shift = Shift { vertical, step };
                if self.cost(shift, 17).is_none_or(|cost| cost > 0.009) {
                    continue;
                }
                if let Some(bad) = self.cost(shift, 1)
                    && bad < 0.004
                    && bad + penalty < best
                {
                    best = bad + penalty;
                    picked = Some(shift);
                }
            }
        }
        picked
    }
}

#[derive(Copy, Clone)]
struct Shift {
    vertical: bool,
    step: usize,
}
impl Shift {
    fn offset(self, w: usize) -> usize {
        if self.vertical {
            self.step * w
        } else {
            self.step
        }
    }
    fn donor(self, page: &Page<'_>, i: usize, forward: bool) -> Option<Pixel> {
        let w = page.src.width;
        let (index, span) = if self.vertical {
            (i / w, page.src.height)
        } else {
            (i % w, w)
        };
        let distance = if forward { span - 1 - index } else { index };
        let offset = self.offset(w);
        for j in 1..=distance / self.step {
            let k = if forward {
                i + j * offset
            } else {
                i - j * offset
            };
            if page.mask[k] == 0 {
                return Some(page.src.pixels[k]);
            }
        }
        None
    }
}

struct Palette {
    colors: [Pixel; 2],
    shift: Option<Shift>,
}
fn gap(p: &Pixel, [a, b, c, _]: Pixel) -> u8 {
    spread(p, [a, b, c])
}
impl Palette {
    fn sample(&self, page: &Page<'_>, i: usize, decoded: &Pixel) -> Option<Pixel> {
        let Some(shift) = self.shift else {
            return Some(self.colors[0]);
        };
        let src = page.src.pixels[i];
        if self.colors.contains(&src) {
            return Some(src);
        }
        let lo = shift.donor(page, i, false);
        let hi = shift.donor(page, i, true);
        if lo == hi {
            return lo;
        }
        if lo.is_some() && hi.is_some() {
            return None;
        }
        lo.or(hi).filter(|&p| gap(decoded, p) < 52)
    }
}

pub fn solid(w: usize, src: &[u8], mask: &[u8]) -> Option<usize> {
    Some(usize::from(Page::new(w, src, mask)?.solid()))
}

struct Correction {
    offsets: [i32; 3],
    grey: bool,
    check_screen: bool,
    coloured: bool,
}
impl Correction {
    fn estimate(page: &Page<'_>, decoded: &[Pixel]) -> Self {
        let mut tables = [[0u32; 65]; 3];
        let (mut visible, mut valid, mut grey) = (0u32, 0u32, true);
        let (mut marked, mut colour, mut light) = (0u32, 0u32, 0u32);
        for ((&a, &b), &mask) in page.src.pixels.iter().zip(decoded).zip(page.mask) {
            if mask != 0 {
                let (lo, hi) = range(&a);
                marked += 1;
                colour += u32::from(hi - lo > 50);
                light += u32::from(lo > 200);
                continue;
            }
            if a[3] != 255 {
                continue;
            }
            grey &= a[0] == a[1] && a[0] == a[2];
            visible += 1;
            // A negative delta wraps beyond the histogram just like one above +32.
            let [x, y, z] =
                std::array::from_fn(|c| (usize::from(a[c]) + 32).wrapping_sub(usize::from(b[c])));
            if x.max(y).max(z) > 64 {
                continue;
            }
            valid += 1;
            tables[0][x] += 1;
            tables[1][y] += 1;
            tables[2][z] += 1;
        }
        let (valid, visible, marked) = (f64::from(valid), f64::from(visible), f64::from(marked));
        let offsets = tables.map(|hist| {
            if valid < (0.6_f64 * visible).max(128.) {
                return 0;
            }
            let center = quantile(&hist, 0.5);
            if center.abs_diff(32) > 24 {
                return 0;
            }
            let stable: u32 = hist[center - 6..=center + 6].iter().sum();
            if f64::from(stable) >= 0.65 * valid {
                center as i32 - 32
            } else {
                0
            }
        });
        Self {
            offsets,
            grey,
            check_screen: grey && visible > 4000.,
            coloured: f64::from(colour) > 0.16 * marked && f64::from(light) > 0.08 * marked,
        }
    }
    fn paint(&self, p: &Pixel) -> Pixel {
        let mut dst = [255; 4];
        for c in 0..3 {
            dst[c] = (i32::from(p[c]) + self.offsets[c]).clamp(0, 255) as u8;
        }
        if self.grey {
            let v = rounded_luma(&dst);
            dst[..3].fill(v);
        }
        dst
    }
    fn restore(&self, page: &Page<'_>, decoded: &[Pixel], out: &mut [Pixel]) -> bool {
        let Some(palette) = page.palette() else {
            return false;
        };
        let (mut selected, mut predicted, mut residual, mut miss) = (0., 0., 0., 0.);
        for (i, (dest, p)) in out.iter_mut().zip(decoded).enumerate() {
            if page.mask[i] == 0 {
                continue;
            }
            selected += 1.;
            let Some(color) = palette.sample(page, i, p) else {
                *dest = self.paint(p);
                continue;
            };
            let diff = gap(p, color);
            miss += f64::from(diff >= 56);
            predicted += 1.;
            residual += f64::from(diff);
            *dest = color;
        }
        if selected > 0.
            && predicted >= selected * 0.93
            && residual <= 14. * predicted
            && miss <= 0.025 * predicted
        {
            return true;
        }
        out.copy_from_slice(page.src.pixels);
        false
    }
}

pub fn calibrate(
    w: usize,
    src: &[u8],
    mask: &[u8],
    decoded: &[u8],
    stats: &mut [i32],
    pixels: &mut [u8],
) -> Option<usize> {
    let page = Page::new(w, src, mask)?;
    if decoded.len() != src.len() || pixels.len() != src.len() || stats.len() != 7 {
        return None;
    }
    let data = decoded.as_chunks::<4>().0;
    let info = Correction::estimate(&page, data);

    let repeat = info.restore(&page, data, pixels.as_chunks_mut::<4>().0);
    stats[..3].copy_from_slice(&info.offsets);
    stats[3..]
        .copy_from_slice(&[info.grey, info.check_screen, info.coloured, repeat].map(i32::from));
    Some(1)
}

pub fn paint(
    w: usize,
    mask: &[u8],
    decoded: &[u8],
    params: &[i32],
    pixels: &mut [u8],
) -> Option<usize> {
    let image = Image::new(w, decoded)?;
    let &[b, g, r, grey] = params else {
        return None;
    };
    if image.pixels.len() != mask.len()
        || pixels.len() != decoded.len()
        || params.iter().any(|&v| v.unsigned_abs() > 24)
    {
        return None;
    }
    let correction = Correction {
        offsets: [b, g, r],
        grey: grey != 0,
        check_screen: false,
        coloured: false,
    };
    if let Some(bounds) = crate::mask_bounds(mask, w, image.full())? {
        let out = pixels.as_chunks_mut::<4>().0;
        for y in bounds.rows() {
            let r = image.full().row(y, bounds);
            for ((dest, p), &v) in out[r.clone()]
                .iter_mut()
                .zip(&image.pixels[r.clone()])
                .zip(&mask[r])
            {
                if v != 0 {
                    *dest = correction.paint(p);
                }
            }
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn histogram_only_counts_pixels_with_all_three_valid_deltas() {
        let mut src = vec![[128, 129, 130, 255]; 256];
        let mut decoded = vec![[104, 153, 124, 255]; src.len()];
        let mask = vec![0; src.len()];
        for pixel in &mut src[..32] {
            pixel[3] = 127;
        }
        // 134/224 is just below the 60% acceptance boundary.
        for pixel in &mut decoded[166..] {
            pixel[2] = 163;
        }
        let image = Page::new(16, src.as_flattened(), &mask).unwrap();
        assert_eq!(Correction::estimate(&image, &decoded).offsets, [0; 3]);
        decoded[166][2] = 162;
        assert_eq!(Correction::estimate(&image, &decoded).offsets, [24, -24, 6]);
        decoded[166][2] = 97;
        assert_eq!(Correction::estimate(&image, &decoded).offsets, [0; 3]);
        decoded[166][2] = 98;
        assert_eq!(Correction::estimate(&image, &decoded).offsets, [24, -24, 6]);
    }
}
