//! RGB24 at the model boundary, with RGBA or BGRA on the page side.
//! Callers validate opacity and geometry before converting the channels.
use crate::rgba::{Pixel, Rgb};

#[cfg(target_arch = "x86_64")]
pub(crate) mod x86;

pub(crate) fn pack<const SWAP: bool>(pixels: &[Pixel], out: &mut [Rgb]) {
    debug_assert_eq!(pixels.len(), out.len());
    #[cfg(not(target_arch = "x86_64"))]
    let start = 0;
    #[cfg(target_arch = "x86_64")]
    let start = if pixels.len() >= 16 && is_x86_feature_detected!("ssse3") {
        // SAFETY: SSSE3 was checked above. Pass only complete 16-pixel blocks.
        let src = pixels.as_chunks::<16>().0;
        let dst = out.as_chunks_mut::<16>().0;
        unsafe { x86::pack::<SWAP>(src, dst) };
        src.len() * 16
    } else {
        0
    };
    for (&[r, g, b, _], dest) in pixels[start..].iter().zip(&mut out[start..]) {
        *dest = if SWAP { [b, g, r] } else { [r, g, b] };
    }
}

pub(crate) fn expand<const SWAP: bool>(pixels: &[Rgb], out: &mut [Pixel]) {
    debug_assert_eq!(pixels.len(), out.len());
    #[cfg(not(target_arch = "x86_64"))]
    let start = 0;
    #[cfg(target_arch = "x86_64")]
    let start = if pixels.len() >= 16 && is_x86_feature_detected!("ssse3") {
        // SAFETY: SSSE3 was checked above. Pass only complete 16-pixel blocks.
        let src = pixels.as_chunks::<16>().0;
        let dst = out.as_chunks_mut::<16>().0;
        unsafe { x86::expand::<SWAP>(src, dst) };
        src.len() * 16
    } else {
        0
    };
    for (&[r, g, b], dest) in pixels[start..].iter().zip(&mut out[start..]) {
        *dest = if SWAP { [b, g, r, 255] } else { [r, g, b, 255] };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_orders_keep_partial_rows_and_unaligned_sentinels() {
        let samples: Vec<_> = (0..131)
            .map(|i| [i as u8, (i * 19) as u8, (i * 67) as u8, 255])
            .collect();
        for n in 0..=129 {
            let values = &samples[1..1 + n];
            let mut small = vec![[23; 3]; n + 2];
            let mut large = vec![[37; 4]; n + 2];
            pack::<true>(values, &mut small[1..=n]);
            expand::<false>(&small[1..=n], &mut large[1..=n]);
            for (i, &[r, g, b, _]) in values.iter().enumerate() {
                assert_eq!(small[i + 1], [b, g, r]);
                assert_eq!(large[i + 1], [b, g, r, 255]);
            }
            pack::<false>(values, &mut small[1..=n]);
            expand::<true>(&small[1..=n], &mut large[1..=n]);
            for (i, &[r, g, b, _]) in values.iter().enumerate() {
                assert_eq!(small[i + 1], [r, g, b]);
                assert_eq!(large[i + 1], [b, g, r, 255]);
            }
            for i in [0, n + 1] {
                assert_eq!(small[i], [23; 3]);
                assert_eq!(large[i], [37; 4]);
            }
        }
    }
}
