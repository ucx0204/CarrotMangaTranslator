//! AVX2 kernels for local opaque colours. The inner loops only read
//! checked slices. Pixels never straddle source rows, even in a crop.
use super::filter::{Axis, MAX_TAPS};
use std::arch::x86_64::*;

// Pack pairs of adjacent coefficients in the layout of multiply-add.
// Near the right edge slide the whole load back and zero its left taps.
pub(super) struct Coeff {
    x: usize,
    a: [i32; 8],
    b: [i32; 8],
}
fn pair(l: i16, r: i16) -> i32 {
    ((r as i32) << 16) | (l as u16 as i32)
}
pub(super) fn coefficients(axis: &Axis, w: usize, channels: usize) -> Option<Vec<Coeff>> {
    if axis.longest > 8 || w < 8 {
        return None;
    }
    axis.entries
        .iter()
        .map(|k| {
            let x = k.start.min(w - 8);
            let pos = k.start - x;
            let mut a = [0i16; 8];
            a.get_mut(pos..pos + k.n)?.copy_from_slice(axis.taps(k));
            let adjacent = |i| pair(a[i], a[i + 1]);
            let group = |offset| std::array::from_fn(|j| adjacent(offset + (j / 4) * 2));
            Some(Coeff {
                x: x * channels,
                a: group(0),
                b: group(4),
            })
        })
        .collect()
}

#[inline]
fn bytes128(p: &[u8]) -> __m128i {
    let raw: [u8; 16] = p[..16].try_into().unwrap();
    // SAFETY: both types are 16-byte values admitting every bit pattern.
    unsafe { std::mem::transmute::<[u8; 16], __m128i>(raw) }
}
#[inline]
fn bytevec(v: __m128i) -> [u8; 16] {
    // SAFETY: a value copy of the same 16 bytes, with no pointer cast.
    unsafe { std::mem::transmute::<__m128i, [u8; 16]>(v) }
}
#[inline]
fn bits(v: [i32; 8]) -> __m256i {
    // SAFETY: all 256 bits of the integer vector come from initialized lanes.
    unsafe { std::mem::transmute::<[i32; 8], __m256i>(v) }
}

#[target_feature(enable = "avx2")]
#[inline]
fn four_channels<const INPUT: usize>(pixels: &[u8], c: &Coeff) -> __m128i {
    let bands = &pixels[c.x..c.x + INPUT * 8];
    // The shuffle both swaps red/blue and gathers adjacent taps for each
    // lane. Alpha is known opaque and restored after vertical filtering.
    let (a, b) = if INPUT == 3 {
        // The two 16-byte reads overlap by eight bytes in an RGB24 row.
        let a = _mm_shuffle_epi8(
            bytes128(bands),
            _mm_setr_epi8(2, 5, 1, 4, 0, 3, -1, -1, 8, 11, 7, 10, 6, 9, -1, -1),
        );
        let b = _mm_shuffle_epi8(
            bytes128(&bands[8..]),
            _mm_setr_epi8(6, 9, 5, 8, 4, 7, -1, -1, 12, 15, 11, 14, 10, 13, -1, -1),
        );
        (a, b)
    } else {
        let map = _mm_setr_epi8(2, 6, 1, 5, 0, 4, -1, -1, 10, 14, 9, 13, 8, 12, -1, -1);
        (
            _mm_shuffle_epi8(bytes128(bands), map),
            _mm_shuffle_epi8(bytes128(&bands[16..]), map),
        )
    };
    let first = _mm256_madd_epi16(_mm256_cvtepu8_epi16(a), bits(c.a));
    let last = _mm256_madd_epi16(_mm256_cvtepu8_epi16(b), bits(c.b));
    let both = _mm256_add_epi32(first, last);
    let sum = _mm_add_epi32(
        _mm256_castsi256_si128(both),
        _mm256_extracti128_si256::<1>(both),
    );
    _mm_srai_epi32::<14>(sum)
}
#[target_feature(enable = "avx2")]
pub(super) fn across<const INPUT: usize>(pixels: &[u8], plan: &[Coeff], out: &mut [u8]) {
    let (groups, extra) = plan.as_chunks::<4>();
    let (first, tail) = out.split_at_mut(16 * groups.len());
    for (dst, g) in first.as_chunks_mut::<16>().0.iter_mut().zip(groups) {
        let one = |i: usize| four_channels::<INPUT>(pixels, &g[i]);
        let a = _mm_packs_epi32(one(0), one(1));
        let b = _mm_packs_epi32(one(2), one(3));
        *dst = bytevec(_mm_packus_epi16(a, b));
    }
    for (dst, p) in tail.as_chunks_mut::<4>().0.iter_mut().zip(extra) {
        let v = four_channels::<INPUT>(pixels, p);
        let h = _mm_packs_epi32(v, v);
        *dst = _mm_cvtsi128_si32(_mm_packus_epi16(h, h)).to_le_bytes();
    }
}
#[target_feature(enable = "avx2")]
pub(super) fn down(weights: &[i16], rows: &[u8], start: usize, dest: &mut [u8]) {
    let n = dest.len();
    let mut spans = [&[][..]; MAX_TAPS];
    let mut taps = [0; MAX_TAPS / 2];
    for (i, w) in weights.chunks(2).enumerate() {
        taps[i] = pair(w[0], w.get(1).copied().unwrap_or(0));
    }
    let count = weights.len().div_ceil(2);
    for (i, v) in spans[..2 * count].iter_mut().enumerate() {
        let k = (start + i) * n % rows.len();
        *v = &rows[k..k + n];
    }
    for (i, pixels) in dest.chunks_mut(16).enumerate() {
        let mut low = _mm256_setzero_si256();
        let mut high = low;
        // A partial last chunk reads the final four whole pixels, then
        // copies only the suffix that has not yet been written.
        let at = (i * 16).min(n - 16);
        for (k, &w) in taps[..count].iter().enumerate() {
            let a = _mm256_cvtepu8_epi16(bytes128(&spans[2 * k][at..]));
            let b = _mm256_cvtepu8_epi16(bytes128(&spans[2 * k + 1][at..]));
            let factor = _mm256_set1_epi32(w);
            low = _mm256_add_epi32(low, _mm256_madd_epi16(_mm256_unpacklo_epi16(a, b), factor));
            high = _mm256_add_epi32(high, _mm256_madd_epi16(_mm256_unpackhi_epi16(a, b), factor));
        }
        let h = _mm256_packs_epi32(_mm256_srai_epi32::<14>(low), _mm256_srai_epi32::<14>(high));
        let first = _mm_packus_epi16(_mm256_castsi256_si128(h), _mm256_extracti128_si256::<1>(h));
        let rgba = bytevec(_mm_or_si128(first, _mm_set1_epi32(0xff00_0000u32 as i32)));
        pixels.copy_from_slice(&rgba[16 - pixels.len()..]);
    }
}
