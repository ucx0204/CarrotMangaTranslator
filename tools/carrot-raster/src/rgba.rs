//! Straight RGBA pixels used by the lettering renderer. These are PNG
//! channels, unlike the BGRA page buffers used in the inpainting stages.
use crate::Rect;

pub(crate) type Rgb = [u8; 3];
pub(crate) type Pixel = [u8; 4];
pub(crate) type Histogram = [u32; 256];

/// Compare R with G and G with B together. Ignore the alpha byte.
#[inline]
pub(crate) fn gray_block(block: &[Pixel]) -> bool {
    block.iter().fold(0u32, |v, p| {
        let word = u32::from_le_bytes(*p);
        v | ((word ^ (word >> 8)) & 0xffff)
    }) == 0
}

/// Transparent straight-alpha pixels may still carry an RGB colour.
#[inline]
pub(crate) fn transparent(block: &[Pixel]) -> bool {
    block.iter().fold(0u32, |v, p| v | u32::from_le_bytes(*p)) >> 24 == 0
}

#[derive(Clone, Copy)]
pub(crate) struct Image<'a> {
    pub width: usize,
    pub height: usize,
    pub pixels: &'a [Pixel],
}

impl<'a> Image<'a> {
    pub fn new(width: usize, data: &'a [u8]) -> Option<Self> {
        let (pixels, tail) = data.as_chunks::<4>();
        if width == 0
            || width > 65535
            || pixels.is_empty()
            || !tail.is_empty()
            || !pixels.len().is_multiple_of(width)
            || pixels.len() / width > 65535
            || pixels.len() > 16 << 20
        {
            return None;
        }
        Some(Self {
            width,
            height: pixels.len() / width,
            pixels,
        })
    }

    pub fn full(self) -> Rect {
        Rect {
            x: 0,
            y: 0,
            w: self.width,
            h: self.height,
        }
    }

    pub(crate) fn for_border(self, visit: impl FnMut(&Pixel)) {
        self.for_border_in(self.full(), visit);
    }

    // The inset may lie inside a larger output canvas. Visit it in the
    // same order as a tightly packed crop, counting each corner once.
    pub(crate) fn for_border_in(self, crop: Rect, mut visit: impl FnMut(&Pixel)) {
        debug_assert!(crop.inside(self.width, self.height));
        let (w, h) = (crop.w, crop.h);
        let t = (w.min(h) / 30).max(1);
        let rows = self.pixels.chunks_exact(self.width).skip(crop.y).take(h);
        for (y, line) in rows.enumerate() {
            let row = &line[crop.x..crop.x + w];
            if y < t || y + t >= h || w <= 2 * t {
                row.iter().for_each(&mut visit);
            } else {
                row[..t].iter().for_each(&mut visit);
                row[w - t..].iter().for_each(&mut visit);
            }
        }
    }

    pub fn background(self) -> (Rgb, u8) {
        let mut colors = Channels::default();
        self.for_border(|p| colors.add(p));
        let paper = colors.median();
        let mut delta = [0; 256];
        self.for_border(|p| delta[spread(p, paper) as usize] += 1);
        (paper, percentile(&delta, 0.92))
    }
}

pub(crate) fn percentile(hist: &Histogram, q: f64) -> u8 {
    quantile(hist, q) as u8
}

pub(crate) fn quantile(hist: &[u32], q: f64) -> usize {
    let mut rank = q * f64::from(hist.iter().sum::<u32>());
    for (i, &n) in hist.iter().enumerate() {
        rank -= f64::from(n);
        if rank <= 0. {
            return i;
        }
    }
    hist.len().saturating_sub(1)
}

/// Index into a sorted channel, as used by the paper samplers. At an
/// exact bin boundary this takes the next level, unlike `percentile`.
pub(crate) fn order_index(hist: &Histogram, mut index: usize) -> u8 {
    for (i, &n) in hist.iter().enumerate() {
        if index < n as usize {
            return i as u8;
        }
        index -= n as usize;
    }
    255
}

pub(crate) struct Channels([Histogram; 3]);
impl Default for Channels {
    fn default() -> Self {
        Self([[0; 256]; 3])
    }
}
impl Channels {
    pub fn add(&mut self, p: &Pixel) {
        for (bin, &level) in self.0.iter_mut().zip(p) {
            bin[level as usize] += 1;
        }
    }
    pub fn order(&self, index: usize) -> Rgb {
        std::array::from_fn(|c| order_index(&self.0[c], index))
    }
    pub fn at_fraction(&self, q: f64) -> Rgb {
        std::array::from_fn(|i| percentile(&self.0[i], q))
    }
    pub fn median(&self) -> Rgb {
        self.at_fraction(0.5)
    }
}
#[inline]
pub(crate) fn spread(p: &Pixel, color: Rgb) -> u8 {
    p[0].abs_diff(color[0])
        .max(p[1].abs_diff(color[1]))
        .max(p[2].abs_diff(color[2]))
}
pub(crate) fn bin(p: &Pixel) -> usize {
    (p[0] as usize >> 4) * 256 + (p[1] as usize >> 4) * 16 + (p[2] as usize >> 4)
}
pub(crate) fn tone(code: usize) -> Rgb {
    [code >> 8, (code >> 4) & 15, code & 15].map(|n| (n * 16 + 8) as u8)
}

