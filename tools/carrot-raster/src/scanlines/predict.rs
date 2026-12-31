//! Restore 16 pixels at a time without a temporary scanline. The grayscale
//! prefix scan works before expansion, while colour Sub scans four channels
//! independently. Up adds after conversion to the destination layout.
use crate::packed_rgb::x86::{bytes128, bytevec};
use std::arch::x86_64::*;

#[inline]
#[target_feature(enable = "ssse3")]
fn prefix(v: __m128i) -> __m128i {
    let v = _mm_add_epi8(v, _mm_slli_si128::<1>(v));
    let v = _mm_add_epi8(v, _mm_slli_si128::<2>(v));
    let v = _mm_add_epi8(v, _mm_slli_si128::<4>(v));
    _mm_add_epi8(v, _mm_slli_si128::<8>(v))
}

#[inline]
#[target_feature(enable = "ssse3")]
fn write_gray<const DST: usize, const UP: bool>(g: __m128i, above: &[u8], dst: &mut [u8]) {
    if DST == 1 {
        dst.copy_from_slice(&bytevec(g));
        return;
    }
    for (j, part) in dst.as_chunks_mut::<16>().0.iter_mut().enumerate() {
        // Duplicate each sample in its destination channels. Alpha is overwritten.
        let ids: [u8; 16] = std::array::from_fn(|i| ((16 * j + i) / DST) as u8);
        let mut v = _mm_shuffle_epi8(g, bytes128(&ids));
        if UP {
            v = _mm_add_epi8(v, bytes128(&above[16 * j..]));
        }
        if DST == 4 {
            v = _mm_or_si128(v, _mm_set1_epi32(0xff000000u32 as i32));
        }
        *part = bytevec(v);
    }
}

#[target_feature(enable = "ssse3")]
pub(super) fn expand_gray<const DST: usize, const SUB: bool, const UP: bool>(
    src: &[u8],
    prev: &[u8],
    out: &mut [u8],
) {
    let mut carry = _mm_setzero_si128();
    let width = src.len();
    let whole = width / 16 * 16;
    for (i, line) in src[..whole].as_chunks::<16>().0.iter().enumerate() {
        let mut g = bytes128(line);
        if SUB {
            g = _mm_add_epi8(prefix(g), carry);
            carry = _mm_shuffle_epi8(g, _mm_set1_epi8(15));
        }
        let k = i * 16 * DST;
        let top = if UP { &prev[k..k + 16 * DST] } else { &[] };
        write_gray::<DST, UP>(g, top, &mut out[k..k + 16 * DST]);
    }
    let mut last = _mm_cvtsi128_si32(carry) as u8;
    for (j, &v) in src[whole..].iter().enumerate() {
        let k = (j + whole) * DST;
        let guess = if UP {
            prev[k]
        } else if SUB {
            last
        } else {
            0
        };
        last = v.wrapping_add(guess);
        out[k..k + DST].fill(last);
        if DST == 4 {
            out[k + 3] = 255;
        }
    }
}

#[target_feature(enable = "ssse3")]
pub(super) fn color<const SRC: usize, const DST: usize, const UP: bool>(
    source: &[u8],
    prev: &[u8],
    row: &mut [u8],
) {
    let width = source.len() / SRC;
    let whole = width / 16 * 16;
    let mut left = _mm_setzero_si128();
    for (index, (src, dst)) in source
        .chunks_exact(SRC * 16)
        .zip(row.chunks_exact_mut(DST * 16))
        .enumerate()
    {
        let mut groups = if SRC == 3 {
            crate::packed_rgb::x86::expand_groups::<false>(src)
        } else {
            [0, 16, 32, 48].map(|k| bytes128(&src[k..]))
        };
        if !UP {
            // Local prefix sums are independent of the prior group. Feed
            // only its last completed pixel into the next carry.
            for v in &mut groups {
                let pair = _mm_add_epi8(*v, _mm_slli_si128::<4>(*v));
                *v = _mm_add_epi8(left, _mm_add_epi8(pair, _mm_slli_si128::<8>(pair)));
                left = _mm_shuffle_epi32::<255>(*v);
            }
        }
        if DST == 3 {
            let [a, b, c] = crate::packed_rgb::x86::pack_groups::<false>(groups);
            groups = [a, b, c, _mm_setzero_si128()];
        }
        for (k, part) in dst.as_chunks_mut::<16>().0.iter_mut().enumerate() {
            let mut v = groups[k];
            if UP {
                v = _mm_add_epi8(v, bytes128(&prev[(index * DST + k) * 16..]));
            }
            if SRC == 3 && DST == 4 {
                v = _mm_or_si128(v, _mm_set1_epi32(0xff000000u32 as i32));
            }
            *part = bytevec(v);
        }
    }
    let mut pixel = _mm_cvtsi128_si32(left).to_le_bytes();
    for i in whole..width {
        for c in 0..SRC.min(DST) {
            let p = if UP { prev[i * DST + c] } else { pixel[c] };
            pixel[c] = p.wrapping_add(source[i * SRC + c]);
        }
        if SRC == 3 && DST == 4 {
            pixel[3] = 255;
        }
        row[i * DST..(i + 1) * DST].copy_from_slice(&pixel[..DST]);
    }
}
