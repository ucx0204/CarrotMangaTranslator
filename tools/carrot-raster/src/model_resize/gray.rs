//! Horizontal Lanczos for opaque, exactly neutral model references.
//! Each eight-column block gathers two groups of four outputs. Four
//! adjacent filters fit within a 16-byte lane at all supported scales.
use super::{
    filter::Axis,
    lanes::{bits, pair},
};
use crate::packed_rgb::x86::bytes128;
use std::arch::x86_64::*;

struct Taps {
    select: [i32; 8],
    weights: [i32; 8],
}
struct Block {
    at: [usize; 2],
    output: usize,
    taps: [Taps; 4],
    pairs: usize,
}

pub(super) struct Gray {
    blocks: Vec<Block>,
    row: Vec<u8>,
}
impl Gray {
    pub(super) fn new(axis: &Axis, w: usize) -> Option<Self> {
        let n = axis.entries.len();
        if w < 16 || n < 16 || axis.longest > 8 {
            return None;
        }
        let mut blocks = Vec::with_capacity(n.div_ceil(8));
        for column in (0..n).step_by(8) {
            // For a short final group, recompute a few columns instead
            // of loading beyond the row or switching rounding rules.
            let output = column.min(n - 8);
            let entries = &axis.entries[output..output + 8];
            // Zero taps are trimmed independently. At an exact source
            // centre, the next filter can start to its left.
            let at = [0, 4].map(|i| {
                entries[i..i + 4]
                    .iter()
                    .fold(w - 16, |left, k| left.min(k.start))
            });
            let mut pairs = 0;
            let mut taps = std::array::from_fn(|_| Taps {
                select: [-1; 8],
                weights: [0; 8],
            });
            for (i, kernel) in entries.iter().enumerate() {
                let start = kernel.start.checked_sub(at[i / 4])?;
                if start + kernel.n > 16 {
                    return None;
                }
                pairs = pairs.max(kernel.n.div_ceil(2));
                for (j, t) in axis.taps(kernel).chunks(2).enumerate() {
                    let x = (start + 2 * j) as u8;
                    // The high bit of a shuffle index produces zero.
                    // Zero-extend two bytes into a pair of signed i16s.
                    taps[j].select[i] = i32::from_le_bytes([x, 128, x + 1, 128]);
                    taps[j].weights[i] = pair(t[0], t.get(1).copied().unwrap_or(0));
                }
            }
            blocks.push(Block {
                at,
                output,
                taps,
                pairs,
            });
        }
        Some(Self {
            blocks,
            row: vec![0; w],
        })
    }

    #[target_feature(enable = "avx2")]
    pub(super) fn across(&mut self, pixels: &[u8], out: &mut [u8]) {
        for (p, v) in pixels.as_chunks::<4>().0.iter().zip(&mut self.row) {
            *v = p[0];
        }
        for block in &self.blocks {
            let [a, b] = block.at;
            let input = _mm256_set_m128i(bytes128(&self.row[b..]), bytes128(&self.row[a..]));
            let mut sum = _mm256_setzero_si256();
            for t in &block.taps[..block.pairs] {
                let values = _mm256_shuffle_epi8(input, bits(t.select));
                sum = _mm256_add_epi32(sum, _mm256_madd_epi16(values, bits(t.weights)));
            }
            let v = _mm256_srai_epi32::<14>(sum);
            let h = _mm_packs_epi32(_mm256_castsi256_si128(v), _mm256_extracti128_si256::<1>(v));
            let bytes = _mm_cvtsi128_si64(_mm_packus_epi16(h, h)).to_le_bytes();
            out[block.output..block.output + 8].copy_from_slice(&bytes);
        }
    }
}