pub fn border(width: usize, src: &[u8], out: &mut [u8]) -> Option<usize> {
    let (paper, noise) = Image::new(width, src)?.background();
    let [r, g, b] = paper;
    if out.len() != 4 {
        return None;
    }
    out.copy_from_slice(&[r, g, b, noise]);
    Some(1)
}
pub fn set_alpha(w: usize, mask: &[u8], dst: &mut [u8]) -> Option<usize> {
    if Image::new(w, dst)?.pixels.len() != mask.len() {
        return None;
    }
    for (pixel, &alpha) in dst.as_chunks_mut::<4>().0.iter_mut().zip(mask) {
        pixel[3] = alpha;
    }
    Some(1)
}

pub fn alpha(width: usize, src: &[u8], out: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, src)?;
    if out.len() != image.pixels.len() {
        return None;
    }
    for (v, p) in out.iter_mut().zip(image.pixels) {
        *v = p[3];
    }
    Some(1)
}
pub fn bounds(width: usize, mask: &[u8], cutoff: &[f64], out: &mut [u32]) -> Option<usize> {
    let &[t] = cutoff else {
        return None;
    };
    if !t.is_finite()
        || width == 0
        || width > 65535
        || out.len() != 4
        || mask.is_empty()
        || !mask.len().is_multiple_of(width)
        || mask.len() / width > 65535
    {
        return None;
    }
    let crop = Rect {
        x: 0,
        y: 0,
        w: width,
        h: mask.len() / width,
    };
    let Some(r) = crate::windows::selected_bounds(mask, width, crop, |&v| f64::from(v) > t)? else {
        return Some(0);
    };
    out.copy_from_slice(&[r.x as u32, r.y as u32, r.w as u32, r.h as u32]);
    Some(1)
}

pub(crate) struct Pair<'a> {
    pub art: Image<'a>,
    pub paper: &'a [Pixel],
}
impl<'a> Pair<'a> {
    pub fn read(w: usize, src: &'a [u8], clean: &'a [u8]) -> Option<Self> {
        let art = Image::new(w, src)?;
        let ground = Image::new(w, clean)?;
        (art.height == ground.height).then_some(Self {
            art,
            paper: ground.pixels,
        })
    }
    pub fn erased(&self, i: usize) -> bool {
        let ink = self.art.pixels[i][1];
        ink < 120 && self.paper[i][1] > ink + 45
    }
    pub fn chroma(pixel: &Pixel) -> u16 {
        u16::from(pixel[0].abs_diff(pixel[1])) + u16::from(pixel[2].abs_diff(pixel[1]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inset_borders_follow_full_image_order_even_when_sides_overlap() {
        let (width, height) = (87, 93);
        let pixels: Vec<_> = (0..width * height).map(u32::to_le_bytes).collect();
        let image = Image::new(width as usize, pixels.as_flattened()).unwrap();
        for (x, y, w, h) in [
            (0, 0, 87, 93),
            (4, 1, 83, 92),
            (5, 6, 73, 62),
            (86, 1, 1, 8),
            (8, 90, 2, 3),
            (7, 92, 53, 1),
        ] {
            let mut actual = Vec::new();
            let mut expected = Vec::new();
            let crop = Rect { x, y, w, h };
            image.for_border_in(crop, |p| actual.push(*p));
            let thickness = (w.min(h) / 30).max(1);
            for j in 0..h {
                for i in 0..w {
                    if i.min(j).min(w - 1 - i).min(h - 1 - j) < thickness {
                        expected.push(pixels[(j + y) * image.width + i + x]);
                    }
                }
            }
            assert_eq!(actual, expected);
            if crop == image.full() {
                actual.clear();
                image.for_border(|p| actual.push(*p));
                assert_eq!(actual, expected);
            }
        }
    }

    #[test]
    fn narrow_sources_count_the_border_once() {
        let src = [7, 9, 31, 0, 32, 16, 15, 255, 9, 10, 5, 1];
        let mut out = [0; 4];
        assert_eq!(border(1, &src, &mut out), Some(1));
        assert_eq!(out, [9, 10, 15, 23]);
        assert_eq!(border(0, &src, &mut out), None);
        assert_eq!(alpha(1, &src, &mut out), None);
    }
}
