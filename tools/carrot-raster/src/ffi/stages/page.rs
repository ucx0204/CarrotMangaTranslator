//! Additional page operations for ABI 11.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_gray_rgba, crate::scanlines::gray_rgba,
    [rows:u8 / rows_len], [out:u8 / out_len]);
stage!(carrot_page_channels, crate::page_codec::channels,
    [bgra:u8 / bgra_len], []);
stage!(carrot_page_scanlines, crate::page_codec::rows,
    [bgra:u8 / bgra_len], [out:u8 / out_len]);
stage!(carrot_record_changes, crate::edit_coverage::record,
    [before:u8 / before_len, after:u8 / after_len], [mask:u8 / mask_len]);
stage!(carrot_protect_crop, crate::edit_coverage::protect,
    [before:u8 / before_len, owner:u8 / owner_len], [candidate:u8 / candidate_len]);
stage!(carrot_restrict_owner, crate::edit_coverage::restrict,
    [condition:u8 / condition_len, allowed:u8 / allowed_len], [owner:u8 / owner_len]);
stage!(carrot_wider_owner, crate::edit_coverage::outside,
    [condition:u8 / condition_len, owner:u8 / owner_len], []);
stage!(carrot_unchanged_margin, crate::edit_coverage::unchanged,
    [before:u8 / before_len, after:u8 / after_len, stencil:u8 / stencil_len, strokes:u8 / strokes_len], [active:u8 / active_len]);
stage!(carrot_narrow_paper, crate::edit_coverage::narrow,
    [before:u8 / before_len, owner:u8 / owner_len, stencil:u8 / stencil_len], [scratch:u8 / scratch_len]);
stage!(carrot_retained_rim, crate::edit_evidence::rim,
    [original:u8 / original_len, replacement:u8 / replacement_len, stencil:u8 / stencil_len, owner:u8 / owner_len], []);
stage!(carrot_visible_guide, crate::edit_evidence::guide,
    [stencil:u8 / stencil_len, replacement:u8 / replacement_len], []);
stage!(carrot_copied_sound, crate::edit_evidence::sound,
    [original:u8 / original_len, replacement:u8 / replacement_len, stencil:u8 / stencil_len, owner:u8 / owner_len], []);
stage!(carrot_detection_moments, crate::ocr_grid::detection_moments,
    [logits:f32 / logits_len], [mask:u8 / mask_len, stats:f64 / stats_len]);
stage!(carrot_region_overlap, crate::ocr_grid::region_overlap,
    [a:u8 / a_len, b:u8 / b_len, words:u32 / words_len], []);
stage!(carrot_child_coverage, crate::ocr_grid::child_coverage,
    [subject:u8 / subject_len, a:u8 / a_len, b:u8 / b_len, words:u32 / words_len], [counts:u32 / counts_len]);
stage!(carrot_font_axis, crate::font_view::font_axis,
    [target:u32 / target_len, raw:f64 / raw_len], [out:f64 / out_len]);
stage!(carrot_font_planes, crate::font_view::font_planes,
    [rgb:u8 / rgb_len, layout:u32 / layout_len, columns:f64 / columns_len, rows:f64 / rows_len], [out:f32 / out_len]);
stage!(carrot_reference_rows, crate::reference_rows::reference_rows,
    [src:u8 / src_len, layout:u32 / layout_len], [rows:u8 / rows_len]);
stage!(carrot_paper_fringe, |w,a,b,c,d,e,f,p,out|crate::white_paper::paper_fringe(w,(a,b),(c,d),(e,f),p,out),
    [original:u8 / original_len, result:u8 / result_len, changed:u8 / changed_len, protected:u8 / protected_len, owner:u8 / owner_len, measured:u8 / measured_len, params:u32 / params_len], [targets:u32 / targets_len]);
stage!(carrot_contour_tips, crate::contour_tips::contour_tips,
    [image:u8 / image_len, words:u32 / words_len], [out:f64 / out_len]);
stage!(carrot_cache_tiles, crate::byte_planes::cache_tiles,
    [flags:u8 / flags_len], [bytes:u8 / bytes_len, scratch:u8 / scratch_len]);
stage!(carrot_rgb_scanlines, crate::scanlines::rgb_scanlines,
    [rgb:u8 / rgb_len], [out:u8 / out_len]);
stage!(carrot_tensor_rgb, crate::scanlines::tensor_rgb,
    [rows:u8 / rows_len, format:u8 / format_len], [out:u8 / out_len]);
