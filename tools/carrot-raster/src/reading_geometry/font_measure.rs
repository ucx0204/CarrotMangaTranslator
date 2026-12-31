//! Compute the two independent analyses of a raw SigLIP crop without
//! copying it to an intermediate RGB buffer. The color mask selects the
//! glyph view. The grayscale morphology remains a separate audit.
use super::font_support::read_gray;
use crate::{
    Rect,
    components::plane,
    font_ink::{Grayscale, MAX_CROP, measure_gray},
    font_view::window_foreground,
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
    let Some(bounds) = window_foreground(&source[start..], width, rect.w, rect.h, mask)? else {
        return Some(0);
    };
    let mut gray = plane(mask.len())?;
    let state = read_gray(source, width, rect, Grayscale::OpenCv, &mut gray);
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
