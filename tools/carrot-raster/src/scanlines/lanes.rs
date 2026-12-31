//! Exact RGB and RGBA PNG filter costs, 32 channel samples at a time.
use super::ColorRow;
use std::arch::x86_64::*;

#[inline]
fn packed(bytes: [u8; 32]) -> __m256i {
    // SAFETY: Both are 32-byte values, with every bit pattern valid.
    unsafe { std::mem::transmute::<[u8; 32], __m256i>(bytes) }
}

#[inline]
fn unpacked(value: __m256i) -> [u8; 32] {
    // SAFETY: The same value copy in the opposite direction.
    unsafe { std::mem::transmute::<__m256i, [u8; 32]>(value) }
}

#[inline]
fn total(value: __m256i) -> u64 {
    // SAFETY: SAD yields an initialized sum in each of the four u64 lanes.
    unsafe { std::mem::transmute::<__m256i, [u64; 4]>(value) }
        .into_iter()
        .sum()
}

#[target_feature(enable = "avx2")]
#[inline]
fn average(a: __m256i, b: __m256i) -> __m256i {
    // AVG rounds up. Only opposite parities need adjustment.
    let parity = _mm256_and_si256(_mm256_xor_si256(a, b), _mm256_set1_epi8(1));
    _mm256_sub_epi8(_mm256_avg_epu8(a, b), parity)
}

#[target_feature(enable = "avx2")]
#[inline]
fn paeth(a: __m256i, b: __m256i, c: __m256i) -> __m256i {
    let low = _mm256_min_epu8(a, b);
    let high = _mm256_max_epu8(a, b);
    // For a corner c between the two neighbours, choose high when
    // 2 * (c - low) <= high - c and conversely for low. Saturating
    // subtraction extends this to a corner outside the interval. A
    // doubled distance that saturates still exceeds the other one
    // since x + y <= 255.
    let x = _mm256_subs_epu8(c, low);
    let y = _mm256_subs_epu8(high, c);
    let use_high = _mm256_cmpeq_epi8(
        _mm256_subs_epu8(_mm256_adds_epu8(x, x), y),
        _mm256_setzero_si256(),
    );
    let use_low = _mm256_cmpeq_epi8(
        _mm256_subs_epu8(_mm256_adds_epu8(y, y), x),
        _mm256_setzero_si256(),
    );
    _mm256_blendv_epi8(_mm256_blendv_epi8(c, high, use_high), low, use_low)
}

#[target_feature(enable = "avx2")]
pub(super) fn score(rows: &ColorRow<'_>) -> [u64; 5] {
    let zero = _mm256_setzero_si256();
    let mut totals = [zero; 5];
    for (i, v) in rows.now.iter().enumerate() {
        let sample = packed(*v);
        let left = packed(rows.left[i]);
        let up = packed(rows.up[i]);
        let diagonal = packed(rows.diagonal[i]);
        let predictions = [zero, left, up, average(left, up), paeth(left, up, diagonal)];
        for k in 0..5 {
            totals[k] = _mm256_add_epi64(totals[k], _mm256_sad_epu8(sample, predictions[k]));
        }
    }
    totals.map(total)
}

#[target_feature(enable = "avx2")]
pub(super) fn emit<const KIND: u8>(rows: &ColorRow<'_>, rest: &mut [u8]) {
    for (i, result) in rest.as_chunks_mut::<32>().0.iter_mut().enumerate() {
        let left = packed(rows.left[i]);
        let up = packed(rows.up[i]);
        let predicted = match KIND {
            1 => left,
            2 => up,
            3 => average(left, up),
            _ => paeth(left, up, packed(rows.diagonal[i])),
        };
        *result = unpacked(_mm256_sub_epi8(packed(rows.now[i]), predicted));
    }
}

#[target_feature(enable = "avx2")]
#[inline]
fn channels<const N: usize>(v: &[u8; N]) -> __m256i {
    let bytes = if N == 4 {
        [v[0], v[1], v[2], v[3]]
    } else {
        [v[0], v[1], v[2], 0]
    };
    _mm256_zextsi128_si256(_mm_cvtsi32_si128(i32::from_le_bytes(bytes)))
}

#[target_feature(enable = "avx2")]
fn decode<const SRC: usize, const DST: usize, const PAETH: bool>(
    source: &[u8],
    previous: &[u8],
    output: &mut [u8],
) {
    // Average and Paeth depend on the preceding restored pixel.
    // Reuse the filter predictors on independent channel lanes, with
    // one pixel in the low bytes. RGB24 has no alpha predictor.
    let mut left = _mm256_setzero_si256();
    let mut corner = left;
    for ((pixel, above), out) in source
        .as_chunks::<SRC>()
        .0
        .iter()
        .zip(previous.as_chunks::<DST>().0)
        .zip(output.as_chunks_mut::<DST>().0)
    {
        let up = channels(above);
        let pred = if PAETH {
            paeth(left, up, corner)
        } else {
            average(left, up)
        };
        left = _mm256_add_epi8(pred, channels(pixel));
        let alpha = if SRC == 3 && DST == 4 {
            0xff000000u32
        } else {
            0
        };
        let v = ((_mm_cvtsi128_si32(_mm256_castsi256_si128(left)) as u32) | alpha).to_le_bytes();
        out.copy_from_slice(&v[..DST]);
        corner = up;
    }
}

#[target_feature(enable = "avx2")]
pub(super) fn restore<const SRC: usize, const DST: usize>(
    kind: u8,
    source: &[u8],
    previous: &[u8],
    output: &mut [u8],
) {
    if kind == 3 {
        decode::<SRC, DST, false>(source, previous, output)
    } else {
        decode::<SRC, DST, true>(source, previous, output)
    }
}