stage!(carrot_binary_selection, crate::external_patch::binary_selection,
    [rgba:u8 / rgba_len], []);
stage!(carrot_selection_mask, crate::external_patch::selection_mask,
    [chosen:u8 / chosen_len, protected:u8 / protected_len, flags:u8 / flags_len], [mask:u8 / mask_len, counts:u32 / counts_len]);
stage!(carrot_invert_letters, crate::external_patch::invert_letters,
    [], [rgba:u8 / rgba_len]);
stage!(carrot_clear_letters, crate::external_patch::clear_letters,
    [selected:u8 / selected_len], [rgba:u8 / rgba_len]);
stage!(carrot_paste_letters, crate::external_patch::paste_letters,
    [rect:u32 / rect_len, rgba:u8 / rgba_len, selected:u8 / selected_len], [dest:u8 / dest_len, mask:u8 / mask_len]);
stage!(carrot_paste_background, crate::external_patch::paste_background,
    [rect:u32 / rect_len, rgba:u8 / rgba_len, pixels:u8 / pixels_len, selected:u8 / selected_len], [dest:u8 / dest_len, mask:u8 / mask_len]);
stage!(carrot_redaction_start, crate::redaction::redaction_start,
    [mask:u8 / mask_len, words:u32 / words_len], []);
stage!(carrot_redaction_crop, crate::redaction::redaction_crop,
    [mask:u8 / mask_len, words:u32 / words_len], [out:u8 / out_len]);
stage!(carrot_redact_white, crate::redaction::redact_white,
    [source:u8 / source_len, mask:u8 / mask_len], [dest:u8 / dest_len]);
stage!(carrot_restore_hidden, crate::redaction::restore_hidden,
    [source:u8 / source_len, mask:u8 / mask_len], [dest:u8 / dest_len]);
stage!(carrot_letter_counters, crate::counter_walk::walk,
    [], [marks:u8 / marks_len, queue:u32 / queue_len]);
stage!(carrot_glyph_bounds, crate::glyph_sheet::bounds,
    [src:u8 / src_len, cells:u32 / cells_len], [out:u32 / out_len]);
stage!(carrot_place_glyph, crate::glyph_sheet::lay,
    [src:u8 / src_len, plan:f64 / plan_len], [dst:u8 / dst_len]);
stage!(carrot_flatten_reference, crate::letter_transfer::flatten,
    [], [pixels:u8 / pixels_len]);
stage!(carrot_letter_contrast, crate::letter_transfer::contrast,
    [], [pixels:u8 / pixels_len]);
stage!(carrot_tiny_strokes, crate::letter_transfer::small,
    [settings:f64 / settings_len], [pixels:u8 / pixels_len]);
stage!(carrot_sound_extent, crate::sound_points::extent,
    [values:f64 / values_len, config:f64 / config_len], [out:f64 / out_len]);
stage!(carrot_sound_clusters, crate::sound_points::clusters,
    [values:f64 / values_len, config:f64 / config_len], [out:f64 / out_len]);
stage!(carrot_sound_run, crate::sound_points::split,
    [values:f64 / values_len, config:f64 / config_len], [out:u32 / out_len]);
stage!(carrot_sound_press, crate::sound_points::press,
    [values:f64 / values_len, config:f64 / config_len], [out:f64 / out_len]);
stage!(carrot_title_islands, crate::letter_islands::islands,
    [mask:u8 / mask_len, limit:f64 / limit_len], [queue:u32 / queue_len, records:f64 / records_len]);
stage!(carrot_letter_ink, crate::letter_islands::ink,
    [src:u8 / src_len], [marks:u8 / marks_len, stats:u32 / stats_len]);
stage!(carrot_counter_shape, crate::letter_islands::shape_stats,
    [src:u8 / src_len, marks:u8 / marks_len, indices:u32 / indices_len], [out:u32 / out_len]);
stage!(carrot_printed_stroke, crate::letter_islands::printed_stroke,
    [src:u8 / src_len, indices:u32 / indices_len], [out:f64 / out_len]);
stage!(carrot_printed_negatives, crate::letter_islands::printed_negatives,
    [src:u8 / src_len], [mask:u8 / mask_len]);
stage!(carrot_sound_proof, crate::sound_paper::proof,
    [src:u8 / src_len, template:u8 / template_len], [output:u8 / output_len]);
stage!(carrot_keyline_ink, crate::sound_paper::keyline,
    [src:u8 / src_len, clean:u8 / clean_len], [owned:u8 / owned_len]);
