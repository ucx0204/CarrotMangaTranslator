//! ABI 10 adds synchronous image stages. Width is followed by (pointer,
//! element count) pairs. No view is retained after return. Success includes
//! zero, for example an empty region. A negative status requests fallback.

use super::{independent, record_count, separate, span};
use std::ops::Range;
use std::slice;

// Cloning from the live page passes the same immutable image twice.
// Every writable view must still be exclusive, including between outputs.
fn valid_borrows(input: &[Range<usize>], output: &[Range<usize>]) -> bool {
    independent(output)
        && input
            .iter()
            .all(|src| output.iter().all(|dst| separate(src, dst)))
}

// Keep validation next to the single unsafe boundary. No borrows are
// constructed until every span (including output vs output) is checked.
macro_rules! stage {
    ($entry:ident, $kernel:expr, [$($src:ident: $input:ident / $n:ident),*],
        [$($dst:ident: $output:ident / $m:ident),*]) => {
        /// # Safety
        /// The caller pins the complete typed spans, with exclusive access
        /// to destinations, for the duration of this synchronous call.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $entry(
            width: usize,
            $($src: *const $input, $n:usize,)*
            $($dst: *mut $output, $m:usize,)*
        ) -> i32 {
            let ($(Some($n),)* $(Some($m),)*) =
                ($(span($src,$n).map(|range|(range,$n)),)* $(span($dst,$m).map(|range|(range,$m)),)*)
            else { return -1; };
            if width == 0 || width > i32::MAX as usize ||
                !valid_borrows(&[$($n.0,)*],&[$($m.0,)*]) { return -1; }
            // SAFETY: all pinned views have nonzero, aligned, read-only or exclusive
            // spans of representable length and the call does not escape.
            unsafe {
                record_count(($kernel)(
                    width,
                    $(slice::from_raw_parts($src,$n.1),)*
                    $(slice::from_raw_parts_mut($dst,$m.1),)*
                ))
            }
        }
    };
}

mod balloon_layout;
mod editing;
mod editorial;
mod ink_render;
mod ink_shape;
mod ink_surface;
mod letter_art;
mod page;
mod page_context;
mod page_exchange;
mod paper_detail;
mod paper_edges;
mod paper_repair;
mod reading_geometry;
mod reading_layout;
mod repair_checks;

stage!(carrot_natural_lines, crate::line_breaks::natural_lines,
    [flags:u8 / glyphs, em:f64 / em_len, penalty:f64 / costs, allowed:u8 / boundaries, plan:f64 / fields],
    [out:f64 / path_len]);

stage!(carrot_hayai_tokens, crate::supernova::layout::tokens,
    [grids:u32 / words], [indices:i32 / count]);

stage!(carrot_hayai_grids, crate::supernova::grids,
    [plan:u32 / fields], [shapes:u32 / words]);

// Python's Hayai worker owns both the crop and its padded batch row.
stage!(carrot_hayai_patches, crate::supernova::patches,
    [rgb:u8 / bytes, grid:u32 / axes], [target:u8 / samples]);
stage!(carrot_hayai_cpu_patches, crate::supernova::cpu_patches,
    [rgb:u8 / bytes, grid:u32 / axes], [target:f32 / samples]);

stage!(carrot_claim_window, crate::composite::claim_window,
    [rows:u32 / row_len, request:u32 / fields, mask:u8 / pixels], [owners:u16 / slots]);
stage!(carrot_owned_window, crate::composite::owned_window,
    [rows:u32 / row_len, request:u32 / fields, mask:u8 / pixels, owners:u16 / slots], [out:u8 / size]);

stage!(carrot_crop_bgra, crate::crops::bgra,
    [page:u8 / bytes, rect:u32 / words], [rgb:u8 / size]);
stage!(carrot_crop_glyph, crate::crops::glyph,
    [rgb:u8 / bytes, mask:u8 / pixels, rect:u32 / words], [out:u8 / size]);
stage!(carrot_crop_runs, crate::crops::runs,
    [runs:u32 / offsets, rect:u32 / words], [out:u8 / pixels]);

stage!(carrot_detect_print, crate::print::detect,
    [page:u8 / page_len, limits:f64 / limits_len], [out:u8 / out_len, stats:u32 / stats_len]);

stage!(carrot_display_ink, crate::display::complete,
    [tone:u8 / tone_len, owned:u8 / owned_len, words:u32 / words_len], [out:u8 / out_len]);

stage!(carrot_outline_ink, crate::outline::recover,
    [gray:u8 / gray_len, owned:u8 / owned_len, frames:u32 / frames_len], [out:u8 / out_len]);

stage!(carrot_print_tone, crate::press::tone,
    [page:u8 / page_len, layout:u32 / layout_len], [out:f32 / out_len]);
