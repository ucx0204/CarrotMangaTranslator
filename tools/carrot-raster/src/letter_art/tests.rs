use super::{bands, columns, finish, marks, pigment, pressure, soften, speech, strokes};

#[test]
fn reject_partial_views_before_writing_into_existing_art() {
    let original = [43; 4 * 32 * 32];
    let mut art = original;
    assert_eq!(
        bands::title_plate(32, &[30, 2, 5, 5, 1, 1, 1, 2, 2, 2], &mut art),
        None
    );
    assert_eq!(
        pressure::title_crossbars(32, &[0, 0, 32, 33], &[0., 0.5], &mut art),
        None
    );
    assert_eq!(
        pressure::title_crossbars(32, &[0, 0, 32, 32], &[1.4, 0.5], &mut art),
        None
    );
    assert_eq!(
        columns::title_cell(32, &original, &[1.; 11], &[1.; 256], &[0], &mut art),
        None
    );
    assert_eq!(
        soften::column_shadow(32, &original, &[0.; 10], &mut art),
        None
    );
    assert_eq!(
        soften::title_light(32, &[255; 1024], &[0.; 32], &[f32::NAN; 32], &mut art),
        None
    );
    assert_eq!(finish::word_rim(32, &[f64::INFINITY, 0.], &mut art), None);
    assert_eq!(art, original);
}

#[test]
fn reject_unusable_detector_scratch_without_reclassifying_the_input() {
    let page = [255; 4 * 32 * 32];
    let mut values = [19.; 66];
    let mut spans = [0; 32];
    let frame = [0, 0, 32, 32, 1, 31, 31, 5, 5];
    assert_eq!(
        speech::speech_space(32, &page, &page, &frame, &mut values, &mut spans),
        None
    );
    assert_eq!(
        marks::motion_marks(32, &page, &page, &[0.; 32], &mut values, &mut spans),
        None
    );
    assert_eq!(
        finish::whole_pen(32, &page, &page, &[1., 1.], &mut values),
        None
    );
    assert_eq!(
        strokes::title_tracks(32, &page, &page, &[0, 0], &mut values),
        None
    );
    assert_eq!(
        strokes::title_lines(32, &[32, 1, 30], &[1., f64::NAN, 2.], &mut values),
        None
    );
    assert_eq!(values, [19.; 66]);
}

#[test]
fn rejected_pressure_and_unmeasurable_ink_preserve_their_destinations() {
    let mut mask = [255; 32 * 32];
    let mut prior = [1.];
    assert_eq!(
        pressure::ease_weight(32, &[32., 32., 0.], &mut mask, &mut prior),
        Some(0)
    );
    assert_eq!(prior, [1.]);
    assert_eq!(
        pressure::title_spread(32, &[0; 1024], &[1., 1., 0., 1., 2.], &mut mask),
        None
    );
    assert_eq!(mask, [255; 32 * 32]);
    let paper = [255; 4 * 32 * 32];
    let mut ink = [7, 2, 1];
    assert_eq!(
        pigment::pale_pigment(32, &paper, &paper, &[0., 0., 32., 32., 0.], &mut ink),
        Some(0)
    );
    assert_eq!(ink, [7, 2, 1]);
}
