use super::{column, repeat, shade};

#[test]
fn every_available_donor_is_in_bounds_with_asymmetric_margins() {
    let page = [255; 64 * 64 * 4];
    for x in [0, 1, 2, 7, 18, 32] {
        for y in [0, 1, 2, 7, 18, 32] {
            let mut periods = [0; 5];
            let plan = [x, y, 32, 32];
            let result = repeat::periods(64, &page, &plan, &mut periods);
            let has_space = (2..=30).contains(&x) || (2..=30).contains(&y);
            assert_eq!(result, Some(usize::from(has_space)));
            for (mode, period) in periods.into_iter().enumerate() {
                if period == 0 {
                    continue;
                }
                let mut data = [17; 32 * 32];
                let mut pixels = vec![0; 3 * 32 * period as usize];
                let scan = [x, y, 32, 32, mode as u32, period];
                // White paper provides a valid donor but no lettering.
                assert_eq!(
                    repeat::patch(64, &page, &scan, &mut data, &mut pixels),
                    Some(0)
                );
            }
        }
    }
    let mut data = [17; 32 * 32];
    let mut pixels = [44; 3 * 32];
    for mode in [0, 1, 2, 3, 4, u32::MAX] {
        assert_eq!(
            repeat::patch(64, &page, &[0, 0, 32, 32, mode, 1], &mut data, &mut pixels),
            None
        );
    }
    assert!(data.iter().all(|&v| v == 17));
    assert!(pixels.iter().all(|&v| v == 44));
}

#[test]
fn projected_shade_reuses_distance_storage_without_changing_clearances() {
    const N: usize = 32 * 32;
    let gray: [u8; N] = std::array::from_fn(|i| 90 + (i / 32) as u8);
    let mut blocked = [0; N];
    blocked[0] = 1;
    let instance = [255; 9];
    let plan = [20, 30, 32, 32, 20, 30, 32, 32, 30, 40, 3, 3, 0, 1];
    let mut text = [255; N];
    let mut border = [255; N];
    let mut distance = [0.; N];
    let mut pixels = [0; 3 * N];
    let mut residual = [255; N];
    let plate = shade::Plate {
        text: &mut text,
        border: &mut border,
        distance: &mut distance,
        pixels: &mut pixels,
        residual: &mut residual,
    };
    assert_eq!(
        shade::measure(32, &gray, &blocked, &instance, &plan, plate),
        Some(1)
    );
    let reference = crate::masks::distances(&blocked, 32).unwrap();
    for (i, &value) in reference.iter().enumerate() {
        assert_eq!(border[i] < 3, value < 3.);
        assert_eq!(border[i] >= 4, value >= 4.);
        assert_eq!(residual[i], 0);
        assert_eq!(pixels[3 * i..3 * i + 3], [gray[i]; 3]);
    }
    assert_eq!(text.iter().copied().sum::<u8>(), 9);
    assert_eq!(distance[10 * 32 + 10], 0.);
    assert_eq!(distance[10 * 32 + 9], 1.);
}

#[test]
fn clipped_column_rejects_a_word_outside_its_frame_before_reading_or_writing() {
    let page = [255; 32 * 32 * 4];
    let mask = [1; 32 * 32];
    let mut out = [11; 24 * 24];
    let plan = [
        3, 4, 4, 24, 24, 2, 4, 18, 20, 0, 0, 32, 32, 0, 0, 32, 32, 0, 0, 32, 32,
    ];
    assert_eq!(
        column::repair(32, &page, (&mask, &mask, &mask), &plan, &[15.], &mut out),
        None
    );
    assert!(out.iter().all(|&v| v == 11));
}
