//! ABI 12 reading geometry.
use super::{record_count, slice, span, valid_borrows};
use crate::reading_geometry::{
    claims, font_measure, font_support, font_window, padding, shared_balloon, strip,
};

stage!(carrot_reading_balloon_group, shared_balloon::shared_balloon,
    [logits:f32 / logits_len, frame:u32 / frame_len, data:f64 / data_len,
    claims:u8 / claims_len], [pairs:u32 / pairs_len, reports:f64 / reports_len]);

stage!(carrot_bubble_padding, padding::bubble_padding,
    [packed:f64 / packed_len], [out:f64 / out_len]);

stage!(carrot_bubble_claims, claims::bubble_claims,
    [packed:u8 / packed_len, frame:u32 / frame_len, stats:f64 / stats_len,
    plan:f64 / plan_len], [out:u8 / out_len]);

stage!(carrot_claimed_pixels, claims::claimed_pixels,
    [mask:u8 / mask_len, origin:u32 / origin_len, plan:f64 / plan_len,
    claims:u8 / claims_len], [out:u8 / out_len]);

stage!(carrot_font_support, font_support::font_support,
    [page:u8 / page_len, frame:u32 / frame_len],
    [threshold:u32 / threshold_len, values:f32 / values_len]);

stage!(carrot_font_window, font_window::font_window,
    [page:u8 / page_len, mask:u8 / mask_len, frame:u32 / frame_len,
    across:f64 / across_len, down:f64 / down_len], [out:f32 / out_len]);

stage!(carrot_reading_strip_mask, crate::reading_layout::grid::reading_strip_mask,
    [logits:f32 / logits_len, frame:u32 / frame_len, parameters:f64 / parameters_len],
    [scratch:u8 / scratch_len, packed:u8 / packed_len, stats:f64 / stats_len]);

stage!(carrot_strip_rows, strip::strip_rows,
    [logits:f32 / logits_len], [interval:u32 / interval_len]);

stage!(carrot_strip_gutter, strip::strip_gutter,
    [bitmap:u8 / bitmap_len, plan:u32 / plan_len], []);

stage!(carrot_source_trial, crate::reading_layout::source_affinity::source_trial,
    [mask:u8 / mask_len, plan:u32 / plan_len], [out:f64 / out_len]);

stage!(carrot_font_measure, font_measure::font_measure,
    [page:u8 / page_len, frame:u32 / frame_len],
    [mask:u8 / mask_len, report:f64 / report_len]);
