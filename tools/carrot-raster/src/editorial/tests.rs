use super::*;

#[test]
fn clipped_patches_reuse_exact_rank_order_for_each_orientation() {
    for (width, height) in [(1, 1), (11, 11), (31, 74), (67, 13), (1, 42), (52, 2)] {
        let mask: Vec<_> = (0..width * height)
            .map(|i| if (i * 17 + 3) % 29 < 9 { 255 } else { 0 })
            .collect();
        let crop = Crop::new(width, &mask).unwrap();
        let mut ord: Vec<_> = mask
            .iter()
            .enumerate()
            .filter(|&(_, &v)| v != 0)
            .map(|(i, _)| (i % width, i / width))
            .collect();
        if width > height {
            ord.sort_unstable();
        }
        for (i, pair) in ord.iter().enumerate() {
            assert_eq!(crop.anchor(i), Some(*pair));
        }
        assert_eq!(crop.anchor(ord.len()), None);
        let mut boxes = vec![0; HEADER + 500 * RECORD];
        let n = regions(width, &mask, &mask, &[4], &mut boxes, &mut [0.; 4]).unwrap();
        assert!(n >= boxes[24] as usize);
        assert!(
            boxes[..24]
                .as_chunks::<4>()
                .0
                .iter()
                .all(|&[x, y, xx, yy]| x < xx
                    && y < yy
                    && xx <= width as u32
                    && yy <= height as u32)
        );
    }
}

#[test]
fn empty_ink_centers_windows_and_preserves_both_quantile_endpoints() {
    let mask = vec![0; 100 * 10];
    let gray: Vec<_> = (0..1000).map(|i| (i / 10) as u8).collect();
    let mut boxes = [u32::MAX; HEADER];
    let mut levels = [0.; 4];
    assert_eq!(
        regions(100, &mask, &gray, &[100], &mut boxes, &mut levels),
        Some(0)
    );
    assert_eq!(boxes[..4], [46, 1, 55, 10]);
    assert_eq!(boxes[20..], [42, 0, 59, 10, 0]);
    for (&got, expected) in levels.iter().zip([1.98, 2.97, 89.1, 91.08]) {
        assert!((got - expected).abs() < 1e-12);
    }
}

#[test]
fn decline_invalid_buffers_and_oversize_crops() {
    let mask = [0; 80];
    let mut levels = [0.; 4];
    let mut boxes = [0; HEADER];
    assert!(regions(9, &mask, &mask, &[1], &mut boxes, &mut levels).is_none());
    assert!(regions(10, &mask, &mask[..79], &[1], &mut boxes, &mut levels).is_none());
    assert!(regions(10, &mask, &mask, &[0], &mut boxes, &mut levels).is_none());
    assert!(regions(10, &mask, &mask, &[1], &mut boxes[..24], &mut levels).is_none());
    assert!(regions(10, &mask, &mask, &[1], &mut boxes, &mut levels[..3]).is_none());
    assert!(Crop::new(1, &[0; 8193]).is_none());
    assert!(Crop::new(8193, &[0; 8193]).is_none());
    let mask: Vec<_> = (0..80).map(|i| u8::from(i % 3 == 0)).collect();
    assert!(regions(10, &mask, &mask, &[1], &mut boxes, &mut levels).is_none());
}

#[test]
fn impressions_read_vertical_right_to_left_and_horizontal_top_to_bottom() {
    // Two strips with an ink valley between square cells. In the other
    // direction each strip spans two rows. Row and column order differ.
    let mut mask = [0; 24 * 24];
    for y in 0..24 {
        for x in 0..24 {
            if (2..12).contains(&(x % 12)) && (2..12).contains(&(y % 12)) {
                mask[y * 24 + x] = 255;
            }
        }
    }
    let mut boxes = [0; 32];
    let mut costs = [0.; 2];
    assert_eq!(
        impressions(24, &mask, &[4], &mut boxes, &mut costs),
        Some(3)
    );
    assert_eq!(
        boxes[..16],
        [14, 2, 24, 13, 14, 13, 24, 24, 2, 2, 12, 13, 2, 13, 12, 24]
    );
    assert_eq!(
        boxes[16..],
        [2, 2, 13, 12, 13, 2, 24, 12, 2, 14, 13, 24, 13, 14, 24, 24]
    );
    assert_eq!(costs[0], costs[1]);
    assert!(costs[0] > 0. && costs[0] < 0.1);
    assert_eq!(
        impressions(24, &[0; 24 * 24], &[4], &mut boxes, &mut costs),
        Some(0)
    );
    assert_eq!(impressions(24, &mask, &[181], &mut boxes, &mut costs), None);
    assert_eq!(impressions(24, &mask, &[3], &mut boxes, &mut costs), None);
}

#[test]
fn float32_distance_percentiles_round_the_difference_before_interpolation() {
    let endpoints = [0.03333333f32, 0.74333334];
    let delta = endpoints[1] - endpoints[0];
    assert_ne!(
        f64::from(delta),
        f64::from(endpoints[1]) - f64::from(endpoints[0])
    );
    for q in [0.2, 0.85] {
        let expect = if q < 0.5 {
            f64::from(endpoints[0]) + f64::from(delta) * q
        } else {
            f64::from(endpoints[1]) - f64::from(delta) * (1. - q)
        };
        assert_eq!(linear(2, q, |i| endpoints[i]), expect);
    }
}

#[test]
fn stroke_measurements_keep_scanline_order_and_shared_erosion_radii() {
    let mut mask = [0; 12 * 8];
    let mut dist = [0.; 16 * 12];
    for y in 1..7 {
        for x in 2..6 {
            mask[y * 12 + x] = 255;
            dist[(y + 2) * 16 + x + 2] = 1.;
        }
    }
    let mut out = [0.; 20];
    assert_eq!(strokes(12, &mask, &mask, &dist, &mut out), Some(20));
    assert_eq!(out[0], 0.25);
    assert_eq!(out[3..5], [4. / 12., 6. / 8.]);
    assert_eq!(out[10], 1.);
    assert_eq!(out[11..14], [4. / 12.; 3]);
    assert_eq!(out[14..17], [0.; 3]);
    assert_eq!(out[17..], [8. / 24.; 3]);
    assert_eq!(strokes(12, &mask, &mask, &dist[..160], &mut out), None);
    assert_eq!(strokes(12, &mask, &[0; 96], &dist, &mut out), Some(0));
    dist[34] = f32::NAN;
    assert_eq!(strokes(12, &mask, &mask, &dist, &mut out), None);
}
