//! Compute the two independent analyses of a raw SigLIP crop without
//! copying it to an intermediate RGB buffer. The color mask selects the
//! glyph view. The grayscale morphology remains a separate audit.
use super::font_support::sample_gray;
use crate::{
    Rect,
    components::plane,
    font_ink::{Grayscale, MAX_CROP, measure_gray},
    font_view::{neutral_foreground, window_foreground},
};

/// Nine morphology values in the existing font_morphology order, followed
/// by local [left, top, right, bottom] bounds of the color foreground.
/// Zero denotes an empty crop. None requests the portable recipe.
pub fn font_measure(
    width: usize,
    page: &[u8],
    frame: &[u32],
    mask: &mut [u8],
    report: &mut [f64],
) -> Option<usize> {
    let rect = Rect::read(frame)?;
    let line = width.checked_mul(4)?;
    if frame.len() != 4
        || line == 0
        || !page.len().is_multiple_of(line)
        || !rect.inside(width, page.len() / line)
        || rect.pixels()? > MAX_CROP
        || mask.len() != rect.pixels()?
        || report.len() != 13
    {
        return None;
    }
    let source = page.as_chunks::<4>().0;
    let start = rect.y * width + rect.x;
    let mut gray = plane(mask.len())?;
    let (neutral, levels) = sample_gray(source, width, rect, Grayscale::OpenCv, &mut gray);
    let bounds = if neutral {
        let bbox = neutral_foreground(&mut gray, &levels, rect.w, mask)?;
        if bbox.is_some() {
            // Recover the single channel after the component scan used it
            // as scratch. No second byte plane is needed on neutral pages.
            for (y, line) in rect.rows().zip(gray.chunks_exact_mut(rect.w)) {
                let base = y * width + rect.x;
                for (value, p) in line.iter_mut().zip(&source[base..]) {
                    *value = p[1];
                }
            }
        }
        bbox
    } else {
        window_foreground(&source[start..], width, rect.w, rect.h, mask)?
    };
    let Some(bounds) = bounds else { return Some(0) };
    let state = crate::font_ink::classify(&levels, gray.len());
    let measurements = measure_gray(&gray, rect.w, state)?;
    report[..9].copy_from_slice(&measurements);
    let edges = [bounds.left, bounds.top, bounds.right, bounds.bottom];
    report[9..].copy_from_slice(&edges.map(|x| x as f64));
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        crops::bgra, font_ink::font_morphology, font_view::font_foreground, windows::mask_bounds,
    };

    #[test]
    fn neutral_crops_match_colour_distances_and_morphology_with_fractional_borders() {
        for width in [5, 16, 27, 32, 63, 101] {
            let stride = width + 7;
            let height = 19;
            let frame = [3, 2, width as u32, height as u32];
            let mut mask = vec![77; width * height];
            let mut expected = mask.clone();
            let mut report = [0.; 13];
            let mut rgb = vec![0; mask.len() * 3];
            let mut page = vec![29; stride * 4 * (height + 4)];
            for base in [0u8, 15, 96, 127, 224, 254] {
                for half in [false, true] {
                    let mut edge = 0;
                    for j in 0..height {
                        for i in 0..width {
                            let index = (j + 2) * stride + i + 3;
                            let v = if i == 0 || j == 0 || i + 1 == width || j + 1 == height {
                                edge += 1;
                                base + u8::from(half && edge % 2 == 0)
                            } else if i % 7 < 3 && j % 4 != 0 {
                                (index * 211) as u8
                            } else {
                                base
                            };
                            page[index * 4..index * 4 + 4].copy_from_slice(&[v, v, v, index as u8]);
                        }
                    }
                    assert_eq!(bgra(stride, &page, &frame, &mut rgb), Some(1));
                    mask.fill(77);
                    expected.fill(77);
                    let result = font_foreground(&rgb, width, &mut expected).unwrap();
                    assert_eq!(
                        font_measure(stride, &page, &frame, &mut mask, &mut report),
                        Some(usize::from(result))
                    );
                    assert_eq!(mask, expected);
                    if result {
                        assert_eq!(report[..9], font_morphology(&rgb, width).unwrap());
                    }
                }
            }
        }
    }

    #[test]
    fn strided_color_mask_and_grayscale_report_equal_the_two_contiguous_passes() {
        let width = 41;
        let mut page = vec![0; width * 57 * 4];
        let frame = [4, 6, 33, 43];
        let mut source = vec![0; 33 * 43 * 3];
        let mut selected = vec![0; 33 * 43];
        let mut mask = vec![2; 33 * 43];
        let mut report = [f64::NAN; 13];
        for dark in [false, true] {
            for (i, pixel) in page.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let x = i % width;
                let y = i / width;
                let stroke =
                    (9..35).contains(&y) && ((15..19).contains(&x) || (22..27).contains(&x));
                *pixel = if stroke == dark {
                    [30, 13, 7, i as u8]
                } else {
                    [213, 221, 241, i as u8]
                };
            }
            assert_eq!(bgra(width, &page, &frame, &mut source), Some(3));
            assert_eq!(font_foreground(&source, 33, &mut selected), Some(true));
            let features = font_morphology(&source, 33).unwrap();
            let bounds = mask_bounds(
                &selected,
                33,
                Rect {
                    x: 0,
                    y: 0,
                    w: 33,
                    h: 43,
                },
            )
            .unwrap()
            .unwrap();
            assert_eq!(
                font_measure(width, &page, &frame, &mut mask, &mut report),
                Some(1)
            );
            assert_eq!(mask, selected);
            assert_eq!(report[..9], features);
            assert_eq!(
                report[9..],
                [bounds.x, bounds.y, bounds.x + bounds.w, bounds.y + bounds.h].map(|v| v as f64)
            );
        }
    }

    #[test]
    fn blank_input_declines_locally_and_ambiguous_half_steps_defer_to_the_host() {
        let mut page = [127; 64];
        let frame = [0, 0, 4, 4];
        let mut mask = [77; 16];
        let mut report = [9.; 13];
        assert_eq!(
            font_measure(4, &page, &frame, &mut mask, &mut report),
            Some(0)
        );
        page[32..].fill(128);
        page[4 * 5 + 2] = 125;
        assert_eq!(font_measure(4, &page, &frame, &mut mask, &mut report), None);
        assert_eq!(
            font_measure(4, &page, &[1, 0, 4, 4], &mut mask, &mut report),
            None
        );
        assert_eq!(
            font_measure(4, &page, &frame, &mut mask, &mut report[..9]),
            None
        );
        assert_eq!(mask, [77; 16]);
        assert_eq!(report, [9.; 13]);
    }
}
