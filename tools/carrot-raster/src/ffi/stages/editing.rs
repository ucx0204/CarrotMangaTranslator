//! ABI 12 page editing and compositing.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_restore_backdrop, crate::backdrop::restore,
    [page:u8 / page_len, plan:u32 / plan_len, ink:u8 / ink_len, open:u8 / open_len], [pixels:u8 / pixels_len]);
stage!(carrot_restore_speed_lines, crate::speed_lines::restore,
    [gray:u8 / gray_len, ink:u8 / ink_len, open:u8 / open_len], [data:u8 / data_len, pixels:u8 / pixels_len]);
stage!(carrot_reading_proof, crate::reading_proof::read,
    [original:u8 / original_len, pixels:u8 / pixels_len, stencil:u8 / stencil_len, owner:u8 / owner_len], [out:u32 / out_len]);
stage!(carrot_balloon_aside, crate::balloon_aside::select,
    [gray:u8 / gray_len, print:u8 / print_len, owner:u8 / owner_len, peers:u8 / peers_len, params:u32 / params_len], [out:u8 / out_len]);
stage!(carrot_caption_residue, crate::caption_residue::check,
    [original:u8 / original_len, pixels:u8 / pixels_len, stencil:u8 / stencil_len, owner:u8 / owner_len, plan:u32 / plan_len], []);
stage!(carrot_crop_planes, crate::owned_crop::crop_planes,
    [input:u8 / input_len, core:u8 / core_len, plan:u32 / plan_len], [local:u8 / local_len, validation:u8 / validation_len]);
stage!(carrot_blend_owned_crop, crate::owned_crop::blend_owned_crop,
    [generated:u8 / generated_len, core:u8 / core_len, allowed:u8 / allowed_len, plan:u32 / plan_len], [bitmap:u8 / bitmap_len]);
stage!(carrot_flat_candidate, crate::flat_candidate::flat_candidate,
    [source:u8 / source_len, constraint:u8 / constraint_len, core:u8 / core_len, plan:u32 / plan_len], [generated:u8 / generated_len, context:u8 / context_len]);
stage!(carrot_resize_model_frame, crate::model_resize::resize_model_frame,
    [source:u8 / source_len, plan:u32 / plan_len], [output:u8 / output_len]);
stage!(carrot_select_edit, crate::edit_selection::select_edit,
    [protected:u8 / protected_len, plan:u32 / plan_len], [selected:u8 / selected_len, counts:u32 / counts_len]);
stage!(carrot_edit_overlay, crate::edit_selection::edit_overlay,
    [selected:u8 / selected_len, protected:u8 / protected_len], [output:u8 / output_len]);
stage!(carrot_caption_outlines, crate::printed_strokes::caption_outlines,
    [page:u8 / page_len, shape:u32 / shape_len, size:f64 / size_len], [out:f64 / out_len]);
stage!(carrot_restore_scene_lines, crate::scene_lines::restore_scene_lines,
    [source:u8 / source_len, mask:u8 / mask_len], [output:u8 / output_len]);
stage!(carrot_print_shade, crate::print_shade::print_shade,
    [gray:u8 / gray_len, mark:u8 / mark_len, owner:u8 / owner_len, plan:u32 / plan_len], [masks:u8 / masks_len, pixels:u8 / pixels_len]);
stage!(carrot_loose_print, crate::print_shade::loose::loose_print,
    [gray:u8 / gray_len, mark:u8 / mark_len, plan:u32 / plan_len], [masks:u8 / masks_len]);
stage!(carrot_editor_preview, crate::editor_layers::preview,
    [before:u8 / before_len, after:u8 / after_len, owner:u8 / owner_len, plan:u32 / plan_len], [crop:u8 / crop_len]);
stage!(carrot_editor_stamp, crate::editor_layers::stamp,
    [crop:u8 / crop_len, snapshot:u8 / snapshot_len, plan:u32 / plan_len], [page:u8 / page_len, changed:u8 / changed_len]);

stage!(carrot_print_notes,
    |w,gray,mark,owner,plan,data,rgb,indices|crate::print_shade::notes::complete(w,gray,mark,owner,plan,(data,rgb),indices),
    [gray:u8 / gray_len,mark:u8 / mark_len, owner:u8 / owner_len, plan:u32 / plan_len,data:u8 / data_len,rgb:u8 / rgb_len],
    [indices:u32 / indices_len]);

stage!(carrot_copied_strokes,
    |w,result,page_mask,gray,owner,print,layout,size,ink,cell|
        crate::dialogue_fields::copied_strokes(w,(result,page_mask),gray,(owner,print),layout,size,(ink,cell)),
    [result:u8 / result_len, page_mask:u8 / mask_len, gray:u8 / gray_len, owner:u8 / owner_len,
     print:u8 / print_len, layout:u32 / words, size:f64 / sizes],
    [ink:u8 / ink_len, cell:u32 / cell_len]);
stage!(carrot_screen_plate,
    |w,original,result,checked,hard,model,text,composite,free,layout,layers|
        crate::dialogue_fields::screen_plate(w,(original,result),[checked,hard,model,text],composite,free,layout,layers),
    [original:u8 / original_len, result:u8 / result_len, checked:u8 / checked_len, hard:u8 / hard_len,
     model:u8 / model_len, text:u8 / text_len, composite:u8 / composite_len, free:u8 / free_len, layout:u32 / words],
    [layers:u8 / layers_len]);
stage!(carrot_print_fade, crate::print_shade::fade::print_fade,
    [gray:u8 / gray_len, mark:u8 / mark_len, plan:u32 / plan_len, ink:u8 / ink_len, data:u8 / data_len], [tones:u8 / tones_len]);

stage!(carrot_dark_stock, crate::title_stock::palette::dark_stock,
    [src:u8 / src_len, mask:u8 / mask_len], []);
stage!(carrot_display_bins, crate::title_stock::palette::display_bins,
    [src:u8 / src_len, mask:u8 / mask_len], [bins:u32 / bin_count]);
stage!(carrot_balloon_opacity, crate::balloon_opacity::balloon_opacity,
    [original:u8 / original_len, decoded:u8 / decoded_len, owner:u8 / owner_len, core:u8 / core_len, spec:u32 / spec_len], [pixels:u8 / pixels_len]);