stage!(carrot_sound_print, crate::sound_paper::print,
    [values:f64 / values_len], [layer:u8 / layer_len]);
stage!(carrot_dot_guide, crate::sound_paper::separate,
    [guide:u8 / guide_len], [raw:u8 / raw_len, tones:u8 / tones_len]);
stage!(carrot_restore_dots, crate::sound_paper::restore,
    [tones:u8 / tones_len], [layer:u8 / layer_len]);
stage!(carrot_screen_mask, crate::screen_sample::narrow_mask,
    [src:u8 / src_len], [out:u8 / out_len]);
stage!(carrot_screen_sample, crate::screen_sample::sample,
    [src:u8 / src_len, words:u32 / words_len, indices:u32 / indices_len], [a:f64 / a_len, b:f64 / b_len, levels:f64 / levels_len]);
stage!(carrot_screen_tilt, crate::screen_sample::angle,
    [words:u32 / words_len, indices:u32 / indices_len, rotations:f64 / rotations_len], []);
stage!(carrot_screen_paper, crate::screen_sample::paper,
    [src:u8 / src_len, clean:u8 / clean_len, boxes:u32 / boxes_len], []);
stage!(carrot_screen_interior, crate::screen_sample::interior,
    [src:u8 / src_len, indices:u32 / indices_len], [a:f64 / a_len, b:f64 / b_len, power:f64 / power_len]);
stage!(carrot_screen_dot_sample, crate::screen_imprint::sample,
    [src:u8 / src_len, contour:u8 / contour_len, indices:u32 / indices_len, cosines:f64 / cosines_len], [shades:u32 / shades_len, phases:u32 / phases_len]);
stage!(carrot_screen_imprint, crate::screen_imprint::paint,
    [params:f64 / params_len, layout:f64 / layout_len, waves:f64 / waves_len, art:u8 / art_len], [layer:u8 / layer_len]);
stage!(carrot_psd_plan, crate::psd_proof::plan,
    [], [words:u8 / words_len]);
stage!(carrot_psd_capture, crate::psd_proof::capture,
    [rows:u8 / rows_len, bit:u8 / bit_len], [marks:u8 / marks_len, rgba:u8 / rgba_len]);
stage!(carrot_psd_bounds, crate::psd_proof::bounds,
    [words:u8 / words_len, marks:u8 / marks_len], [out:u32 / out_len]);
stage!(carrot_psd_pack, crate::psd_proof::pack,
    [words:u8 / words_len, marks:u8 / marks_len, rgba:u8 / rgba_len, bounds:u32 / bounds_len], [out:u8 / out_len]);
stage!(carrot_psd_channel, crate::psd_plates::channel,
    [rgba:u8 / rgba_len, which:u8 / which_len], [out:u8 / out_len]);
stage!(carrot_psd_frame, crate::psd_plates::frame,
    [rgba:u8 / rgba_len], [words:u32 / words_len]);
stage!(carrot_psd_decode, crate::psd_plates::decode,
    [], [rows:u8 / rows_len, words:u32 / words_len]);
stage!(carrot_psd_crop, crate::psd_plates::crop,
    [rows:u8 / rows_len, words:u32 / words_len], [out:u8 / out_len]);
stage!(carrot_glyph_spans, crate::glyph_bank::glyph_spans,
    [bank:u8 / bank_len], [spans:u32 / spans_len]);
stage!(carrot_glyph_edges, crate::glyph_bank::glyph_edges,
    [bank:u8 / bank_len, spans:u32 / spans_len], [edges:f32 / edges_len, projections:f32 / projections_len, masses:f32 / masses_len]);
stage!(carrot_voice_scores, crate::voice_scores::voice_scores,
    [generated:f32 / generated_len, bank:u8 / bank_len, spans:u32 / spans_len, edges:f32 / edges_len, projections:f32 / projections_len], [scores:f64 / scores_len]);
stage!(carrot_voice_cluster, crate::voice_cluster::voice_cluster,
    [styles:f32 / styles_len, support:f32 / support_len], [groups:i32 / groups_len, means:f32 / means_len, mass:f64 / mass_len]);
stage!(carrot_white_ringing, crate::white_ringing::clean,
    [source:u8 / source_len, frame:u32 / frame_len], [image:u8 / image_len]);
stage!(carrot_retained_marks, crate::dialogue_marks::retained_marks,
    [source:u8 / source_len, output:u8 / output_len, words:u32 / words_len], []);
