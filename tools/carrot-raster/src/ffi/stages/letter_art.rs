//! ABI 11 letter art operations.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_speech_space, crate::letter_art::speech::speech_space,
    [src:u8 / src_len, clean:u8 / clean_len, layout:u32 / layout_len],
    [limits:f64 / limits_len, spans:u32 / spans_len]);
stage!(carrot_whole_pen, crate::letter_art::finish::whole_pen,
    [src:u8 / src_len, clean:u8 / clean_len, settings:f64 / settings_len], [result:f64 / result_len]);
stage!(carrot_word_rim, crate::letter_art::finish::word_rim,
    [settings:f64 / settings_len], [layer:u8 / layer_len]);
stage!(carrot_motion_marks, crate::letter_art::marks::motion_marks,
    [src:u8 / src_len, clean:u8 / clean_len, rays:f64 / rays_len],
    [records:f64 / records_len, indices:u32 / indices_len]);
stage!(carrot_title_projection, crate::letter_art::bands::title_projection,
    [src:u8 / src_len, words:u32 / words_len], [mask:u8 / mask_len, rows:u32 / rows_len]);
stage!(carrot_title_colors, crate::letter_art::bands::title_colors,
    [src:u8 / src_len, mask:u8 / mask_len, words:u32 / words_len], [out:f64 / out_len]);
stage!(carrot_title_plate, crate::letter_art::bands::title_plate,
    [words:u32 / words_len], [layer:u8 / layer_len]);
stage!(carrot_model_pen, crate::letter_art::columns::model_pen,
    [model:u8 / model_len, alpha:u8 / alpha_len, settings:f64 / settings_len], [out:f64 / out_len]);
stage!(carrot_title_cell, crate::letter_art::columns::title_cell,
    [mask:u8 / mask_len, settings:f64 / settings_len, alpha:f64 / alpha_len, colors:u8 / colors_len],
    [layer:u8 / layer_len]);
stage!(carrot_column_shadow, crate::letter_art::soften::column_shadow,
    [ink:u8 / ink_len, settings:f64 / settings_len], [layer:u8 / layer_len]);
stage!(carrot_title_light, crate::letter_art::soften::title_light,
    [mask:u8 / mask_len, reach:f32 / reach_len, gain:f32 / gain_len], [layer:u8 / layer_len]);
stage!(carrot_title_lines, crate::letter_art::strokes::title_lines,
    [spec:u32 / spec_len, points:f64 / points_len], [out:f64 / out_len]);
stage!(carrot_title_tracks, crate::letter_art::strokes::title_tracks,
    [src:u8 / src_len, clean:u8 / clean_len, spec:u32 / spec_len], [out:f64 / out_len]);
stage!(carrot_pale_pigment, crate::letter_art::pigment::pale_pigment,
    [src:u8 / src_len, clean:u8 / clean_len, spec:f64 / spec_len], [out:u8 / out_len]);
stage!(carrot_title_spread, crate::letter_art::pressure::title_spread,
    [mask:u8 / mask_len, spec:f64 / spec_len], [out:u8 / out_len]);
stage!(carrot_title_integrity, crate::letter_art::pressure::title_integrity,
    [before:u8 / before_len, after:u8 / after_len], []);
stage!(carrot_ease_weight, crate::letter_art::pressure::ease_weight,
    [spec:f64 / spec_len], [mask:u8 / mask_len, result:f64 / result_len]);
stage!(carrot_title_crossbars, crate::letter_art::pressure::title_crossbars,
    [rect:u32 / rect_len, spec:f64 / spec_len], [sheet:u8 / sheet_len]);
