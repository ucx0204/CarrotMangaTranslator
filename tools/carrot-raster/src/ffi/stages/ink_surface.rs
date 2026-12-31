//! ABI 14 lettering reference and display surfaces.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_ink_fit_reference, crate::ink_surface::fit_reference,
    [rows:u8 / rows_len, layout:u32 / layout_len],
    [paper:u8 / paper_len, canvas:u8 / canvas_len]);
stage!(carrot_ink_resize_layer, crate::ink_surface::resize_layer,
    [src:u8 / src_len, shape:u32 / shape_len],
    [out:u8 / out_len]);
