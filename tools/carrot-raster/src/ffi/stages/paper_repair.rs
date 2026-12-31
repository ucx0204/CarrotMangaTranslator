//! ABI 11 paper repair operations.
use super::{record_count, slice, span, valid_borrows};
use crate::paper_repair::{caption, column, ellipsis, hatch, jpeg, repeat, rim, shade};

stage!(carrot_clipped_balloon,
    |w,page,ink,owner,balloon,plan,params,out|
        column::repair(w,page,(ink,owner,balloon),plan,params,out),
    [page:u8 / page_len, ink:u8 / ink_len, owner:u8 / owner_len, balloon:u8 / balloon_len, plan:u32 / plan_len, params:f64 / params_len],
    [out:u8 / out_len]);

stage!(carrot_caption_end,
    |w,page,model,allowed,current,plan,params,out|
        caption::complete(w,page,(model,allowed,current),plan,params,out),
    [page:u8 / page_len, model:u8 / model_len, allowed:u8 / allowed_len, current:u8 / current_len, plan:u32 / plan_len, params:f64 / params_len],
    [out:u8 / out_len]);

stage!(carrot_shaded_stock,
    |w,gray,paper,ink,plan,text,border,distance,pixels,residual|
        shade::measure(w,gray,paper,ink,plan,shade::Plate{text,border,distance,pixels,residual}),
    [gray:u8 / gray_len, paper:u8 / paper_len, ink:u8 / ink_len, plan:u32 / plan_len],
    [text:u8 / text_len, border:u8 / border_len, distance:f32 / distance_len, pixels:u8 / pixels_len, residual:u8 / residual_len]);

stage!(carrot_paper_periods, repeat::periods,
    [src:u8 / src_len, rect:u32 / rect_len], [periods:u32 / periods_len]);
stage!(carrot_repeat_patch, repeat::patch,
    [src:u8 / src_len, plan:u32 / plan_len], [data:u8 / data_len, pixels:u8 / pixels_len]);
stage!(carrot_jpeg_cast, jpeg::cast,
    [bitmap:u8 / bitmap_len, ink:u8 / ink_len, pixels:u8 / pixels_len, data:u8 / data_len, offsets:u8 / offsets_len, plan:u32 / plan_len], []);

stage!(carrot_rim_stock, rim::stock,
    [bitmap:u8 / bitmap_len, owner:u8 / owner_len, plan:u32 / plan_len],
    [tone:u8 / tone_len]);
stage!(carrot_rim_letters, rim::letters,
    [tone:u8 / tone_len, owner:u8 / owner_len, text:u8 / text_len, plan:u32 / plan_len, params:f64 / params_len],
    [data:u8 / data_len]);

stage!(carrot_balloon_ellipsis, ellipsis::register,
    [bitmap:u8 / bitmap_len, instance:u8 / instance_len, paper:u8 / paper_len, plan:u32 / plan_len],
    [data:u8 / data_len]);

stage!(carrot_hatched_dialogue,
    |w,gray,dist,energy,core,owner,balloon,plan,params,allowed,pixels| hatch::dialogue(w,(gray,dist,energy),(core,owner,balloon),plan,params,allowed,pixels),
    [gray:u8 / gray_len, dist:f32 / dist_len, energy:f32 / energy_len, core:u8 / core_len, owner:u8 / owner_len, balloon:u8 / balloon_len, plan:u32 / plan_len, params:f64 / params_len],
    [allowed:u8 / allowed_len, pixels:u8 / pixels_len]);
stage!(carrot_hatched_brush,
    |w,gray,clean,risk,sel,rect,params,decoded,out| hatch::brush(w,(gray,clean,risk),sel,rect,params,decoded,out),
    [gray:u8 / gray_len, clean:u8 / clean_len, risk:u8 / risk_len, sel:u8 / sel_len, rect:u32 / rect_len, params:f64 / params_len, decoded:u8 / decoded_len],
    [out:u8 / out_len]);