stage!(carrot_smooth_tone, crate::press::smooth,
    [src:f32 / src_len, weights:f64 / weights_len], [out:f32 / out_len]);

stage!(carrot_measure_glow, crate::glow::measure,
    [ink:u8 / ink_len, tone:f32 / tone_len, flag:u8 / flag_len], [out:u8 / out_len]);
stage!(carrot_crossing_margin, crate::knockout::crossing,
    [gray:u8 / gray_len, edge:u8 / edge_len, words:u32 / words_len], [out:u8 / out_len]);

stage!(carrot_publisher_glow, crate::publisher::extend,
    [gray:u8 / gray_len, mask:u8 / mask_len, printed:f32 / printed_len, detected:f32 / detected_len, config:f64 / config_len], [out:u8 / out_len]);

stage!(carrot_brush_rim, crate::brush::recover,
    [tone:u8 / tone_len, owned:u8 / owned_len], [out:u8 / out_len]);

stage!(carrot_gradient_ink, crate::paper_patch::recover,
    [residual:u8 / residual_len, selection:u32 / selection_len], [ink:u8 / ink_len, data:u8 / data_len, protected:u8 / protected_len]);
stage!(carrot_paper_ringing, crate::dialogue::ringing,
    [page:u8 / page_len, ink:u8 / ink_len, pixels:u8 / pixels_len, words:u32 / words_len], [out:u8 / out_len]);
stage!(carrot_paste_paper, crate::paper_patch::paste,
    [mask:u8 / mask_len, pixels:u8 / pixels_len, words:u32 / words_len], [page:u8 / page_len]);
stage!(carrot_clip_paper, crate::paper_patch::clip,
    [page:u8 / page_len, source:u8 / source_len, pixels:u8 / pixels_len, words:u32 / words_len, owner:u8 / owner_len], [data:u8 / data_len]);

stage!(carrot_draw_mask, crate::drawing::draw_mask,
    [commands:f64 / commands_len], [out:u8 / out_len]);
stage!(carrot_retouch, crate::drawing::retouch,
    [commands:f64 / commands_len, color:u8 / color_len, original:u8 / original_len], [bitmap:u8 / bitmap_len]);
stage!(carrot_sample_tile, crate::sampled::select,
    [dst:u8 / dst_len, src:u8 / src_len, coverage:f32 / coverage_len, params:f64 / params_len], [positions:i32 / positions_len, amounts:f32 / amounts_len]);
stage!(carrot_sample_blend,
|w,dst,src,p,a,c,params,out|crate::sampled::blend(w,(dst,src),p,a,c,params,out),
    [dst:u8 / dst_len, src:u8 / src_len, positions:i32 / positions_len, amounts:f32 / amounts_len, correction:f32 / correction_len, params:i32 / params_len], [out:u8 / out_len]);
stage!(carrot_sample_apply, crate::sampled::apply,
    [positions:i32 / positions_len, patch:u8 / patch_len], [page:u8 / page_len]);
stage!(carrot_sample_changed, crate::sampled::changed,
    [positions:i32 / positions_len, patch:u8 / patch_len, page:u8 / page_len], [flag:u8 / flag_len]);
stage!(carrot_sample_difference, crate::sampled::difference,
    [src:u8 / src_len, page:u8 / page_len, positions:i32 / positions_len], [out:u8 / out_len]);

stage!(carrot_font_samples, crate::font_view::samples,
    [rgb:u8 / rgb_len, layout:u32 / layout_len, coefficients:f64 / coefficients_len], [output:f32 / output_len]);

stage!(carrot_caption_envelope, crate::caption::envelope,
    [gray:u8 / gray_len, mask:u8 / mask_len], [output:u8 / output_len, constraint:u8 / constraint_len]);
stage!(carrot_white_print, crate::caption::white_print,
    [gray:u8 / gray_len, mask:u8 / mask_len], [addition:u8 / addition_len]);

stage!(carrot_colour_halo, crate::colour_print::halo,
    [page:u8 / page_len, ink:u8 / ink_len, stride:u32 / stride_len], [out:u8 / out_len]);
stage!(carrot_layered_title, crate::colour_print::title,
    [page:u8 / page_len, words:u32 / words_len], [out:u8 / out_len]);

stage!(carrot_screen_offsets, crate::screen::offsets,
    [levels:u8 / levels_len, bank:u8 / bank_len, points:u32 / points_len, center:f64 / center_len], [out:f64 / out_len]);
stage!(carrot_tone_offsets, crate::screen::offsets,
    [levels:f32 / levels_len, bank:u8 / bank_len, points:u32 / points_len, center:f64 / center_len], [out:f64 / out_len]);
stage!(carrot_screen_pitch, crate::screen::pitch,
    [levels:u8 / levels_len, bank:u8 / bank_len, points:u32 / points_len, center:f64 / center_len], []);

