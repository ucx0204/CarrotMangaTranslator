//! Eight-column minima for the fixed-point lettering distance.
//! All inputs are in [0,4096], even a full 8-pixel run fits in u16.
use std::arch::x86_64::*;

#[inline]
fn pack(array: [u16; 8]) -> __m128i {
    // SAFETY: both are plain 16-byte values.
    unsafe { std::mem::transmute::<[u16; 8], __m128i>(array) }
}

#[inline]
fn unpack(v: __m128i) -> [u16; 8] {
    // SAFETY: inverse of pack, every lane is initialized.
    unsafe { std::mem::transmute::<__m128i, [u16; 8]>(v) }
}

// Each shuffle extends a path by 1, 2 or 4 pixels. Out-of-range
// indices repeat the nearest end lane with a larger cost.
const fn previous<const REVERSE: bool>(offset: usize) -> [u16; 8] {
    let mut table = [0; 8];
    let mut i = 0usize;
    while i < 8 {
        let x = if REVERSE {
            if i + offset > 7 { 7 } else { i + offset }
        } else {
            i.saturating_sub(offset)
        };
        table[i] = 0x0100 + 0x0202 * x as u16;
        i += 1;
    }
    table
}

#[target_feature(enable = "avx2")]
#[inline]
fn step<const REVERSE: bool>(carry: __m128i, here: &mut [u16; 8], edge: &[u16; 10]) -> __m128i {
    let side = pack(*edge[1..9].first_chunk().unwrap());
    let diag = _mm_min_epu16(
        pack(*edge.first_chunk().unwrap()),
        pack(*edge.last_chunk().unwrap()),
    );
    let mut d = _mm_min_epu16(
        pack(*here),
        _mm_min_epu16(
            _mm_add_epi16(side, _mm_set1_epi16(12)),
            _mm_add_epi16(diag, _mm_set1_epi16(17)),
        ),
    );
    for stride in [1, 2, 4] {
        let earlier = _mm_shuffle_epi8(d, pack(previous::<REVERSE>(stride)));
        d = _mm_min_epu16(
            d,
            _mm_add_epi16(earlier, _mm_set1_epi16((stride * 12) as i16)),
        );
    }
    let offsets = if REVERSE {
        [96, 84, 72, 60, 48, 36, 24, 12]
    } else {
        [12, 24, 36, 48, 60, 72, 84, 96]
    };
    d = _mm_min_epu16(d, _mm_add_epi16(carry, pack(offsets)));
    *here = unpack(d);
    _mm_shuffle_epi8(d, _mm_set1_epi16(if REVERSE { 0x0100 } else { 0x0f0e }))
}

#[target_feature(enable = "avx2")]
fn line<const REVERSE: bool>(row: &mut [u16], edge: &[u16]) {
    let end = row.len() - 1;
    let mut x = if REVERSE { end } else { 1 };
    let mut carry = _mm_set1_epi16(row[if REVERSE { end } else { 0 }] as i16);
    for _ in 0..(end - 1) / 8 {
        if REVERSE {
            x -= 8;
        }
        carry = step::<REVERSE>(
            carry,
            row[x..].first_chunk_mut().unwrap(),
            edge[x - 1..].first_chunk().unwrap(),
        );
        if !REVERSE {
            x += 8;
        }
    }
    let mut value = unpack(carry)[0];
    for _ in 0..(end - 1) % 8 {
        if REVERSE {
            x -= 1;
        }
        value = row[x]
            .min(value + 12)
            .min(edge[x] + 12)
            .min(edge[x - 1].min(edge[x + 1]) + 17);
        row[x] = value;
        if !REVERSE {
            x += 1;
        }
    }
}

#[target_feature(enable = "avx2")]
pub(super) fn run<const INSIDE: bool>(mask: &[u8], width: usize, out: &mut [u16]) {
    initialize::<INSIDE>(mask, out);
    let height = out.len() / width;
    for y in 1..height - 1 {
        let (above, body) = out.split_at_mut(y * width);
        line::<false>(&mut body[..width], &above[above.len() - width..]);
    }
    for y in (1..height - 1).rev() {
        let (body, below) = out.split_at_mut((y + 1) * width);
        line::<true>(&mut body[y * width..], &below[..width]);
    }
}

