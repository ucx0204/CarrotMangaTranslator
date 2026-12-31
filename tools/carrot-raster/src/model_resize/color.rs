//! Four output pixels share a 64-byte source window. A pair of byte
//! permutations gathers taps in BGR order. Keep the multiply, shift and
//! saturation at the same precision as the AVX2 row kernel.
use super::filter::Axis;
use crate::packed_rgb::x86::bytevec;
use std::arch::x86_64::*;

struct Group {
    source: usize,
    indices: [u8; 64],
    taps: [[i16; 8]; 4],
}

pub(super) struct Color<const CHANNELS: usize>(Vec<Group>);

impl<const CHANNELS: usize> Color<CHANNELS> {
    pub(super) fn new(axis: &Axis, w: usize) -> Option<Self> {
        let bytes = w * CHANNELS;
        let n = axis.entries.len();
        if bytes < 64
            || n < 4
            || axis.longest > 8
            || !is_x86_feature_detected!("avx512f")
            || !is_x86_feature_detected!("avx512bw")
            || !is_x86_feature_detected!("avx512vbmi")
        {
            return None;
        }
        let mut groups = Vec::with_capacity(n.div_ceil(4));
        for column in (0..n).step_by(4) {
            let output = column.min(n - 4);
            let entries = &axis.entries[output..output + 4];
            // A filter at an integer centre may be a single tap. The
            // following filter can then start farther left than the first.
            let source = entries
                .iter()
                .fold(bytes - 64, |a, e| a.min(e.start * CHANNELS));
            let mut group = Group {
                source,
                indices: [0; 64],
                taps: [[0; 8]; 4],
            };
            for (i, k) in entries.iter().enumerate() {
                let start = k.start * CHANNELS - source;
                if start + k.n * CHANNELS > 64 {
                    return None;
                }
                // The high two pairs use the same locations four pixels
                // farther along. Out-of-window indices carry zero weight.
                for j in 0..2 {
                    for c in 0..3 {
                        let place = 32 * j + 8 * i + 2 * c;
                        let at = start + 2 * j * CHANNELS + 2 - c;
                        group.indices[place] = at as u8;
                        group.indices[place + 1] = (at + CHANNELS) as u8;
                    }
                }
                group.taps[i][..k.n].copy_from_slice(axis.taps(k));
            }
            groups.push(group);
        }
        Some(Self(groups))
    }

    #[target_feature(enable = "avx512f,avx512bw,avx512vbmi")]
    pub(super) fn across(&self, row: &[u8], out: &mut [u8]) {
        let delta = _mm512_set1_epi8(4 * CHANNELS as i8);
        for (i, p) in self.0.iter().enumerate() {
            let v: [u8; 64] = row[p.source..p.source + 64].try_into().unwrap();
            // SAFETY: the three arrays are initialized 64-byte values and
            // all bit patterns are valid in an integer vector.
            let (pixels, weights, indices) = unsafe {
                (
                    std::mem::transmute::<[u8; 64], __m512i>(v),
                    std::mem::transmute::<[[i16; 8]; 4], __m512i>(p.taps),
                    std::mem::transmute::<[u8; 64], __m512i>(p.indices),
                )
            };
            let first = _mm512_permutexvar_epi8(indices, pixels);
            let last = _mm512_permutexvar_epi8(_mm512_add_epi8(indices, delta), pixels);
            let pair0 = _mm512_cvtepu8_epi16(_mm512_castsi512_si256(first));
            let pair1 = _mm512_cvtepu8_epi16(_mm512_extracti64x4_epi64::<1>(first));
            let pair2 = _mm512_cvtepu8_epi16(_mm512_castsi512_si256(last));
            let pair3 = _mm512_cvtepu8_epi16(_mm512_extracti64x4_epi64::<1>(last));
            let a = _mm512_madd_epi16(_mm512_shuffle_epi32::<0>(weights), pair0);
            let b = _mm512_madd_epi16(_mm512_shuffle_epi32::<85>(weights), pair1);
            let c = _mm512_madd_epi16(_mm512_shuffle_epi32::<170>(weights), pair2);
            let d = _mm512_madd_epi16(_mm512_shuffle_epi32::<255>(weights), pair3);
            let sum = _mm512_add_epi32(_mm512_add_epi32(a, b), _mm512_add_epi32(c, d));
            let clipped = _mm512_max_epi32(_mm512_srai_epi32::<14>(sum), _mm512_setzero_si512());
            // Leave unused alpha lanes at zero until the vertical filter.
            let pixel = _mm512_maskz_cvtusepi32_epi8(0x7777, clipped);
            let at = (i * 16).min(out.len() - 16);
            out[at..at + 16].copy_from_slice(&bytevec(pixel));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_resize::lanes;
    fn check<const CHANNELS: usize>(width: usize, target: usize) {
        let axis = Axis::new(width, target).unwrap();
        let normal = lanes::coefficients(&axis, width, CHANNELS).unwrap();
        let wide = Color::<CHANNELS>::new(&axis, width).unwrap();
        let source: Vec<_> = (0..width * CHANNELS + 1)
            .map(|i| ((i * 157) ^ (i >> 3)) as u8)
            .collect();
        let mut a = vec![34; target * 4];
        let mut b = vec![98; target * 4 + 2];
        // SAFETY: the caller checked support for both kernels.
        unsafe {
            lanes::across::<CHANNELS>(&source[1..], &normal, &mut a);
            wide.across(&source[1..], &mut b[1..1 + target * 4]);
        }
        assert_eq!(a, b[1..1 + target * 4]);
        assert_eq!((b[0], b[1 + target * 4]), (98, 98));
    }

    #[test]
    fn unaligned_colour_triplets_and_alpha_have_exact_edges_and_integer_centres() {
        if !(is_x86_feature_detected!("avx2")
            && is_x86_feature_detected!("avx512f")
            && is_x86_feature_detected!("avx512bw")
            && is_x86_feature_detected!("avx512vbmi"))
        {
            return;
        }
        for (width, target) in [
            (22, 23),
            (37, 39),
            (48, 40),
            (50, 67),
            (576, 1088),
            (911, 911),
        ] {
            check::<3>(width, target);
            check::<4>(width, target);
        }
    }
}
