use super::*;

const STRIDE: usize = 112;
const WIDTH: usize = 74;
const HEIGHT: usize = 56;
const AREA: usize = WIDTH * HEIGHT;

fn source(x: usize, y: usize) -> Vec<u8> {
    let mut page = vec![255; 4 * STRIDE * 80];
    for left in [16, 32, 49] {
        for row in 18..34 {
            for col in left..left + 4 {
                let i = 4 * ((y + row) * STRIDE + x + col);
                page[i..i + 3].fill(17);
            }
        }
    }
    page
}

#[test]
fn workflow_print_validates_the_borrowed_planes_before_filling_a_palette() {
    let layout = [11, 9, 74, 56, 21, 17, 48, 40, 11, 9, 74, 56];
    let page = source(11, 9);
    let gray: Vec<_> = (0..AREA)
        .map(|i| page[4 * ((9 + i / WIDTH) * STRIDE + 11 + i % WIDTH)])
        .collect();
    let marked = [1; AREA];
    let limit = [255; AREA];
    let mut ink = [73; AREA];
    let mut data = [73; AREA];
    let mut palette = [73; WIDTH * 3];
    let mut read = |layout: &[u32], owner: &[u8], samples: &[u8], out: &mut [u8]| {
        workflow::workflow_print(
            STRIDE,
            &page,
            (samples, &marked, owner),
            layout,
            &[20., 0.],
            (&mut ink, &mut data, out),
        )
    };
    assert_eq!(read(&layout, &limit, &gray, &mut palette[1..]), None);
    assert_eq!(read(&layout, &limit[1..], &gray, &mut palette), None);
    assert_eq!(read(&layout, &limit, &gray[1..], &mut palette), None);
    assert_eq!(read(&layout[1..], &limit, &gray, &mut palette), None);
    assert_eq!(read(&layout[..8], &limit, &gray, &mut palette), None);
    assert_eq!(palette, [73; WIDTH * 3]);
    assert_eq!(read(&layout, &limit, &gray, &mut palette), Some(3));
    assert_eq!(&palette[..3], &[255; 3]);
    assert_eq!(ink.iter().filter(|&&v| v == 1).count(), 3 * 4 * 16);
    assert!(data.iter().all(|&v| v <= 1));
    assert_eq!(data[15 * WIDTH + 16], 1);
    assert_eq!(data[0], 0);
}

#[test]
fn workflow_rim_and_prefix_validate_the_registered_word_and_edges() {
    let n = 56 * 74;
    let layout = [9, 6, 56, 74, 16, 12, 30, 58, 10, 7, 11, 9, 10, 7, 11, 9];
    let mark = vec![1; n];
    let gray = vec![255; n];
    let owner = vec![1; 11 * 9];
    let mut out = vec![55; n];
    let rim = |plan: &[u32], limit: &[u8], out: &mut [u8]| {
        workflow::rim::workflow_rim(100, &gray, &mark, (limit, &owner), plan, &[18.], out)
    };
    assert_eq!(rim(&layout, &owner, &mut out[1..]), None);
    assert_eq!(rim(&layout, &owner[1..], &mut out), None);
    assert_eq!(rim(&layout[..15], &owner, &mut out), None);
    let prefix = |plan: &[u32], ink: &[u8], out: &mut [u8]| {
        workflow::prefix::workflow_prefix(100, &gray, &mark, ink, plan, &[18.], out)
    };
    assert_eq!(prefix(&layout, &mark, &mut out), None);
    assert_eq!(prefix(&layout[..8], &mark[1..], &mut out), None);
    assert_eq!(prefix(&layout[..8], &mark, &mut out[1..]), None);
    assert!(out.iter().all(|&v| v == 55));
    assert_eq!(rim(&layout, &owner, &mut out), Some(0));
    assert_eq!(prefix(&layout[..8], &mark, &mut out), Some(0));
}

#[test]
fn ringing_reports_ordered_offsets_or_declines_a_short_list() {
    let layout = [11, 9, 74, 56, 10, 8, 48, 40];
    let mut page = vec![255; 4 * STRIDE * 80];
    let mut ink = [0; AREA];
    let mut data = [0; AREA];
    let mut sites = [0; 2];
    for (x, y) in [(28, 16), (43, 24)] {
        let faint = 4 * ((y + 9) * STRIDE + x + 11);
        page[faint..faint + 3].fill(239);
        page[faint - 16..faint - 13].fill(33);
        ink[y * WIDTH + x - 4] = 1;
    }
    let read = |mask: &[u8], output: &mut [u32]| {
        ringing_sites(STRIDE, &page, &ink, &[255; 3], mask, &layout, output)
    };
    assert_eq!(read(&data[1..], &mut sites), None);
    assert_eq!(read(&data, &mut sites[..1]), None);
    assert_eq!(read(&data, &mut sites), Some(2));
    assert_eq!(sites, [(16 * WIDTH + 28) as u32, (24 * WIDTH + 43) as u32]);
    data[sites[0] as usize] = 2;
    assert_eq!(read(&data, &mut sites), Some(1));
    assert_eq!(sites[0], sites[1]);
}

