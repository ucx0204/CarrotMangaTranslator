use crate::rgba::{Pixel, Rgb};
use std::arch::x86_64::*;

#[inline]
pub(crate) fn bytes128(p: &[u8]) -> __m128i {
    let raw: [u8; 16] = p[..16].try_into().unwrap();
    // SAFETY: both types are 16-byte values admitting every bit pattern.
    unsafe { std::mem::transmute::<[u8; 16], __m128i>(raw) }
}
#[inline]
pub(crate) fn bytevec(v: __m128i) -> [u8; 16] {
    // SAFETY: a value copy of the same 16 bytes, with no pointer cast.
    unsafe { std::mem::transmute::<__m128i, [u8; 16]>(v) }
}

#[target_feature(enable = "ssse3")]
pub(super) fn pack<const SWAP: bool>(pixels: &[[Pixel; 16]], out: &mut [[Rgb; 16]]) {
    let map = if SWAP {
        _mm_setr_epi8(2, 1, 0, 6, 5, 4, 10, 9, 8, 14, 13, 12, -1, -1, -1, -1)
    } else {
        _mm_setr_epi8(0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, -1, -1, -1, -1)
    };
    for (src, dst) in pixels.iter().zip(out) {
        let bytes = src.as_flattened();
        let [a, b, c, d] = [0, 16, 32, 48].map(|i| _mm_shuffle_epi8(bytes128(&bytes[i..]), map));
        // Four twelve-byte groups fill three registers, with no reads
        // or writes into the next row.
        let block = dst.as_flattened_mut().as_chunks_mut::<16>().0;
        block[0] = bytevec(_mm_or_si128(a, _mm_slli_si128::<12>(b)));
        block[1] = bytevec(_mm_or_si128(_mm_srli_si128::<4>(b), _mm_slli_si128::<8>(c)));
        block[2] = bytevec(_mm_or_si128(_mm_srli_si128::<8>(c), _mm_slli_si128::<4>(d)));
    }
}

#[target_feature(enable = "ssse3")]
pub(super) fn expand<const SWAP: bool>(pixels: &[[Rgb; 16]], out: &mut [[Pixel; 16]]) {
    let map = if SWAP {
        _mm_setr_epi8(2, 1, 0, -1, 5, 4, 3, -1, 8, 7, 6, -1, 11, 10, 9, -1)
    } else {
        _mm_setr_epi8(0, 1, 2, -1, 3, 4, 5, -1, 6, 7, 8, -1, 9, 10, 11, -1)
    };
    let alpha = _mm_set1_epi32(0xff00_0000u32 as i32);
    for (src, dst) in pixels.iter().zip(out) {
        let bytes = src.as_flattened();
        let [a, b, c] = [0, 16, 32].map(|i| bytes128(&bytes[i..]));
        let groups = [
            a,
            _mm_alignr_epi8::<12>(b, a),
            _mm_alignr_epi8::<8>(c, b),
            _mm_srli_si128::<4>(c),
        ];
        for (v, part) in groups
            .into_iter()
            .zip(dst.as_flattened_mut().as_chunks_mut::<16>().0)
        {
            *part = bytevec(_mm_or_si128(_mm_shuffle_epi8(v, map), alpha));
        }
    }
}
