//! ABI 15: direct CPU sampling in the installed editorial font worker.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_editorial_regions, crate::editorial::regions,
    [mask:u8 / pixels, gray:u8 / gray_len, plan:u32 / fields],
    [boxes:u32 / words, levels:f64 / level_count]);

stage!(carrot_editorial_impressions, crate::editorial::impressions,
    [mask:u8 / pixels, plan:u32 / fields],
    [boxes:u32 / words, costs:f64 / scores]);

stage!(carrot_editorial_strokes, crate::editorial::strokes,
    [tile:u8 / size, mask:u8 / pixels, dist:f32 / padded], [out:f64 / features]);