stage!(carrot_measure_lattice, crate::lattice::measure,
    [src:u8 / src_len, mask:u8 / mask_len, decoded:u8 / decoded_len], [field:u8 / field_len, stats:u32 / stats_len]);
stage!(carrot_restore_lattice, crate::lattice::restore,
    [src:u8 / src_len, mask:u8 / mask_len, decoded:u8 / decoded_len], [field:u8 / field_len, stats:u32 / stats_len, pixels:u8 / pixels_len]);
stage!(carrot_screen_rule, crate::rules::estimate,
    [src:u8 / src_len, mask:u8 / mask_len, level:u8 / level_len], [out:f64 / out_len]);

stage!(carrot_balloon_dash, crate::dash::register,
    [page:u8 / page_len, selected:u8 / selected_len, owned:u8 / owned_len, layout:u32 / layout_len], [out:u8 / out_len]);

stage!(carrot_diamond_plate, |w,p,g,m,l,d,s,o|crate::diamond::measure(w,(p,g,m),l,d,s,o),
    [page:u8 / page_len, gray:u8 / gray_len, marked:u8 / marked_len, layout:u32 / layout_len], [data:u8 / data_len, levels:u8 / levels_len, stats:f64 / stats_len]);

stage!(carrot_plate_backing, crate::plate_edge::backing,
    [gray:u8 / gray_len, words:u32 / words_len, profile:f64 / profile_len], [data:u8 / data_len, pen:u8 / pen_len]);

stage!(carrot_duotone, crate::paper_ink::duotone,
    [page:u8 / page_len, layout:u32 / layout_len], [data:u8 / data_len]);
stage!(carrot_paper_lettering, crate::paper_ink::lettering,
    [page:u8 / page_len, layout:u32 / layout_len], [data:u8 / data_len, pixels:u8 / pixels_len]);
stage!(carrot_finish_letters, crate::paper_ink::finish,
    [mask:u8 / mask_len, pixels:u8 / pixels_len, layout:u32 / layout_len], [page:u8 / page_len]);

stage!(carrot_artwork_kind, crate::artwork::classify,
    [page:u8 / page_len, mask:u8 / mask_len, config:u32 / config_len], []);
stage!(carrot_display_wash, crate::artwork::wash,
    [page:u8 / page_len, mask:u8 / mask_len, config:u32 / config_len], [data:u8 / data_len]);
stage!(carrot_artwork_weights, crate::art_composite::weights,
    [src:u8 / src_len, mask:u8 / mask_len], [out:f32 / out_len]);
stage!(carrot_artwork_blend, crate::art_composite::apply,
    [generated:u8 / generated_len, alpha:f32 / alpha_len], [out:u8 / out_len]);
stage!(carrot_artwork_feather, crate::art_composite::feather,
    [generated:u8 / generated_len, mask:u8 / mask_len], [alpha:f32 / alpha_len, out:u8 / out_len]);

stage!(carrot_cover_plate, crate::cover::plate,
    [page:u8 / page_len, mask:u8 / mask_len, config:u32 / config_len], [out:u8 / out_len]);
stage!(carrot_cover_contours, crate::cover::contours,
    [page:u8 / page_len, mask:u8 / mask_len, config:u32 / config_len], []);
stage!(carrot_magazine_line, crate::cover::magazine,
    [page:u8 / page_len, mask:u8 / mask_len, config:u32 / config_len], [out:u8 / out_len]);
stage!(carrot_edition_ink, crate::cover::edition,
    [page:u8 / page_len, mask:u8 / mask_len, config:u32 / config_len], []);
stage!(carrot_plate_envelope, crate::cover::envelope,
    [core:u8 / core_len, radius:f64 / radius_len], [out:u8 / out_len]);
stage!(carrot_brush_composite, crate::cover::brush,
    [matte:u8 / matte_len, trim:f32 / trim_len], [out:u8 / out_len]);
stage!(carrot_title_rows, crate::cover::headline,
    [ink:u8 / ink_len, reach:f32 / reach_len], [out:u8 / out_len]);

stage!(carrot_neutral_crop, crate::paper_retry::neutral,
    [page:u8 / page_len, layout:u32 / layout_len], [out:u8 / out_len]);
stage!(carrot_paper_shadow, crate::paper_retry::shadow,
    [page:u8 / page_len, colors:u8 / colors_len, words:u32 / words_len], []);
stage!(carrot_lost_paper_ink, crate::paper_retry::loses_ink,
    [page:u8 / page_len, wide:u8 / wide_len, near:u8 / near_len, words:u32 / words_len], []);

stage!(carrot_letter_border, crate::rgba::border,
    [src:u8 / src_len], [out:u8 / out_len]);
stage!(carrot_letter_alpha, crate::rgba::alpha,
    [src:u8 / src_len], [out:u8 / out_len]);
