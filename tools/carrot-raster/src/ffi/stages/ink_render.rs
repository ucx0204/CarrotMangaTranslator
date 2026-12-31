//! ABI 13 lettering operations.
use super::{record_count, slice, span, valid_borrows};

stage!(carrot_ink_impressions, crate::ink_render::impressions,
    [src:u8 / src_len, visible:u8 / visible_len, spec:u32 / spec_len, geometry:f64 / geometry_len],
    [out:u8 / out_len]);
stage!(carrot_ink_guide, crate::ink_render::paint::guide,
    [mask:u8 / mask_len, values:u8 / values_len, spec:u32 / spec_len],
    [out:u8 / out_len]);
stage!(carrot_ink_paint,
    |w,mask,values,spec,settings,model,distances,out|
        crate::ink_render::paint::paint(w,mask,values,(spec,settings),model,distances,out),
    [mask:u8 / mask_len, values:u8 / values_len, spec:u32 / spec_len, settings:f64 / settings_len,
     model:u8 / model_len, distances:u16 / distances_len],
    [out:u8 / out_len]);
