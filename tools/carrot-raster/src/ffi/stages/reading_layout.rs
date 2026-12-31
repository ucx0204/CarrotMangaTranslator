//! ABI 11 reading layout operations.
use super::{record_count, slice, span, valid_borrows};
use crate::reading_layout::{
    grid, hayai, owner_window, source_affinity, source_lines, source_pitch,
};

stage!(carrot_source_line_faces, source_lines::line_faces,
    [mask:u8 / mask_len, plan:u32 / plan_len], [faces:f64 / faces_len]);
stage!(carrot_source_component_affinity, source_affinity::component_affinity,
    [mask:u8 / mask_len, plan:u32 / plan_len], [observations:f64 / observations_len]);
stage!(carrot_source_major_pitch, source_pitch::major_pitch,
    [mask:u8 / mask_len, plan:u32 / plan_len], [bands:f64 / bands_len]);

stage!(carrot_reading_mask, grid::reading_mask,
    [logits:f32 / logits_len, parameters:f64 / parameters_len],
    [scratch:u8 / scratch_len, packed:u8 / packed_len, stats:f64 / stats_len]);
stage!(carrot_reading_regions, hayai::reading_regions,
    [packed:u8 / packed_len, rows:f64 / rows_len, plan:f64 / plan_len],
    [out:f64 / out_len]);

stage!(carrot_reading_owner_field, owner_window::owner_field,
    [packed:u8 / packed_len, frame:u32 / frame_len, stats:f64 / stats_len, plan:f64 / plan_len],
    [costs:f32 / costs_len, distances:f64 / distances_len]);
stage!(carrot_reading_owner_clip, owner_window::owner_clip,
    [source:u8 / source_len, origin:u32 / origin_len, parameters:f64 / parameters_len, costs:f32 / costs_len, fields:f64 / fields_len],
    [out:u8 / out_len]);