stage!(carrot_letter_bounds, crate::rgba::bounds,
    [mask:u8 / mask_len, cutoff:f64 / cutoff_len], [out:u32 / out_len]);
stage!(carrot_letter_matte, crate::matte::measure,
    [src:u8 / src_len], [delta:u8 / delta_len, levels:u8 / levels_len]);
stage!(carrot_separate_letters, crate::matte::separate,
    [src:u8 / src_len, delta:u8 / delta_len, design:u8 / design_len], [out:u8 / out_len]);

stage!(carrot_letter_style, crate::style::measure,
    [src:u8 / src_len, axes:f64 / axes_len], [out:f64 / out_len]);

stage!(carrot_letter_coverage, crate::letter_grid::compare,
    [guide:u8 / guide_len, layer:u8 / layer_len, config:u8 / config_len], []);
stage!(carrot_letter_holes, crate::letter_grid::counters,
    [src:u8 / src_len], [out:f64 / out_len]);
stage!(carrot_sound_labels, crate::letter_grid::labels,
    [mask:u8 / mask_len, config:u32 / config_len], [ids:u32 / ids_len, areas:u32 / areas_len]);

stage!(carrot_joined_letters, crate::letter_join::joined,
    [guide:u8 / guide_len, layer:u8 / layer_len, config:u32 / config_len], []);
stage!(carrot_print_detail, crate::letter_orientation::detail,
    [guide:u8 / guide_len, model:u8 / model_len], []);
stage!(carrot_sound_orientation, crate::letter_orientation::orientation,
    [guide:u8 / guide_len, model:u8 / model_len], []);
stage!(carrot_sound_reflect, crate::letter_orientation::reflect,
    [src:u8 / src_len, config:u8 / config_len], [out:u8 / out_len]);

stage!(carrot_letter_edges, crate::letter_edges::measure,
    [src:u8 / src_len, config:u8 / config_len], [header:f64 / header_len, rays:f64 / rays_len]);

stage!(carrot_stroke_width_bins, crate::sound_contour::width_bins,
    [mask:u8 / mask_len], [bins:u32 / bins_len]);
stage!(carrot_stroke_widths, crate::sound_contour::widths,
    [mask:u8 / mask_len], [stats:f64 / stats_len]);
stage!(carrot_stroke_counts, crate::sound_contour::counts,
    [mask:u8 / mask_len, params:f64 / params_len], [counts:u32 / counts_len]);
stage!(carrot_stroke_strengthen, crate::sound_contour::strengthen_edges,
    [depth:u16 / depth_len, params:f64 / params_len], [mask:u8 / mask_len]);
stage!(carrot_stroke_press, crate::sound_contour::press,
    [guide:u8 / guide_len, params:f64 / params_len], [img:u8 / img_len]);
stage!(carrot_stroke_fit, crate::sound_fit::fit,
    [guide:u8 / guide_len, raw:u8 / raw_len, base:f64 / base_len], [mask:u8 / mask_len, stats:f64 / stats_len]);

stage!(carrot_set_letter_alpha, crate::rgba::set_alpha,
    [mask:u8 / mask_len], [img:u8 / img_len]);

stage!(carrot_print_distances, crate::print_noise::distances,
    [ink:u8 / ink_len], [out:u8 / out_len]);
stage!(carrot_print_attenuation, crate::print_noise::attenuation,
    [page:u8 / page_len, d:u8 / d_len, options:u32 / options_len], []);

stage!(carrot_jpeg_select, crate::jpeg_probe::select,
    [tables:f64 / tables_len, samples:f64 / samples_len, luma:u8 / luma_len], [quant:u8 / quant_len]);
stage!(carrot_jpeg_recover, crate::jpeg_probe::recover,
    [tables:f64 / tables_len, sample:f64 / sample_len, quant:u8 / quant_len, weights:f64 / weights_len], [d:f64 / d_len, level:f64 / level_len]);

stage!(carrot_column_ink, crate::display_columns::columns,
    [gray:u8 / gray_len, owned:u8 / owned_len, params:u32 / params_len], [out:u8 / out_len]);
stage!(carrot_layered_ink, crate::display_columns::layered,
    [gray:u8 / gray_len, owned:u8 / owned_len, params:u32 / params_len], [out:u8 / out_len]);

stage!(carrot_window_crop, crate::window_ops::crop,
    [src:u8 / src_len, params:u32 / params_len], [dst:u8 / dst_len]);
stage!(carrot_window_intersection, crate::window_ops::intersect,
    [mask:u8 / mask_len, guide:u8 / guide_len, params:u32 / params_len], [dst:u8 / dst_len]);
stage!(carrot_window_union, crate::window_ops::union,
    [left:u8 / left_len, right:u8 / right_len, params:u32 / params_len], [dst:u8 / dst_len, bounds:u32 / bounds_len]);