#[test]
fn a_single_white_column_cannot_complete_a_title() {
    let mut page = vec![0; 4 * 210 * 230];
    let layout = [23, 8, 162, 208, 48, 30, 102, 161, 39, 28, 125, 171];
    let instance = vec![1; 125 * 171];
    let mut output = vec![4; 162 * 208];
    let read = |bitmap: &[u8], mask: &[u8], out: &mut [u8]| {
        lettering::column_reading(210, bitmap, mask, &layout, out)
    };
    assert_eq!(read(&page, &instance[1..], &mut output), None);
    assert_eq!(read(&page[1..], &instance, &mut output), None);
    assert_eq!(read(&page, &instance, &mut output[1..]), None);
    assert!(output.iter().all(|&v| v == 4));
    for left in [51, 114] {
        for y in 34..183 {
            for x in left..left + 29 {
                let inside = (left + 5..left + 21).contains(&x) && (y - 34) % 19 >= 9;
                if !inside {
                    let i = 4 * (y * 210 + x);
                    page[i..i + 3].fill(226);
                }
            }
        }
        assert_eq!(
            read(&page, &instance, &mut output),
            Some(usize::from(left == 114))
        );
    }
}

#[test]
fn caption_frame_uses_the_original_detector_origin_in_both_planes() {
    let (stride, width, height) = (187, 139, 202);
    let bounds = Rect {
        x: 13,
        y: 9,
        w: width,
        h: height,
    };
    let instance = Rect {
        x: 26,
        y: 3,
        w: 108,
        h: 217,
    };
    let layout = [13, 9, 139, 202, 26, 3, 108, 217];
    let mut mask = vec![0; instance.pixels().unwrap()];
    for y in (25..180).step_by(17) {
        for x in [40, 91] {
            for row in y..y + 8 {
                let left = (row - instance.y) * instance.w + x - instance.x;
                mask[left..left + 6].fill(255);
            }
        }
    }
    // Detector ink above the clipped frame must not affect its bands.
    mask[..instance.w].fill(1);
    let mut aligned = vec![0; width * height];
    assert!(crate::project_mask(&mask, instance, bounds, &mut aligned));
    let distance = crate::masks::distances(&aligned, width).unwrap();
    let mut page = vec![0; 4 * stride * 226];
    for (i, &d) in distance.iter().enumerate() {
        let p = 4 * bounds.index(i, stride);
        let gray = if d == 0. {
            12
        } else if d < 4.1 {
            251
        } else {
            184
        };
        page[p..p + 4].copy_from_slice(&[gray - 4, gray, gray + 2, (i % 255) as u8]);
    }
    let mut data = vec![0; width * height];
    let mut limit = vec![0; width * height];
    assert_eq!(
        lettering::caption_reading(stride, &page, &mask, &layout, &mut data, Some(&mut limit)),
        Some(1)
    );
    for (i, &d) in distance.iter().enumerate() {
        assert_eq!(data[i], u8::from(f64::from(d) <= 4.8));
        assert_eq!(limit[i], u8::from(f64::from(d) <= 6.8));
    }
    assert_eq!(
        lettering::caption_reading(
            stride,
            &page,
            &mask,
            &layout,
            &mut data,
            Some(&mut limit[1..])
        ),
        None
    );
    assert_eq!(
        lettering::caption_reading(stride, &page, &mask[1..], &layout, &mut data, None),
        None
    );
}

#[test]
fn registered_readings_reject_partial_masks_and_malformed_reserves_before_scanning() {
    let page = source(8, 3);
    let mask = vec![1; AREA];
    let mut data = vec![17; AREA];
    let mut bounds = [7; 4];
    let layout = [8, 3, 74, 56, 8, 3, 74, 56, 8, 3, 74, 56, 8, 3, 74, 56];
    for i in 0..3 {
        let mut planes = [mask.as_slice(); 3];
        planes[i] = &mask[1..];
        assert_eq!(
            decorated::decorated_reading(
                STRIDE,
                &page,
                (planes[0], planes[1], planes[2]),
                &layout,
                &[20., 3., 1.],
                &mut data,
                &mut bounds,
            ),
            None
        );
        if i < 2 {
            assert_eq!(
                detached::detached_reading(
                    STRIDE,
                    &page,
                    planes[0],
                    planes[1],
                    &layout,
                    &[20., 0.],
                    &mut data,
                ),
                None
            );
        }
    }
    for options in [
        &[20., 0., 1.][..],
        &[20., 0., 0., 1., f64::NAN, 3.],
        &[12., 2.],
    ] {
        assert_eq!(
            detached::detached_reading(STRIDE, &page, &mask, &mask, &layout, options, &mut data,),
            None
        );
    }
    assert_eq!(bounds, [7; 4]);
    assert_eq!(data, vec![17; AREA]);
}

