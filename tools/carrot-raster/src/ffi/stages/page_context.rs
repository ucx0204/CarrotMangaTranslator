//! ABI 14 local reading and context images.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_mark_reading, crate::page_context::mark_reading,
    [plan:u32 / plan_len], [pixels:u8 / pixels_len]);
stage!(carrot_title_reading, crate::page_context::title_reading,
    [src:u8 / src_len, plan:u32 / plan_len], []);
stage!(carrot_reading_strokes, crate::page_context::reading_strokes,
    [src:u8 / src_len, plan:u32 / plan_len], [out:u8 / out_len]);