stage!(carrot_window_spans, crate::window_ops::spans,
    [params:u32 / params_len, bbox:f64 / bbox_len, spans:f64 / spans_len], [dst:u8 / dst_len]);

stage!(carrot_cropped_masks, crate::components::cropped_masks,
    [src:u8 / src_len, params:u32 / params_len], [metadata:u32 / metadata_len, pixels:u8 / pixels_len]);

stage!(carrot_bubble_gutter, crate::bubble_gutter::separate,
    [params:f64 / params_len], [left:u8 / left_len, right:u8 / right_len]);
stage!(carrot_largest_bubble, crate::bubble_gutter::largest,
    [src:u8 / src_len], [dst:u8 / dst_len]);
stage!(carrot_bubble_extents, crate::bubble_gutter::extents,
    [src:u8 / src_len], [measure:u32 / measure_len]);

stage!(carrot_text_mask, crate::text_tails::text_mask,
    [logits:f32 / logits_len, params:f64 / params_len], [mask:u8 / mask_len, stats:f64 / stats_len]);
stage!(carrot_tail_overlap, crate::text_tails::peer_overlap,
    [src:u8 / src_len, peer:u8 / peer_len, params:f64 / params_len], [stats:u32 / stats_len]);
stage!(carrot_retain_side, crate::text_tails::retain_side,
    [src:u8 / src_len, params:u32 / params_len], [mask:u8 / mask_len]);

stage!(carrot_balloon_mark, crate::balloon_marks::classify,
    [page:u8 / page_len, args:u32 / args_len], []);

stage!(carrot_paper_stop, crate::paper_marks::stop,
    [page:u8 / page_len, owner:u8 / owner_len, config:u32 / config_len], [info:u32 / info_len, out:u8 / out_len]);
stage!(carrot_restore_mark, crate::paper_marks::restore,
    [data:u8 / data_len, original:u8 / original_len, params:u32 / params_len], [result:u8 / result_len, mask:u8 / mask_len]);

stage!(carrot_margin_print, crate::margin_print::recover,
    [bitmap:u8 / bitmap_len, mask:u8 / mask_len, core:u8 / core_len, args:f64 / args_len], [out:u8 / out_len]);
stage!(carrot_normalized_ink, crate::margin_print::normalized,
    [mask:u8 / mask_len], [grid:f32 / grid_len]);

stage!(carrot_caption_strips, crate::vertical::strips,
    [page:u8 / page_len, ink:u8 / ink_len, plan:u32 / plan_len], [data:u8 / data_len, levels:u8 / levels_len]);
stage!(carrot_caption_rings, crate::vertical::rings,
    [gray:u8 / gray_len, mask:u8 / mask_len, focus:u32 / focus_len], [data:u8 / data_len]);

stage!(carrot_caption_column, crate::caption_column::column,
    [gray:u8 / gray_len, raw:u8 / raw_len, plan:u32 / plan_len], [out:u8 / out_len]);

stage!(carrot_shared_balloon, crate::balloon_support::joint,
    [tone:u8 / tone_len, detected:u8 / detected_len, plan:u32 / plan_len], [out:u8 / out_len]);
stage!(carrot_peer_tips, crate::balloon_support::tips,
    [tone:u8 / tone_len, selected:u8 / selected_len, plan:u32 / plan_len], [out:u8 / out_len]);

stage!(carrot_extend_print, crate::print_owner::extend,
    [page:u8 / page_len, detected:u8 / detected_len, mask:u8 / mask_len, plan:u32 / plan_len], [out:u8 / out_len]);
stage!(carrot_isolated_type, crate::print_owner::isolated,
    [page:u8 / page_len, detected:u8 / detected_len, owned:u8 / owned_len, reach:f32 / reach_len, plan:u32 / plan_len], []);

stage!(carrot_framed_screen, crate::framed::narration,
    [bitmap:u8 / bitmap_len, selection:u8 / selection_len, owner:u8 / owner_len, plan:u32 / plan_len], [out:u8 / out_len]);
stage!(carrot_ruled_gutter, crate::ruled_gutter::complete,
    [bitmap:u8 / bitmap_len, core:u8 / core_len, plan:u32 / plan_len], [out:u8 / out_len]);

stage!(carrot_caption_band, crate::caption_band::stock,
    [bitmap:u8 / bitmap_len, gray:u8 / gray_len, marked:u8 / marked_len, plan:u32 / plan_len], [out:u8 / out_len, stats:u32 / stats_len]);
stage!(carrot_publisher_ribbon, crate::caption_band::ribbon,
    [tone:u8 / tone_len, target:u32 / target_len], [out:u8 / out_len]);
stage!(carrot_subtitle_rules, crate::subtitle::measure,
    [tone:u8 / tone_len, ink:u8 / ink_len], [out:u8 / out_len]);