stage!(carrot_measured_marks, |w,a,b,c,d,e,f,g,h|crate::dialogue_marks::measured_marks(w,(a,b),(c,d),e,f,g,h),
    [source:u8 / source_len, output:u8 / output_len, changed:u8 / changed_len, protected:u8 / protected_len, owned:u8 / owned_len, words:u32 / words_len], [layers:u8 / layers_len, stats:u32 / stats_len]);
stage!(carrot_mark_partition, |w,a,b,c,d,e,f,g,h|crate::dialogue_marks::mark_partition(w,(a,b),c,(d,e),f,g,h),
    [source:u8 / source_len, output:u8 / output_len, changed:u8 / changed_len, owner:u8 / owner_len, peer:u8 / peer_len, part:u8 / part_len, words:u32 / words_len], [stats:u32 / stats_len]);
stage!(carrot_panel_axes, crate::screen_lattice::panel_axes,
    [gray:u8 / gray_len, points:u32 / points_len], [out:f64 / out_len]);
stage!(carrot_screen_fit, crate::screen_texture::screen_fit,
    [pixels:u8 / pixels_len, points:u32 / points_len, params:f64 / params_len], [tones:f32 / tones_len, result:f64 / result_len]);
stage!(carrot_frame_corner, crate::frame_corner::restore,
    [source:u8 / source_len, rect:u32 / rect_len, mask:u8 / mask_len], [generated:u8 / generated_len]);
stage!(carrot_paper_support, crate::paper_checks::corroborated,
    [bitmap:u8 / bitmap_len, ink:u8 / ink_len, detected:u8 / detected_len, plan:u32 / plan_len], []);
stage!(carrot_paper_owners, crate::paper_checks::cells,
    [mask:u8 / mask_len, plan:u32 / plan_len], [allowed:u8 / allowed_len]);
stage!(carrot_restored_white, |w,s,e,c,l,v,o,p|crate::paper_checks::restored(w,s,(e,c),(l,v),o,p),
    [source:u8 / source_len, edited:u8 / edited_len, context:u8 / context_len, local:u8 / local_len, validation:u8 / validation_len, original:u8 / original_len, plan:u32 / plan_len], []);
stage!(carrot_frame_to_tensor, crate::tensor_frame::reference,
    [bgra:u8 / bgra_len, plan:u32 / plan_len], [output:u8 / output_len]);
stage!(carrot_tensor_to_frame, crate::tensor_frame::restore,
    [src:u8 / src_len, plan:u32 / plan_len], [pixels:u8 / pixels_len]);
stage!(carrot_opaque_tensor, crate::tensor_frame::opaque_rgb,
    [src:u8 / src_len], [out:u8 / out_len]);
stage!(carrot_tensor_letters, crate::tensor_frame::lettering,
    [bytes:u8 / bytes_len], [dest:u8 / dest_len]);
stage!(carrot_tensor_swatch, crate::tensor_frame::swatch,
    [bytes:u8 / bytes_len], [output:u8 / output_len]);
stage!(carrot_bubble_bands, crate::bubble_profile::bands,
    [mask:u8 / mask_len, plan:u32 / plan_len], [out:u32 / out_len]);
stage!(carrot_layout_regions, crate::layout_regions::refine,
    [logits:f32 / logits_len, plan:u32 / plan_len, prompt_boxes:f64 / prompt_boxes_len], [output:u8 / output_len, stats:f64 / stats_len]);
stage!(carrot_dialogue_bridge, crate::dialogue_pen::interrupted,
    [source:u8 / source_len, mask:u8 / mask_len, prior:u8 / prior_len], []);
stage!(carrot_prior_graph, crate::prior_graph::repack,
    [source:u8 / source_len], [output:u8 / output_len]);
stage!(carrot_prior_pack, crate::prior_pixels::pack,
    [mask:u8 / mask_len], [image:u8 / image_len]);
stage!(carrot_prior_tensors, crate::prior_pixels::tensors,
    [packed:u8 / packed_len], [rgb:f32 / rgb_len, holes:f32 / holes_len]);
stage!(carrot_prior_crop, crate::prior_pixels::crop,
    [output:f32 / output_len], [bitmap:u8 / bitmap_len]);
stage!(carrot_prior_apply, crate::prior_pixels::stencil,
    [mask:u8 / mask_len, restored:u8 / restored_len], [original:u8 / original_len]);
