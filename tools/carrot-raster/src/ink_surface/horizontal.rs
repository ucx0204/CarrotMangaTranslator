//! Horizontal window of a four-channel Lanczos pass. Unlike opaque model
//! frames the fourth lane can contain ink. Keep it through both filters.
use crate::{
    model_resize::filter::{Axis, MAX_TAPS},
    packed_rgb::x86::{bytes128, bytevec},
};
use std::arch::x86_64::*;

pub(super) struct Horizontal {
    step: usize,
    positions: Vec<usize>,
    weights: Vec<[i16; 16]>,
}
impl Horizontal {
    pub(super) fn new(axis: &Axis, w: usize) -> Option<Self> {
        let step = axis.longest.div_ceil(4);
        // Use whole groups of four pixels. Slide the final read back and add
        // zero taps at the left, so no load ever touches the next row.
        let edge = w.checked_sub(step * 4)?;
        if !(1..=13).contains(&step) {
            return None;
        }
        let mut positions = Vec::with_capacity(axis.entries.len());
        let mut weights = Vec::with_capacity(axis.entries.len() * step);
        for kernel in &axis.entries {
            let x = kernel.start.min(edge);
            let mut v = [0i16; MAX_TAPS];
            let start = kernel.start - x;
            v.get_mut(start..start + kernel.n)?
                .copy_from_slice(axis.taps(kernel));
            positions.push(x * 4);
            for c in v[..step * 4].as_chunks::<4>().0 {
                // Each 128-bit lane pairs two adjacent samples for all four channels.
                weights.push(std::array::from_fn(|j| c[(j / 8) * 2 + j % 2]));
            }
        }
        Some(Self {
            step,
            positions,
            weights,
        })
    }
    #[target_feature(enable = "avx2")]
    pub(super) fn apply(&self, src: &[u8], out: &mut [u8]) {
        // One dispatch per row. A fixed inner length lets the compiler unroll
        // the product and removes a bounds test at every tap of every pixel.
        match self.step {
            1 => self.across::<1>(src, out),
            2 => self.across::<2>(src, out),
            3 => self.across::<3>(src, out),
            4 => self.across::<4>(src, out),
            5 => self.across::<5>(src, out),
            6 => self.across::<6>(src, out),
            7 => self.across::<7>(src, out),
            8 => self.across::<8>(src, out),
            9 => self.across::<9>(src, out),
            10 => self.across::<10>(src, out),
            11 => self.across::<11>(src, out),
            12 => self.across::<12>(src, out),
            _ => self.across::<13>(src, out),
        }
    }
    #[target_feature(enable = "avx2")]
    fn across<const N: usize>(&self, src: &[u8], out: &mut [u8]) {
        let weights = self.weights.as_chunks::<N>().0;
        let (groups, tails) = self.positions.as_chunks::<4>();
        let (blocks, left) = weights.as_chunks::<4>();
        let (dst, tail) = out.split_at_mut(groups.len() * 16);
        for ((group, coeff), dest) in groups.iter().zip(blocks).zip(dst.as_chunks_mut::<16>().0) {
            let one = |i| sample(src, group[i], &coeff[i]);
            let a = _mm_packs_epi32(one(0), one(1));
            let b = _mm_packs_epi32(one(2), one(3));
            *dest = bytevec(_mm_packus_epi16(a, b));
        }
        for ((&p, coeff), dest) in tails.iter().zip(left).zip(tail.as_chunks_mut::<4>().0) {
            let v = sample(src, p, coeff);
            let h = _mm_packs_epi32(v, v);
            *dest = _mm_cvtsi128_si32(_mm_packus_epi16(h, h)).to_le_bytes();
        }
    }
}
#[target_feature(enable = "avx2")]
#[inline]
fn sample<const N: usize>(src: &[u8], x: usize, weights: &[[i16; 16]; N]) -> __m128i {
    let order = _mm_setr_epi8(0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15);
    let block = &src[x..x + N * 16];
    let mut sum = _mm256_setzero_si256();
    for (i, &coeff) in weights.iter().enumerate() {
        let src = _mm_shuffle_epi8(bytes128(&block[16 * i..]), order);
        let a = _mm256_cvtepu8_epi16(src);
        // SAFETY: a value copy between two initialized 256-bit integer arrays.
        let b = unsafe { std::mem::transmute::<[i16; 16], __m256i>(coeff) };
        sum = _mm256_add_epi32(sum, _mm256_madd_epi16(a, b));
    }
    let both = _mm_add_epi32(
        _mm256_castsi256_si128(sum),
        _mm256_extracti128_si256::<1>(sum),
    );
    _mm_srai_epi32::<14>(both)
}
