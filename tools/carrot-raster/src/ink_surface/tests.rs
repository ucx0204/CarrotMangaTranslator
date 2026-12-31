use super::{fit_reference, resize_layer};
use crate::{ink_shape::bitmap, model_resize::filter::Axis, rgba::Pixel, scanlines};

// Separate scalar passes with a full intermediate. This oracle keeps the
// clipping, sample order and alpha correction independent of the row ring.
fn expected(input: &[Pixel], w: usize, x: &Axis, y: &Axis) -> Vec<Pixel> {
    let mut tmp = Vec::new();
    let mut output = Vec::new();
    let clip = |v: i32| (v >> 14).clamp(0, 255) as u8;
    for row in input.chunks_exact(w) {
        for k in &x.entries {
            let px: Pixel = std::array::from_fn(|c| {
                clip(
                    x.taps(k)
                        .iter()
                        .enumerate()
                        .map(|(i, &v)| i32::from(row[k.start + i][c]) * i32::from(v))
                        .sum(),
                )
            });
            tmp.push(px);
        }
    }
    let width = x.entries.len();
    for k in &y.entries {
        for col in 0..width {
            let mut px: Pixel = std::array::from_fn(|c| {
                clip(
                    y.taps(k)
                        .iter()
                        .enumerate()
                        .map(|(j, &v)| {
                            i32::from(tmp[(k.start + j) * width + col][c]) * i32::from(v)
                        })
                        .sum(),
                )
            });
            px[3] = *px.iter().max().unwrap();
            output.push(px);
        }
    }
    output
}

#[test]
fn filtered_alpha_and_rgb_match_when_clamped_at_each_pass() {
    if !is_x86_feature_detected!("avx2") {
        return;
    }
    for (w, h, dw, dh) in [
        (8, 1, 11, 5),
        (17, 23, 17, 23),
        (43, 31, 101, 78),
        (79, 55, 51, 27),
        (129, 43, 53, 39),
        (141, 41, 39, 13),
        (187, 51, 47, 13),
        (157, 37, 36, 29),
        (147, 93, 29, 17),
        (147, 91, 25, 18),
        (307, 93, 49, 23),
        (311, 93, 43, 17),
        (88, 72, 11, 9),
    ] {
        let x = Axis::for_layer(w, dw).unwrap();
        let y = Axis::for_layer(h, dh).unwrap();
        let src: Vec<Pixel> = (0..w * h)
            .map(|i| {
                let a = if i / w % 5 == 1 { 0 } else { (i * 151) as u8 };
                [(i ^ 31) as u8, (i * 193) as u8, (i / 7) as u8, a]
            })
            .collect();
        let mut bgra = vec![[0; 4]; src.len()];
        bitmap::premultiply(w, src.as_flattened(), bgra.as_flattened_mut()).unwrap();
        let mut out = vec![191; 4 * dw * dh + 2];
        assert_eq!(
            resize_layer(
                w,
                src.as_flattened(),
                &[dw as u32],
                &mut out[1..1 + dw * dh * 4]
            ),
            Some(1)
        );
        assert_eq!(
            &out[1..1 + dw * dh * 4],
            expected(&bgra, w, &x, &y).as_flattened()
        );
        assert_eq!((out[0], out[out.len() - 1]), (191, 191));
    }
}

#[test]
fn stream_matches_separate_decode_resize_and_paper_passes() {
    if !is_x86_feature_detected!("avx2") {
        return;
    }
    let (w, h) = (91, 67);
    let rgb: Vec<_> = (0..w * h)
        .map(|i| [(i * 67) as u8, (i * 173) as u8, (i / 5) as u8])
        .collect();
    let mut rows = vec![0; (3 * w + 1) * h];
    assert_eq!(
        scanlines::rgb_scanlines(w, rgb.as_flattened(), &mut rows),
        Some(1)
    );
    let bgra: Vec<_> = rgb.iter().map(|&[r, g, b]| [b, g, r, 255]).collect();
    for (dw, dh) in [(83, 73), (111, 107), (191, 333), (17, 12)] {
        let x = Axis::new(w, dw).unwrap();
        let y = Axis::new(h, dh).unwrap();
        let scaled = expected(&bgra, w, &x, &y);
        for shared in [0, 1] {
            let pitch = dw + 7;
            let layout = [2, 3, dw as u32, dh as u32, shared];
            let mut paper = [81, 7, 119, 255];
            let mut result = vec![199; pitch * (dh + 5) * 4];
            let mut reference = result.clone();
            let mut margin = paper;
            assert_eq!(
                bitmap::pad(
                    pitch,
                    scaled.as_flattened(),
                    &layout,
                    &mut paper,
                    &mut reference
                ),
                Some(1)
            );
            let spec = [2, 3, dw as u32, dh as u32, pitch as u32, shared];
            assert_eq!(
                fit_reference(w, &rows, &spec, &mut margin, &mut result),
                Some(1)
            );
            assert_eq!(paper, margin);
            assert_eq!(reference, result);
        }
    }
}

#[test]
fn malformed_inputs_and_overlimit_scales_leave_caller_buffers_untouched() {
    if !is_x86_feature_detected!("avx2") {
        return;
    }
    assert!(Axis::new(88, 11).is_none());
    assert!(Axis::for_layer(88, 11).is_some());
    assert!(Axis::for_layer(89, 11).is_none());
    let mut out = [193; 11 * 9 * 4];
    let mut margin = [7, 9, 11, 255];
    let mut rows = [0; (3 * 16 + 1) * 17];
    let valid = [1, 1, 9, 7, 11, 0];
    for spec in [
        [1, 1, 11, 7, 11, 0],
        [1, 1, 9, 9, 11, 0],
        [0, 0, 3, 7, 11, 0],
        [1, 1, 9, 7, 0, 0],
        [1, 1, 9, 7, 11, 2],
    ] {
        assert_eq!(fit_reference(16, &rows, &spec, &mut margin, &mut out), None);
    }
    assert_eq!(
        fit_reference(16, &rows[1..], &valid, &mut margin, &mut out),
        None
    );
    rows[49 * 16] = 5;
    assert_eq!(
        fit_reference(16, &rows, &valid, &mut margin, &mut out),
        None
    );
    assert_eq!(resize_layer(89, &[0; 89 * 7 * 4], &[11], &mut out), None);
    assert_eq!(resize_layer(12, &[0; 12 * 73 * 4], &[11], &mut out), None);
    assert_eq!(resize_layer(12, &[0; 127], &[11], &mut out), None);
    assert_eq!(resize_layer(12, &[0; 48], &[11, 1], &mut out), None);
    assert_eq!(resize_layer(12, &[0; 48], &[0], &mut out), None);
    assert_eq!(margin, [7, 9, 11, 255]);
    assert_eq!(out, [193; 11 * 9 * 4]);
}
