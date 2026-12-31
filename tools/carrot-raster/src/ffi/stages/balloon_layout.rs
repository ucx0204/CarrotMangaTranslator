//! ABI 13 page layout stages.
use super::{record_count, slice, span, valid_borrows};
use crate::balloon_layout::mask_cache;

stage!(carrot_layout_mask_bytes, mask_cache::encoded_bytes,
    [logits:u32 / logits_len], []);
stage!(carrot_pack_layout_mask, mask_cache::encode,
    [logits:u32 / logits_len], [out:u8 / out_len]);
stage!(carrot_unpack_layout_mask, mask_cache::decode,
    [data:u8 / data_len], [logits:u32 / logits_len]);