stage!(carrot_refine_caption, crate::caption_decode::refine,
    [source:u8 / source_len, prediction:u8 / prediction_len, mask:u8 / mask_len, levels:u8 / levels_len, plan:u32 / plan_len], [out:u8 / out_len]);

stage!(carrot_paper_mono, crate::paper_cells::monochrome,
    [bitmap:u8 / bitmap_len, data:u8 / data_len, ink:u8 / ink_len, pixels:u8 / pixels_len, plan:u32 / plan_len], []);
stage!(carrot_paper_surround, crate::paper_cells::surround,
    [bitmap:u8 / bitmap_len, plan:u32 / plan_len], []);
stage!(carrot_paper_cells, crate::paper_cells::classify,
    [bitmap:u8 / bitmap_len, data:u8 / data_len, ink:u8 / ink_len, residual:u8 / residual_len, plan:u32 / plan_len], [out:u32 / out_len]);
stage!(carrot_opaque_mask, crate::paper_cells::opaque,
    [bitmap:u8 / bitmap_len, mask:u8 / mask_len, plan:u32 / plan_len], []);

stage!(carrot_screen_average, crate::screen_texture::average,
    [opts:u32 / opts_len], [values:f32 / values_len, tmp:f32 / tmp_len]);
stage!(carrot_screen_density, |w,ink,data,level,dist,cfg,out,tmp|crate::screen_texture::density(w,ink,data,level,dist,cfg,(out,tmp)),
    [ink:u8 / ink_len, data:u8 / data_len, level:f32 / level_len, distance:f32 / distance_len, settings:f64 / settings_len], [out:f32 / out_len,tmp:f32 / tmp_len]);
stage!(carrot_screen_predict, crate::screen_texture::predict,
    [table:f32 / table_len, params:f64 / params_len], [out:u8 / out_len]);

stage!(carrot_dot_margins, crate::dotted::margins,
    [bitmap:u8 / bitmap_len, pixels:u8 / pixels_len, plan:u32 / plan_len], []);
stage!(carrot_dot_restore, |w,g,p,s,o,b,d,r,c,out,pixels|crate::dotted::restore(w,(g,p,s),(o,b),d,r,c,(out,pixels)),
    [gray:u8 / gray_len, prediction:u8 / prediction_len, selected:u8 / selected_len, owner:u8 / owner_len, balloon:u8 / balloon_len, distance:f32 / distance_len, rects:u32 / rects_len, params:f64 / params_len], [out:u8 / out_len, pixels:u8 / pixels_len]);

stage!(carrot_ink_field, crate::ink_field::field,
    [values:f64 / values_len, plan:f64 / plan_len], [out:u8 / out_len]);

stage!(carrot_print_finish, crate::print_finish::print,
    [mask:u8 / mask_len, plan:u32 / plan_len, params:f64 / params_len, luma:u32 / luma_len], [layer:u8 / layer_len, d:u16 / d_len]);

stage!(carrot_print_harmonics, crate::print_wave::harmonics,
    [a:f64 / a_len, b:f64 / b_len, rotations:f64 / rotations_len], [out:f64 / out_len]);
stage!(carrot_print_projections, crate::print_wave::project,
    [src:u8 / src_len, clean:u8 / clean_len], [mask:u8 / mask_len, shell:u8 / shell_len, out:f64 / out_len]);
stage!(carrot_generated_screen, crate::print_wave::generated,
    [guide:u8 / guide_len, raw:u8 / raw_len], []);

stage!(carrot_print_bands, crate::print_density::read,
    [src:u8 / src_len, clean:u8 / clean_len, depth:u16 / depth_len, bounds:u32 / bounds_len, params:f64 / params_len], [levels:f64 / levels_len]);
stage!(carrot_screen_moments, crate::print_density::moments,
    [depth:u16 / depth_len], [out:f64 / out_len]);
stage!(carrot_print_lattice, crate::print_density::draw,
    [layer:u8 / layer_len, model:u8 / model_len, params:f64 / params_len], [out:u8 / out_len]);
stage!(carrot_print_pose, crate::print_density::local,
    [src:u8 / src_len, clean:u8 / clean_len], [out:u16 / out_len]);

stage!(carrot_cleared_points, crate::sound_field::points,
    [src:u8 / src_len, clean:u8 / clean_len, crop:u32 / crop_len], [coords:f64 / coords_len, stats:f64 / stats_len]);
stage!(carrot_shadow_letters, crate::sound_field::shadows,
    [src:u8 / src_len], []);
stage!(carrot_sound_divider, crate::sound_lanes::divider,
    [src:u8 / src_len, clean:u8 / clean_len, crop:u32 / crop_len], [out:f64 / out_len]);
stage!(carrot_sound_lanes, crate::sound_lanes::lanes,
    [src:u8 / src_len, clean:u8 / clean_len, crop:u32 / crop_len], [out:f64 / out_len]);
