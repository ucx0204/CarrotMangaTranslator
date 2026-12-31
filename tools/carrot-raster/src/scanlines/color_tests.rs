//! Independent PNG predictors for both the short prefix and the full
//! groups of RGB24 and RGBA samples.
use super::*;

fn reference(kind: u8, a: u8, b: u8, c: u8) -> u8 {
    let p = i16::from(a) + i16::from(b);
    match kind {
        1 => a,
        2 => b,
        3 => (p >> 1) as u8,
        4 => [a, b, c]
            .into_iter()
            .min_by_key(|&v| (p - i16::from(c)).abs_diff(i16::from(v)))
            .unwrap(),
        _ => 0,
    }
}

#[test]
fn paeth_midpoint_ties_prefer_the_neighbours() {
    for a in 0..=u8::MAX {
        for b in 0..=u8::MAX {
            for (x, y) in [(a, b), (b, a)] {
                let edge = ((2 * u16::from(x) + u16::from(y)) / 3) as u8;
                for c in [edge.saturating_sub(1), edge, edge.saturating_add(1)] {
                    assert_eq!(paeth(a, b, c), reference(4, a, b, c));
                }
            }
        }
    }
}

fn check<const N: usize>(w: usize) {
    let stride = N * w;
    let mut state = 3910u32;
    let mut storage = vec![0u8; 1 + stride * 10];
    let raw = &mut storage[1..];
    for (i, v) in raw.iter_mut().enumerate() {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        *v = match i / stride {
            1 => 0,
            2 | 3 => 129,
            4 => (i / N) as u8,
            _ if N == 4 && i % 8 == 3 => 0,
            _ => (state >> 24) as u8,
        };
    }
    let mut encoded = vec![31u8; 1 + (stride + 1) * 10];
    assert!(filter_color::<N>(raw, w, &mut encoded[1..]));
    assert_eq!(encoded[0], 31);
    let mut forced = Vec::new();
    for (y, line) in encoded[1..].chunks_exact(stride + 1).enumerate() {
        let mut cost = [0u64; 5];
        let kind = (y % 5) as u8;
        forced.push(kind);
        for x in 0..stride {
            let i = y * stride + x;
            let a = if x < N { 0 } else { raw[i - N] };
            let b = if y == 0 { 0 } else { raw[i - stride] };
            let c = if x < N || y == 0 {
                0
            } else {
                raw[i - stride - N]
            };
            let residual = |k| raw[i].wrapping_sub(reference(k, a, b, c));
            for (k, sum) in cost.iter_mut().enumerate() {
                *sum += u64::from(raw[i].abs_diff(reference(k as u8, a, b, c)));
            }
            assert_eq!(line[1 + x], residual(line[0]));
            forced.push(residual(kind));
        }
        let best = (0..5).min_by_key(|&k| cost[k]).unwrap();
        assert_eq!(line[0] as usize, best, "{w} x {N}, row {y}");
    }
    let mut rgb = vec![0u8; w * 10 * 3];
    let mut rgba = vec![0u8; w * 10 * 4];
    assert!(unfilter_rows::<N, 3>(&forced, w, &mut rgb));
    assert!(unfilter_rows::<N, 4>(&forced, w, &mut rgba));
    for (i, pixel) in raw.as_chunks::<N>().0.iter().enumerate() {
        assert_eq!(rgb[3 * i..][..3], pixel[..3]);
        assert_eq!(rgba[4 * i..][..N], pixel[..]);
        if N == 3 {
            assert_eq!(rgba[4 * i + 3], 255);
        }
    }
}

#[test]
fn unaligned_color_blocks_and_tensor_alpha_match_independent_rows() {
    for width in (31..=67).chain([1, 9, 127, 256, 1025]) {
        check::<3>(width);
        check::<4>(width);
    }
}
