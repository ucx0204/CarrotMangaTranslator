//! ABI 14. Source prediction for single-use boundaries.
use super::{record_count, slice, span, valid_borrows};
use crate::repair_checks;

stage!(carrot_source_candidate, repair_checks::source_candidate,
    [src:u8 / src_len, mask:u8 / mask_len], [out:u32 / out_len]);