stage!(carrot_sound_shift, crate::sound_carriage::move_alpha,
    [params:f64 / params_len, edges:f64 / edges_len], [layer:u8 / layer_len]);

stage!(carrot_sound_evidence, crate::sound_separation::evidence,
    [src:u8 / src_len, clean:u8 / clean_len], [mask:u8 / mask_len, stats:u32 / stats_len]);
stage!(carrot_sound_select, crate::sound_separation::select,
    [src:u8 / src_len, clean:u8 / clean_len], [mask:u8 / mask_len, stats:u32 / stats_len]);
stage!(carrot_sound_preserve, crate::sound_separation::preserve,
    [src:u8 / src_len, mask:u8 / mask_len], [result:u8 / result_len]);

stage!(carrot_dry_grain, crate::brush_grain::read,
    [src:u8 / src_len], [out:f32 / out_len]);
stage!(carrot_grain_print, crate::brush_grain::apply,
    [mask:u8 / mask_len, model:u8 / model_len, params:u32 / params_len, strip:f32 / strip_len], [pixels:u8 / pixels_len]);

stage!(carrot_nib_directions, crate::sound_nib::directions,
    [src:u8 / src_len, clean:u8 / clean_len, params:u32 / params_len], [out:f64 / out_len]);
stage!(carrot_nib_outline, crate::sound_nib::outline,
    [layer:u8 / layer_len, params:u32 / params_len], [hist:f64 / hist_len]);

stage!(carrot_known_paper, crate::paper_surface::known,
    [original:u8 / original_len, stencil:u8 / stencil_len], [known:u8 / known_len]);
stage!(carrot_restore_paper_tone, crate::paper_surface::restore,
    [original:u8 / original_len, mask:u8 / mask_len, known:u8 / known_len, owner:u8 / owner_len], [pixels:u8 / pixels_len]);

stage!(carrot_owned_paper, crate::paper_donors::select,
    [original:u8 / original_len, selected:u8 / selected_len, owner:u8 / owner_len], [out:u8 / out_len]);
stage!(carrot_patch_paper, crate::paper_donors::patch,
    [original:u8 / original_len, mask:u8 / mask_len], [out:u8 / out_len]);

stage!(carrot_edge_rim, crate::edge_tone::rim,
    [src:u8 / src_len, decoded:u8 / decoded_len, pixels:u8 / pixels_len, mask:u8 / mask_len, config:u32 / config_len], [active:i32 / active_len]);
stage!(carrot_edge_quality, |w,s,d,m,p,a,c,o|crate::edge_tone::quality(w,(s,d),m,p,a,c,o),
    [src:u8 / src_len, decoded:u8 / decoded_len, mask:u8 / mask_len, pixels:u8 / pixels_len, active:i32 / active_len, params:f64 / params_len], [out:u32 / out_len]);
stage!(carrot_edge_channels, |w,s,d,m,a,n,c,o|crate::edge_tone::channels(w,(s,d),m,a,n,c,o),
    [src:u8 / src_len, decoded:u8 / decoded_len, mask:u8 / mask_len, active:i32 / active_len, neighbors:i32 / neighbors_len, params:f64 / params_len], [out:f32 / out_len]);
stage!(carrot_edge_mix, crate::edge_tone::mix,
    [src:u8 / src_len, pixels:u8 / pixels_len, active:i32 / active_len, shifts:f32 / shifts_len, settings:u32 / settings_len], [out:u8 / out_len]);

stage!(carrot_halo_channels, crate::white_halo::channels,
    [src:u8 / src_len, base:u8 / base_len, mask:u8 / mask_len, active:i32 / active_len, stock:u32 / stock_len], [out:f32 / out_len]);
stage!(carrot_halo_seam, crate::white_halo::seam,
    [src:u8 / src_len, mask:u8 / mask_len, pixels:u8 / pixels_len, active:i32 / active_len], [score:u32 / score_len]);
stage!(carrot_halo_blend, crate::white_halo::blend,
    [src:u8 / src_len, active:i32 / active_len, opacity:f32 / opacity_len, shifts:f32 / shifts_len, params:u32 / params_len], [out:u8 / out_len]);

stage!(carrot_soften_tint, crate::light_tint::soften,
    [src:u8 / src_len, mask:u8 / mask_len, bounds:u32 / bounds_len], [pixels:u8 / pixels_len]);

stage!(carrot_solid_stock, crate::calibration::solid,
    [src:u8 / src_len, mask:u8 / mask_len], []);
stage!(carrot_paper_calibration, crate::calibration::calibrate,
    [src:u8 / src_len, mask:u8 / mask_len, decoded:u8 / decoded_len], [stats:i32 / stats_len, pixels:u8 / pixels_len]);
