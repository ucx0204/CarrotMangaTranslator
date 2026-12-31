//! Measure a title's selected ink without building another pixel plane.
//! The glow check and the caption palette usually select small, separate
//! runs of the source. Both count each marked pixel exactly once.
use super::palette_index;
use crate::{
    model_frame::opaque,
    rgba::{Image, Pixel},
    white_halo::range,
};

struct Selection<'a> {
    pixels: &'a [Pixel],
    mask: &'a [u8],
}

impl<'a> Selection<'a> {
    fn new(width: usize, src: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        let pixels = Image::new(width, src)?.pixels;
        (pixels.len() == mask.len()).then_some(Self { pixels, mask })
    }

    fn visit(&self, mut sample: impl FnMut(&Pixel)) {
        let (blocks, tail) = self.pixels.as_chunks::<32>();
        let (masks, last) = self.mask.as_chunks::<32>();
        let mut count = |pixels: &[Pixel], mask: &[u8]| {
            for (p, &on) in pixels.iter().zip(mask) {
                if on != 0 {
                    sample(p);
                }
            }
        };
        // A blank block is common between letters. Skip its BGRA data entirely.
        for (pixels, mask) in blocks.iter().zip(masks) {
            if *mask != [0; 32] {
                count(pixels, mask);
            }
        }
        count(tail, last);
    }
}

/// Match the masked glow eligibility thresholds before inspecting alpha
/// across the entire crop, including pixels outside the stencil.
pub fn dark_stock(width: usize, src: &[u8], mask: &[u8]) -> Option<usize> {
    let crop = Selection::new(width, src, mask)?;
    let (mut marked, mut light, mut colour, mut dark) = (0u32, 0u32, 0u32, 0u32);
    crop.visit(|pixel| {
        let (lo, hi) = range(pixel);
        marked += 1;
        light += u32::from(lo >= 160);
        colour += u32::from(lo <= 64 && hi - lo > 64 && hi <= 205);
        dark += u32::from(hi < 85);
    });
    let n = f64::from(marked);
    if marked > 0
        && f64::from(light) >= 0.018 * n
        && f64::from(light) <= 0.38 * n
        && f64::from(colour) >= 0.023 * n
        && f64::from(dark) >= 0.14 * n
    {
        return opaque(mask.len(), src);
    }
    Some(0)
}

/// Caption tints use three bits per BGRA colour channel. This measurement
/// is independent of alpha, including on partially transparent selections.
pub fn display_bins(width: usize, src: &[u8], mask: &[u8], bins: &mut [u32]) -> Option<usize> {
    let crop = Selection::new(width, src, mask)?;
    let bins: &mut [u32; 512] = bins.try_into().ok()?;
    bins.fill(0);
    crop.visit(|pixel| bins[palette_index(pixel)] += 1);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glow_requires_all_three_lower_limits_and_an_opaque_crop() {
        let mut pixels = [[110, 110, 110, 255]; 1001];
        let mut mask = [255; 1001];
        mask[1000] = 0;
        pixels[..18].fill([160, 160, 160, 255]);
        pixels[18..41].fill([64, 64, 129, 255]);
        pixels[41..181].fill([84, 84, 84, 255]);
        assert_eq!(dark_stock(13, pixels.as_flattened(), &mask), Some(1));
        for (i, replacement) in [
            (17, [159, 159, 159, 255]),
            (18, [64, 64, 128, 255]),
            (42, [85, 85, 85, 255]),
            (1000, [110, 110, 110, 254]),
        ] {
            let saved = pixels[i];
            pixels[i] = replacement;
            assert_eq!(dark_stock(13, pixels.as_flattened(), &mask), Some(0));
            pixels[i] = saved;
        }
        assert_eq!(dark_stock(13, pixels.as_flattened(), &mask[1..]), None);
    }

    #[test]
    fn palette_counts_nonzero_marks_once_including_the_partial_group() {
        let mut pixels = [[0u8; 4]; 514];
        let mut mask = [1; 514];
        for (i, p) in pixels[..512].iter_mut().enumerate() {
            *p = [
                (i >> 6) as u8 * 32,
                ((i >> 3) & 7) as u8 * 32,
                (i & 7) as u8 * 32,
                0,
            ];
            mask[i] = [1, 128, 255][i % 3];
        }
        pixels[512] = [255; 4];
        mask[513] = 0;
        let mut bins = [5; 512];
        assert_eq!(
            display_bins(257, pixels.as_flattened(), &mask, &mut bins),
            Some(1)
        );
        assert_eq!(bins[..511], [1; 511]);
        assert_eq!(bins[511], 2);
        assert_eq!(
            display_bins(257, pixels.as_flattened(), &mask, &mut bins[1..]),
            None
        );
    }
}