// For 0 <= v <= 3187, (v + 1 + (v >> 8)) >> 8 equals floor(v / 255).
// Compute the same 256-entry opacity table in registers, including cutoff.
#[target_feature(enable = "avx2")]
fn initialize<const INSIDE: bool>(src: &[u8], dst: &mut [u16]) {
    let (blocks, tail) = src.as_chunks::<16>();
    let (rows, end) = dst.as_chunks_mut::<16>();
    for (input, target) in blocks.iter().zip(rows) {
        // SAFETY: these copies preserve the exact 16 and 32 bytes respectively.
        let bits = unsafe { std::mem::transmute::<[u8; 16], __m128i>(*input) };
        let x = _mm256_cvtepu8_epi16(if INSIDE {
            bits
        } else {
            _mm_xor_si128(bits, _mm_set1_epi8(-1))
        });
        let v = _mm256_add_epi16(
            _mm256_mullo_epi16(x, _mm256_set1_epi16(12)),
            _mm256_set1_epi16(127),
        );
        let rounded = _mm256_srli_epi16::<8>(_mm256_add_epi16(
            _mm256_add_epi16(v, _mm256_set1_epi16(1)),
            _mm256_srli_epi16::<8>(v),
        ));
        let chosen = _mm256_blendv_epi8(
            rounded,
            _mm256_set1_epi16(super::OUTSIDE as i16),
            _mm256_cmpgt_epi16(x, _mm256_set1_epi16(207)),
        );
        // SAFETY: all sixteen u16 lanes have been initialized.
        *target = unsafe { std::mem::transmute::<__m256i, [u16; 16]>(chosen) };
    }
    for (&alpha, v) in tail.iter().zip(end) {
        *v = super::SEEDS[(if INSIDE { !alpha } else { alpha }) as usize];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_alpha_matches_the_seed_table_in_both_directions() {
        if !is_x86_feature_detected!("avx2") {
            return;
        }
        let mask: Vec<_> = (0..=255).chain(72..=78).collect();
        let mut dst = vec![0; mask.len()];
        for inside in [false, true] {
            // SAFETY: the CPU and both slice lengths are checked above.
            unsafe {
                if inside {
                    initialize::<true>(&mask, &mut dst);
                } else {
                    initialize::<false>(&mask, &mut dst);
                }
            }
            for (&value, &alpha) in dst.iter().zip(&mask) {
                let index = if inside { !alpha } else { alpha };
                assert_eq!(value, crate::SEEDS[index as usize]);
            }
        }
    }

    #[test]
    fn stroke_minima_preserve_partial_vectors_and_untouched_edges() {
        if !is_x86_feature_detected!("avx2") {
            return;
        }
        for width in (25..=82).chain([115, 256, 1023, 2048]) {
            for height in [3, 7, 34] {
                let mut mask: Vec<_> = (0..width * height)
                    .map(|i| {
                        let x = i % width;
                        if i < width || x == 0 || x + 1 == width || i >= width * (height - 1) {
                            (i * 13 + 27) as u8
                        } else if (x + i / width) % 19 < 5 {
                            255
                        } else {
                            0
                        }
                    })
                    .collect();
                let mut dst = vec![11; mask.len()];
                let mut expected = dst.clone();
                for _ in 0..2 {
                    for inverse in [true, false] {
                        assert!(crate::ink_distances(&mask, width, inverse, &mut dst));
                        if inverse {
                            crate::sweep_scalar::<true>(&mask, width, &mut expected);
                        } else {
                            crate::sweep_scalar::<false>(&mask, width, &mut expected);
                        }
                        assert_eq!(dst, expected, "{width} by {height}, inverse {inverse}");
                    }
                    for v in &mut mask {
                        *v = !*v;
                    }
                }
            }
        }
    }
}
