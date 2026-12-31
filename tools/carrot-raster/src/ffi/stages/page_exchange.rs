//! ABI 13 model references and page exchange.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_control_color, crate::page_exchange::control_color,
    [src:u8 / src_len, plan:u32 / plan_len], [out:u8 / out_len]);
stage!(carrot_preview_gray, crate::page_exchange::preview_gray,
    [rgba:u8 / rgba_len], [rows:u8 / rows_len]);
stage!(carrot_repair_seed, crate::page_exchange::repair::repair_seed,
    [source:u8 / source_len, repaired:u8 / repaired_len, permission:u8 / permission_len, mark:u8 / mark_len], [seed:u8 / seed_len, limits:f64 / limits_len]);
stage!(carrot_repair_opacity, crate::page_exchange::repair::repair_opacity,
    [core:u8 / core_len, permission:u8 / permission_len, selection:u8 / selection_len, mark:u8 / mark_len, plan:u32 / plan_len], [opacity:f64 / opacity_len]);
stage!(carrot_background_weights, crate::page_exchange::repair::background_weights,
    [mask:u8 / mask_len, plan:u32 / plan_len], [out:f64 / out_len]);
stage!(carrot_repair_tone, crate::page_exchange::tone::repair_tone,
    [original:u8 / original_len, generated:u8 / generated_len, excluded:u8 / excluded_len], [output:u8 / output_len, records:u32 / records_len]);
stage!(carrot_registration_report, crate::registration::report::registration_report,
    [source:u8 / source_len, generated:u8 / generated_len, frame:u32 / frame_len, mask:u8 / mask_len], [transform:f64 / transform_len, report:f64 / report_len]);
