//! ABI 12 lettering operations.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_layer_bitmap, crate::ink_shape::bitmap::premultiply,
    [src:u8 / src_len], [dst:u8 / dst_len]);
stage!(carrot_layer_straight, crate::ink_shape::bitmap::straight,
    [table:u8 / table_len], [layer:u8 / layer_len]);
stage!(carrot_reference_pad, crate::ink_shape::bitmap::pad,
    [src:u8 / src_len, layout:u32 / layout_len], [margin:u8 / margin_len, layer:u8 / layer_len]);
stage!(carrot_title_points, crate::letter_edges::title_points,
    [src:u8 / src_len, config:u8 / config_len], [records:u32 / records_len, weights:f64 / weights_len]);
stage!(carrot_title_stacks, crate::ink_shape::anchors::stacks,
    [src:u8 / src_len], [records:u32 / records_len]);
stage!(carrot_badge_rows, crate::ink_shape::badges::rows,
    [src:u8 / src_len, clean:u8 / clean_len, angles:f64 / angles_len],
    [mask:u8 / mask_len, sums:u32 / sums_len, layout:f64 / layout_len]);
stage!(carrot_badge_shade, crate::ink_shape::badges::paint::shade,
    [mask:u8 / mask_len, settings:f64 / settings_len], [layer:u8 / layer_len]);
stage!(carrot_badge_discs, crate::ink_shape::badges::paint::discs,
    [settings:f64 / settings_len], [layer:u8 / layer_len]);
stage!(carrot_badge_brush, crate::ink_shape::brush::printed,
    [src:u8 / src_len, mask:u8 / mask_len], [stats:f64 / stats_len]);
stage!(carrot_brush_stats, crate::ink_shape::brush::measure,
    [src:u8 / src_len, rays:f64 / rays_len],
    [outlined:u8 / outlined_len, stats:f64 / stats_len]);
stage!(carrot_sound_pattern, crate::ink_shape::texture::paint,
    [settings:f64 / settings_len, table:f64 / table_len], [layer:u8 / layer_len]);
stage!(carrot_glyph_mask, crate::glyph_sheet::mask,
    [src:u8 / src_len, plan:f64 / plan_len], [mask:u8 / mask_len]);
stage!(carrot_glyph_profile, crate::ink_shape::glyph_profile,
    [mask:u8 / mask_len, settings:f64 / settings_len], [histogram:f64 / histogram_len]);
stage!(carrot_ink_prints, crate::ink_shape::prints::candidates,
    [src:u8 / src_len], [indices:u32 / indices_len, records:f64 / records_len]);
stage!(carrot_ink_surface, crate::ink_shape::surface::assess,
    [src:u8 / src_len, clean:u8 / clean_len],
    [axes:f64 / axes_len, openings:u32 / openings_len, dots:f64 / dots_len, stats:f64 / stats_len]);
stage!(carrot_echo_ink, crate::ink_shape::echo::measure,
    [src:u8 / src_len, clean:u8 / clean_len, mode:u8 / mode_len],
    [mask:u8 / mask_len, points:u32 / points_len, stats:f64 / stats_len]);
stage!(carrot_isolate_ink, crate::ink_shape::echo::isolate,
    [src:u8 / src_len, mask:u8 / mask_len, config:u32 / config_len], [layer:u8 / layer_len]);
stage!(carrot_echo_tracks, crate::ink_shape::echo::tracks::fit,
    [dots:u32 / dots_len, params:f64 / params_len], [rows:f64 / rows_len]);
stage!(carrot_motion_beats, crate::ink_shape::motion::layout,
    [src:u8 / src_len, clean:u8 / clean_len, args:u32 / args_len],
    [stats:f64 / stats_len, beats:f64 / beats_len]);
stage!(carrot_pen_paths, crate::ink_shape::pen::draw,
    [paths:f64 / paths_len, settings:f64 / settings_len], [mask:u8 / mask_len]);
stage!(carrot_pen_proof, crate::ink_shape::pen::proof,
    [mask:u8 / mask_len, params:i32 / params_len], [dst:u8 / dst_len]);
stage!(carrot_title_survey, crate::ink_shape::titles::survey,
    [src:u8 / src_len, clean:u8 / clean_len, direction:u8 / direction_len,
     records:u32 / records_len, weights:f64 / weights_len],
    [labels:u8 / labels_len]);
stage!(carrot_title_band, crate::ink_shape::titles::columns::band,
    [src:u8 / src_len, records:u32 / records_len, weights:f64 / weights_len,
     limits:f64 / limits_len], [out:f64 / out_len]);
stage!(carrot_title_tones, crate::ink_shape::titles::columns::tones,
    [src:u8 / src_len, records:u32 / records_len, weights:f64 / weights_len,
     config:u8 / config_len, windows:f64 / windows_len], [out:f64 / out_len]);
stage!(carrot_title_stripes, crate::ink_shape::titles::imprint::scan,
    [src:u8 / src_len, clean:u8 / clean_len], [out:u32 / out_len]);
stage!(carrot_imprint_inks, crate::ink_shape::titles::imprint::paint::inks,
    [src:u8 / src_len, clean:u8 / clean_len, line:u32 / line_len,
     windows:f64 / windows_len], [out:f64 / out_len]);
stage!(carrot_hollow_print,crate::ink_shape::texture::hollow,
    [values:f64 / values_len, table:f64 / table_len], [layer:u8 / layer_len]);
