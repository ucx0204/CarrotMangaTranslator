//! Eight-column prefix minima for exact chamfer rows.
use super::{DIAGONAL, distance, nearer};
use std::arch::x86_64::*;

#[inline]
fn vector(a: [f32; 8]) -> __m256 {
    // SAFETY: the two 32-byte values have identical lane representations.
    unsafe { std::mem::transmute::<[f32; 8], __m256>(a) }
}

#[inline]
fn values(a: __m256) -> [f32; 8] {
    // SAFETY: the same value copy in the opposite direction.
    unsafe { std::mem::transmute::<__m256, [f32; 8]>(a) }
}

#[inline]
#[target_feature(enable = "avx2")]
fn diagonal(x: __m256) -> __m256 {
    let step = _mm256_set1_pd(DIAGONAL);
    let low = _mm256_cvtps_pd(_mm256_castps256_ps128(x));
    let high = _mm256_cvtps_pd(_mm256_extractf128_ps::<1>(x));
    _mm256_set_m128(
        _mm256_cvtpd_ps(_mm256_add_pd(high, step)),
        _mm256_cvtpd_ps(_mm256_add_pd(low, step)),
    )
}

// The contribution of the preceding lane is one plus its distance.
// Compute the minima for 2, 4, then 8 adjacent lanes before combining
// with the previous block. Clamping a shift to the nearest end only repeats
// a candidate with a longer path, so no extra sentinel is needed.
#[inline]
#[target_feature(enable = "avx2")]
fn step<const REVERSE: bool>(carry: __m256, here: &mut [f32; 8], edge: &[f32; 10]) -> __m256 {
    let side = vector(*edge[1..9].first_chunk().unwrap());
    let diag = _mm256_min_ps(
        vector(*edge.first_chunk().unwrap()),
        vector(*edge.last_chunk().unwrap()),
    );
    let mut d = _mm256_min_ps(
        _mm256_min_ps(vector(*here), _mm256_add_ps(side, _mm256_set1_ps(1.))),
        diagonal(diag),
    );
    let shifts = if REVERSE {
        [
            _mm256_setr_epi32(1, 2, 3, 4, 5, 6, 7, 7),
            _mm256_setr_epi32(2, 3, 4, 5, 6, 7, 7, 7),
            _mm256_setr_epi32(4, 5, 6, 7, 7, 7, 7, 7),
        ]
    } else {
        [
            _mm256_setr_epi32(0, 0, 1, 2, 3, 4, 5, 6),
            _mm256_setr_epi32(0, 0, 0, 1, 2, 3, 4, 5),
            _mm256_setr_epi32(0, 0, 0, 0, 0, 1, 2, 3),
        ]
    };
    let offsets = if REVERSE {
        _mm256_setr_ps(8., 7., 6., 5., 4., 3., 2., 1.)
    } else {
        _mm256_setr_ps(1., 2., 3., 4., 5., 6., 7., 8.)
    };
    for (shift, reach) in shifts.into_iter().zip([1., 2., 4.]) {
        let before = _mm256_permutevar8x32_ps(d, shift);
        d = _mm256_min_ps(d, _mm256_add_ps(before, _mm256_set1_ps(reach)));
    }
    d = _mm256_min_ps(d, _mm256_add_ps(carry, offsets));
    *here = values(d);
    _mm256_permutevar8x32_ps(d, _mm256_set1_epi32(if REVERSE { 0 } else { 7 }))
}

#[target_feature(enable = "avx2")]
pub(super) fn sweep<const REVERSE: bool>(row: &mut [f32], edge: &[f32]) {
    let end = row.len() - 1;
    if REVERSE {
        row[end] = distance(row[end], edge[end], edge[end - 1]);
        let mut carry = _mm256_set1_ps(row[end]);
        let mut x = end;
        while x >= 9 {
            x -= 8;
            carry = step::<true>(
                carry,
                row[x..].first_chunk_mut().unwrap(),
                edge[x - 1..].first_chunk().unwrap(),
            );
        }
        let mut last = values(carry)[0];
        for i in (1..x).rev() {
            last = nearer(
                distance(row[i], edge[i], nearer(edge[i - 1], edge[i + 1])),
                last + 1.,
            );
            row[i] = last;
        }
        row[0] = distance(row[0], nearer(last, edge[0]), edge[1]);
    } else {
        row[0] = distance(row[0], edge[0], edge[1]);
        let mut carry = _mm256_set1_ps(row[0]);
        let mut x = 1;
        while x + 8 <= end {
            carry = step::<false>(
                carry,
                row[x..].first_chunk_mut().unwrap(),
                edge[x - 1..].first_chunk().unwrap(),
            );
            x += 8;
        }
        let mut last = values(carry)[0];
        for i in x..end {
            last = nearer(
                distance(row[i], edge[i], nearer(edge[i - 1], edge[i + 1])),
                last + 1.,
            );
            row[i] = last;
        }
        row[end] = distance(row[end], nearer(last, edge[end]), edge[end - 1]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_paths_preserve_every_per_pixel_rounding() {
        fn visit(value: f32) {
            if value >= 8. {
                return;
            }
            let mut result = value;
            for reach in 1..=8 {
                result += 1.;
                assert_eq!(result.to_bits(), (value + reach as f32).to_bits());
            }
            // A minimum selects a value from one of these two paths.
            visit(value + 1.);
            visit((f64::from(value) + DIAGONAL) as f32);
        }
        visit(0.);
        for e in 3..=22 {
            let border = 2f32.powi(e);
            for start in 1..=8 {
                let offset = border - start as f32;
                for value in [offset.next_down(), offset, offset.next_up()] {
                    if value < 8. {
                        continue;
                    }
                    let mut result = value;
                    for reach in 1..=8 {
                        result += 1.;
                        assert_eq!(result.to_bits(), (value + reach as f32).to_bits());
                    }
                }
            }
        }
    }

    #[test]
    fn both_directions_preserve_chamfer_rounding_on_partial_and_full_vectors() {
        if !is_x86_feature_detected!("avx2") {
            return;
        }
        let mut seed = 89u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed
        };
        for w in (26..=90).chain([127, 143, 256, 511, 1024, 4091]) {
            for cutoff in [0, 1, 23, 112, 255] {
                let h = 31;
                let far = (w + h + 1) as f32;
                let mut data: Vec<_> = (0..w * h)
                    .map(|_| if random() >> 24 < cutoff { 0. } else { far })
                    .collect();
                data[w - 1] = 0.;
                data[w * (h - 1)] = 0.;
                let mut reference = data.clone();
                super::super::sweep_field(&mut data, w, far);
                super::super::first_row(&mut reference[..w], false);
                for y in 1..h {
                    let (a, b) = reference.split_at_mut(y * w);
                    super::super::sweep_scalar(&mut b[..w], &a[a.len() - w..], false);
                }
                super::super::first_row(&mut reference[(h - 1) * w..], true);
                for y in (1..h).rev() {
                    let (a, b) = reference.split_at_mut(y * w);
                    super::super::sweep_scalar(&mut a[(y - 1) * w..], &b[..w], true);
                }
                assert!(
                    data.iter()
                        .zip(reference)
                        .all(|(a, b)| a.to_bits() == b.to_bits()),
                    "width {w} threshold {cutoff}"
                );
            }
        }
    }
}