stage!(carrot_paper_paint, crate::calibration::paint,
    [mask:u8 / mask_len, decoded:u8 / decoded_len, params:i32 / params_len], [pixels:u8 / pixels_len]);

stage!(carrot_flux_protect, crate::adjacent_ink::protect,
    [src:u8 / src_len, constraint:u8 / constraint_len, params:u32 / params_len], [generated:u8 / generated_len]);

stage!(carrot_uniform_screen, crate::uniform_screen::predict,
    [src:u8 / src_len, size:u32 / size_len], [out:u8 / out_len]);

stage!(carrot_source_samples, crate::source_paper::collect,
    [src:u8 / src_len, mask:u8 / mask_len, wide:u8 / wide_len], [ids:u32 / ids_len, counts:u32 / counts_len]);
stage!(carrot_source_repair, crate::source_paper::restore,
    [src:u8 / src_len, mask:u8 / mask_len, wide:u8 / wide_len, probes:u32 / probes_len, active:u32 / active_len], [out:u32 / out_len]);
stage!(carrot_source_substrate, crate::source_paper::substrate,
    [src:u8 / src_len, mask:u8 / mask_len, prior:u8 / prior_len, collar:u32 / collar_len], []);
stage!(carrot_source_agreement, crate::source_paper::agrees,
    [first:u8 / first_len, second:u8 / second_len, active:u32 / active_len], []);
stage!(carrot_source_evidence, crate::mask_evidence::unsupported,
    [src:u8 / src_len, mask:u8 / mask_len, out:u8 / out_len, params:u32 / params_len], []);

stage!(carrot_closed_paper, crate::closed_paper::restore,
    [src:u8 / src_len, mask:u8 / mask_len, params:u32 / params_len], [out:u8 / out_len]);

stage!(carrot_burst_paper, crate::burst_paper::measure,
    [src:u8 / src_len, mask:u8 / mask_len, params:u32 / params_len], [fill:u8 / fill_len, color:u8 / color_len]);

stage!(carrot_ink_bands, crate::print_chroma::measure,
    [source:u8 / source_len], [out:f64 / out_len]);
stage!(carrot_ink_cast, crate::print_chroma::constrain,
    [src:u8 / src_len, palette:f64 / palette_len], [out:u8 / out_len]);

stage!(carrot_masked_change, crate::change_stats::measure,
    [first:u8 / first_len, last:u8 / last_len, mask:u8 / mask_len, params:u32 / params_len], [out:f64 / out_len]);

stage!(carrot_printed_columns, crate::print_columns::printed,
    [src:u8 / src_len, mask:u8 / mask_len], []);
stage!(carrot_separate_paper, crate::stroke_paper::separate,
    [src:u8 / src_len, mask:u8 / mask_len], [fill:u8 / fill_len, color:u8 / color_len]);
stage!(carrot_small_readings, crate::small_readings::complete,
    [src:u8 / src_len, mask:u8 / mask_len], [paper:u8 / paper_len]);

stage!(carrot_outline_guard, crate::outline_guard::suppress,
    [source:u8 / source_len, candidate:u8 / candidate_len, owned:u8 / owned_len, params:u32 / params_len], [output:u8 / output_len]);

stage!(carrot_frame_opaque, crate::model_frame::opaque,
    [src:u8 / src_len], []);
stage!(carrot_frame_swap, crate::model_frame::convert,
    [mode:u32 / mode_len], [scratch:u8 / scratch_len]);
stage!(carrot_frame_stencil, crate::model_frame::stencil,
    [src:u8 / src_len], [mask:u8 / mask_len]);
stage!(carrot_frame_inspect, crate::model_frame::inspect,
    [src:u8 / src_len, mask:u8 / mask_len], []);
stage!(carrot_frame_guide, crate::model_frame::guide,
    [src:u8 / src_len, mask:u8 / mask_len, mode:u32 / mode_len], [dest:u8 / dest_len]);
stage!(carrot_frame_pad, crate::model_frame::pad,
    [src:u8 / src_len, params:u32 / params_len], [dest:u8 / dest_len]);
stage!(carrot_frame_glow, crate::model_frame::glow,
    [src:u8 / src_len, mask:u8 / mask_len, params:u32 / params_len], []);

stage!(carrot_frame_mask, crate::model_frame::render_mask,
    [bits:u8 / bits_len, params:u32 / params_len], [output:u8 / output_len]);

#[cfg(test)]
mod tests {
    use super::valid_borrows;
    #[test]
    fn read_views_can_share_an_image_but_writes_never_alias() {
        assert!(valid_borrows(&[2..9, 2..9], &[0..2, 9..12]));
        assert!(!valid_borrows(&[2..9, 4..12], &[0..2, 9..12]));
        assert!(!valid_borrows(&[], &[1..6, 3..9]));
    }
}
