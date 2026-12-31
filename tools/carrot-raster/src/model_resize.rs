//! Crop, resize and swap opaque RGB24 model output directly into BGRA.
//! For a reference, do the reverse and repeat the nearest edge inside
//! the padded model frame. There is no full-size intermediate image.

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
mod color;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
pub(crate) mod filter;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
mod gray;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
pub(crate) mod lanes;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
mod stream;

/// The five geometry words are the crop (x, y, width, height) and the
/// output row width. The sixth word is the number of destination channels.
/// Crop in the model frame before decoding or pad after encoding. Other
/// targets retain their host resizer until its rounding has been verified.
pub fn resize_model_frame(
    width: usize,
    source: &[u8],
    plan: &[u32],
    output: &mut [u8],
) -> Option<usize> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    if is_x86_feature_detected!("avx2") {
        return stream::resize(width, source, plan, output);
    }
    let _ = (width, source, plan, output);
    Some(0)
}

#[cfg(test)]
mod tests {
    use super::resize_model_frame;

    #[test]
    fn invalid_shapes_and_alpha_do_not_touch_the_destination() {
        let mut src = [255u8; 11 * 7 * 4];
        let mut dst = [57u8; 9 * 7 * 3];
        let mut check = |width, bytes: &[u8], plan: &[u32]| {
            assert_ne!(resize_model_frame(width, bytes, plan, &mut dst), Some(1));
            assert_eq!(dst, [57; 9 * 7 * 3]);
        };
        for plan in [
            [0, 0, 9, 7, 9, 0],
            [0, 0, 9, 7, 9, 2],
            [0, 0, 9, 7, 0, 3],
            [0, 0, 9, 7, u32::MAX, 3],
            [0, 0, 9, 7, 16, 3],
            [0, 1, 9, 7, 9, 3],
            [1, 0, 9, 7, 9, 3],
            [0, 0, 8, 7, 9, 3],
            [0, 0, 9, 1, 9, 3],
            [0, 0, 9, 7, 9, 4],
        ] {
            check(11, &src, &plan);
        }
        let plan = [0, 0, 9, 7, 9, 3];
        check(0, &src, &plan);
        check(11, &src[1..], &plan);
        check(11, &src, &plan[..5]);
        *src.last_mut().unwrap() = 254;
        check(11, &src, &plan);
    }

    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    #[test]
    fn exact_clamped_sums_for_opaque_rows_and_unaligned_rgb_crops() {
        use super::filter::Axis;
        if !is_x86_feature_detected!("avx2") {
            return;
        }
        for (w, h, dx, dy) in [
            (8, 1, 13, 4),
            (19, 27, 15, 5),
            (39, 36, 37, 6),
            (12, 37, 12, 64),
            (65, 127, 117, 39),
            (41, 260, 32, 141),
        ] {
            let pixels: Vec<u8> = (0..w * h * 3)
                .map(|i| ((i * 73) ^ (i >> 2)) as u8)
                .collect();
            let mut input = vec![83u8; 4 * w * h + 1];
            let bgra = &mut input[1..];
            for (in_px, &[r, g, b]) in bgra
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(pixels.as_chunks::<3>().0)
            {
                *in_px = [b, g, r, 255];
            }
            let mut rgb = vec![31u8; (w + 6) * (h + 3) * 3];
            for (j, row) in pixels.chunks_exact(w * 3).enumerate() {
                let first = ((j + 2) * (w + 6) + 3) * 3;
                rgb[first..first + row.len()].copy_from_slice(row);
            }
            let mut image = vec![0u8; dx * dy * 4];
            let mut tensor = vec![0u8; 3 * (dx + 3) * (dy + 3)];
            let target = [1, 2, dx as u32, dy as u32, dx as u32 + 3, 3];
            assert_eq!(resize_model_frame(w, bgra, &target, &mut tensor), Some(1));
            let plan = [3, 2, w as u32, h as u32, dx as u32, 4];
            assert_eq!(resize_model_frame(w + 6, &rgb, &plan, &mut image), Some(1));
            let x = Axis::new(w, dx).unwrap();
            let y = Axis::new(h, dy).unwrap();
            let clamp = |value: i32| (value >> 14).clamp(0, 255);
            for (j, row) in y.entries.iter().enumerate() {
                for (i, col) in x.entries.iter().enumerate() {
                    let mut expected = [255u8; 4];
                    for (c, channel) in expected[..3].iter_mut().enumerate() {
                        let mut total = 0;
                        for (v, &wy) in y.taps(row).iter().enumerate() {
                            let at = (row.start + v) * w + col.start;
                            let mut sum = 0;
                            for (u, &wx) in x.taps(col).iter().enumerate() {
                                sum += i32::from(pixels[(at + u) * 3 + 2 - c]) * i32::from(wx);
                            }
                            total += clamp(sum) * i32::from(wy);
                        }
                        *channel = clamp(total) as u8;
                    }
                    let at = (j * dx + i) * 4;
                    assert_eq!(image[at..at + 4], expected);
                }
            }
            for (i, px) in tensor.as_chunks::<3>().0.iter().enumerate() {
                let u = (i % (dx + 3)).saturating_sub(1).min(dx - 1);
                let v = (i / (dx + 3)).saturating_sub(2).min(dy - 1);
                let p = (v * dx + u) * 4;
                assert_eq!(*px, [image[p + 2], image[p + 1], image[p]]);
            }
        }
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    #[test]
    fn neutral_references_match_each_colour_lane_with_and_without_padding() {
        if !is_x86_feature_detected!("avx2") {
            return;
        }
        for (w, dx) in [
            (15, 31),
            (16, 16),
            (17, 32),
            (21, 16),
            (23, 19),
            (37, 53),
            (69, 57),
            (319, 466),
            (288, 352),
            (400, 512),
            (111, 185),
            (343, 495),
        ] {
            let h = 37;
            let dy = 14;
            let mut src: Vec<_> = (0..w * h)
                .flat_map(|i| {
                    let v = ((i * 173) ^ (i >> 1)) as u8;
                    [v, v, v, 255]
                })
                .collect();
            let last = src.len() - 4;
            // Force the colour path by tinting only blue. Its green lane
            // is independent, including clamping after each filter pass.
            src[last] ^= 1;
            let frame = [0, 0, dx as u32, dy as u32, dx as u32, 3];
            let mut tinted = vec![0; dx * dy * 3];
            assert_eq!(resize_model_frame(w, &src, &frame, &mut tinted), Some(1));
            let gray = [0, 0, dx as u32, dy as u32, dx as u32, 1];
            let mut plane = vec![47; dx * dy];
            assert_eq!(resize_model_frame(w, &src, &gray, &mut plane), Some(0));
            assert!(plane.iter().all(|&v| v == 47));
            src[last] ^= 1;
            assert_eq!(resize_model_frame(w, &src, &gray, &mut plane), Some(1));
            for (&v, px) in plane.iter().zip(tinted.as_chunks::<3>().0) {
                assert_eq!(v, px[1]);
            }
            for channels in [1, 3] {
                let padded = [4, 1, dx as u32, dy as u32, dx as u32 + 5, channels as u32];
                let mut image = vec![0; (dx + 5) * (dy + 3) * channels];
                assert_eq!(resize_model_frame(w, &src, &padded, &mut image), Some(1));
                for (i, px) in image.chunks_exact(channels).enumerate() {
                    let x = (i % (dx + 5)).saturating_sub(4).min(dx - 1);
                    let y = (i / (dx + 5)).saturating_sub(1).min(dy - 1);
                    assert!(px.iter().all(|&v| v == plane[y * dx + x]));
                }
            }
        }
    }
}