#[test]
fn dotted_column_requires_matching_ocr_and_ownership_layouts_before_using_outputs() {
    let page = source(8, 3);
    let ink = vec![1; AREA];
    let mut data = vec![11; AREA];
    let mut pixels = vec![13; 3 * AREA];
    let layout = [
        8, 3, 74, 56, 19, 11, 50, 40, 8, 3, 74, 56, 8, 3, 74, 56, 8, 3, 74, 56,
    ];
    for i in 0..4 {
        let mut planes = [ink.as_slice(); 4];
        planes[i] = &ink[..AREA - 1];
        assert_eq!(
            dots::dotted_reading(
                STRIDE,
                &page,
                (planes[0], planes[1], planes[2], planes[3]),
                &layout,
                &[1.; 14],
                (&mut data, &mut pixels)
            ),
            None
        );
    }
    assert_eq!(data, vec![11; AREA]);
    assert_eq!(pixels, vec![13; 3 * AREA]);
}

#[test]
fn clipped_reading_is_stable_at_every_jpeg_cell_offset() {
    let mut mask = vec![0; AREA];
    let mut tint = [0; 3];
    for x in 8..16 {
        for y in 3..11 {
            let mut page = source(x, y);
            let mut owner = vec![1; AREA];
            let x = x as u32;
            let y = y as u32;
            let layout = [x, y, 74, 56, x + 11, y + 8, 50, 40, x, y, 74, 56];
            let halo = 4 * ((y as usize + 18) * STRIDE + x as usize + 15);
            page[halo..halo + 3].fill(219);
            owner[18 * WIDTH + 15] = 0;
            mask.fill(77);
            assert_eq!(
                flat_reading(STRIDE, &page, &owner, &layout, &mut mask, &mut tint),
                Some(1)
            );
            assert_eq!(tint, [255; 3]);
            assert_eq!(mask[18 * WIDTH + 15], 0);
            assert_eq!(mask.iter().filter(|&&b| b != 0).count(), 192);
            page[halo..halo + 3].fill(218);
            assert_eq!(
                flat_reading(STRIDE, &page, &owner, &layout, &mut mask, &mut tint),
                Some(2)
            );
            // A second, incompatible edge later in the same scan makes
            // the whole surface ineligible before a split-glyph veto.
            let edge = 4 * ((y as usize + 33) * STRIDE + x as usize + 54);
            page[edge..edge + 3].fill(196);
            assert_eq!(
                flat_reading(STRIDE, &page, &owner, &layout, &mut mask, &mut tint),
                Some(0)
            );
        }
    }
}

#[test]
fn malformed_layouts_and_incomplete_banks_do_not_touch_review_outputs() {
    let page = source(8, 3);
    let layout = [8, 3, 74, 56, 11, 8, 50, 40];
    let mut banks = vec![0; 7 * (WIDTH + HEIGHT)];
    assert_eq!(
        gradient_banks(STRIDE, &page, &layout[1..], &mut banks),
        None
    );
    assert_eq!(gradient_banks(0, &page, &layout, &mut banks), None);
    assert_eq!(
        gradient_banks(STRIDE, &page[1..], &layout, &mut banks),
        None
    );
    assert_eq!(
        gradient_banks(STRIDE, &page, &layout, &mut banks[1..]),
        None
    );
    assert_eq!(gradient_banks(STRIDE, &page, &layout, &mut banks), Some(1));
    let mut ink = vec![7; AREA];
    let mut data = ink.clone();
    let mut pixels = vec![7; 3 * AREA];
    let mut residual = ink.clone();
    let mut stats = [7.; 2];
    let mut review = |model: &[u8]| {
        gradient_reading(
            STRIDE,
            &page,
            &layout,
            model,
            GradientReview {
                pixels: &mut pixels,
                residual: &mut residual,
                ink: &mut ink,
                data: &mut data,
                stats: &mut stats,
            },
        )
    };
    assert_eq!(review(&banks[1..]), None);
    banks[0] = 2;
    assert_eq!(review(&banks), None);
    banks.fill(0);
    assert_eq!(review(&banks), Some(0));
    assert_eq!(stats, [7.; 2]);
    assert!(
        pixels
            .iter()
            .chain(&residual)
            .chain(&ink)
            .chain(&data)
            .all(|&v| v == 7)
    );
}