stage!(carrot_jacket_planes, crate::jacket_lines::normalize,
    [source:u8 / source_len], [planar:f32 / planar_len]);
stage!(carrot_jacket_lines, crate::jacket_lines::lines,
    [probability:f32 / probability_len, size:u32 / size_len], [rects:u32 / rects_len]);
stage!(carrot_jacket_survivors, crate::jacket_lines::surviving,
    [original:u32 / original_len, edited:u32 / edited_len, stencil:u8 / stencil_len], [residual:u8 / residual_len]);
stage!(carrot_jacket_gray, crate::jacket_lines::gray,
    [source:u8 / source_len], [out:u8 / out_len]);
stage!(carrot_frame_solid_mask, crate::model_frame::solid_mask,
    [input:u8 / input_len], [stencil:u8 / stencil_len, bounds:u32 / bounds_len]);
stage!(carrot_condition_ink, crate::condition_ink::condition,
    [stencil:u8 / stencil_len, plan:u32 / plan_len], [out:u8 / out_len]);
stage!(carrot_condition_rgb, crate::model_frame::condition_rgb,
    [bits:u8 / bits_len, params:u32 / params_len], [rgb:u8 / rgb_len]);
stage!(carrot_condition_mono, crate::model_frame::condition_mono,
    [bits:u8 / bits_len, params:u32 / params_len], [gray:u8 / gray_len]);
stage!(carrot_brush_sample, crate::background_brush::sample,
    [data:u8 / data_len, frame:u32 / frame_len], [gray:u8 / gray_len]);
stage!(carrot_brush_rules, crate::background_brush::rules,
    [], [gray:u8 / gray_len, protected:u8 / protected_len]);
stage!(carrot_brush_strokes, crate::background_brush::strokes,
    [gray:u8 / gray_len, options:u32 / options_len], [out:f64 / out_len]);
stage!(carrot_brush_layers, crate::brush_layers::layers,
    [gray:u8 / gray_len, protected:u8 / protected_len, geometry:f64 / geometry_len], [ink:u8 / ink_len, open:u8 / open_len, stats:f64 / stats_len]);
stage!(carrot_brush_lines, crate::brush_lines::lines,
    [gray:u8 / gray_len, guard:u8 / guard_len, geometry:f64 / geometry_len], [ink:u8 / ink_len, open:u8 / open_len, stats:f64 / stats_len]);
stage!(carrot_saved_dark_strokes, crate::reviewed_sound::dark_strokes,
    [before:u8 / before_len, after:u8 / after_len, mask:u8 / mask_len, rect:u32 / rect_len], []);
stage!(carrot_saved_retained, crate::reviewed_sound::retained,
    [before:u8 / before_len, after:u8 / after_len], []);
stage!(carrot_saved_printed, crate::reviewed_sound::printed,
    [before:u8 / before_len, after:u8 / after_len, mask:u8 / mask_len, rect:u32 / rect_len], []);
stage!(carrot_saved_manual, crate::reviewed_sound::manual,
    [before:u8 / before_len, after:u8 / after_len], []);
stage!(carrot_saved_background, crate::reviewed_sound::background,
    [before:u8 / before_len, after:u8 / after_len, ink:u8 / ink_len], []);
stage!(carrot_saved_screen, crate::screened_sound::saved,
    [before:u8 / before_len, after:u8 / after_len, mask:u8 / mask_len, rect:u32 / rect_len], []);
stage!(carrot_isolate_screen_print, crate::screened_sound::separate,
    [page:u8 / page_len, rect:u32 / rect_len, peer:u8 / peer_len], [model:u8 / model_len, paste:u8 / paste_len]);
stage!(carrot_display_layer, crate::title_stock::display,
    [pixels:u8 / pixels_len, stride:u32 / stride_len], [low:u8 / low_len, high:u8 / high_len, order:u8 / order_len, histogram:u32 / histogram_len]);
stage!(carrot_selected_title, crate::title_stock::selected,
    [pixels:u8 / pixels_len, words:u32 / words_len, low:u8 / low_len, high:u8 / high_len, selected:u8 / selected_len], [result:u8 / result_len]);
stage!(carrot_split_title, |w,p,a,b,c,d,e,r| crate::title_stock::split(w,p,a,(b,c),d,e,r),
    [pixels:u8 / pixels_len, words:u32 / words_len, low:u8 / low_len, high:u8 / high_len, selected:u8 / selected_len, model:u8 / model_len], [result:u8 / result_len]);
