//! ABI 12, optional dialogue and paper stages.
use super::{record_count, slice, span, valid_borrows};
use crate::paper_detail;

stage!(carrot_workflow_flecks,
    |w,gray,mark,owner,layout,params,ink,data|
        paper_detail::workflow::flecks::workflow_flecks(w,gray,mark,owner,layout,params,(ink,data)),
    [gray:u8 / gray_len, mark:u8 / mark_len, owner:u8 / owner_len,
     layout:u32 / words, params:f64 / param_len],
    [ink:u8 / ink_len, data:u8 / data_len]);
stage!(carrot_workflow_print,
    |w,page,gray,mark,limit,layout,params,ink,data,palette|
        paper_detail::workflow::workflow_print(w,page,(gray,mark,limit),layout,params,(ink,data,palette)),
    [page:u8 / page_len, gray:u8 / gray_len, mark:u8 / mark_len, limit:u8 / limit_len,
     layout:u32 / words, params:f64 / param_len],
    [ink:u8 / ink_len, data:u8 / data_len, palette:u8 / palette_len]);
stage!(carrot_workflow_prefix, paper_detail::workflow::prefix::workflow_prefix,
    [gray:u8 / gray_len, mark:u8 / mark_len, data:u8 / data_len,
     layout:u32 / words, params:f64 / param_len],
    [holes:u8 / holes_len]);
stage!(carrot_workflow_rim,
    |w,gray,mark,owner,core,layout,params,data|
        paper_detail::workflow::rim::workflow_rim(w,gray,mark,(owner,core),layout,params,data),
    [gray:u8 / gray_len, mark:u8 / mark_len, owner:u8 / owner_len, core:u8 / core_len,
     layout:u32 / words, params:f64 / param_len],
    [data:u8 / data_len]);
stage!(carrot_flat_reading, paper_detail::flat_reading,
    [page:u8 / page_len, owner:u8 / owner_len, layout:u32 / words],
    [data:u8 / data_len, pixels:u8 / pixels_len]);
stage!(carrot_display_reading, paper_detail::lettering::display_reading,
    [page:u8 / page_len, instance:u8 / instance_len, layout:u32 / words],
    [data:u8 / data_len]);
stage!(carrot_column_reading, paper_detail::lettering::column_reading,
    [page:u8 / page_len, instance:u8 / instance_len, layout:u32 / words],
    [data:u8 / data_len]);
stage!(carrot_caption_reading,
    |w,page,instance,layout,data,limit|
        paper_detail::lettering::caption_reading(w,page,instance,layout,data,Some(limit)),
    [page:u8 / page_len, instance:u8 / instance_len, layout:u32 / words],
    [data:u8 / data_len, limit:u8 / limit_len]);
stage!(carrot_white_reading,
    |w,page,instance,layout,data|
        paper_detail::lettering::caption_reading(w,page,instance,layout,data,None),
    [page:u8 / page_len, instance:u8 / instance_len, layout:u32 / words],
    [data:u8 / data_len]);
stage!(carrot_detached_reading, paper_detail::detached::detached_reading,
    [page:u8 / page_len, text:u8 / text_len, owner:u8 / owner_len,
     layout:u32 / words, params:f64 / param_len],
    [data:u8 / data_len]);
stage!(carrot_decorated_reading,
    |w,page,owner,balloon,text,layout,params,data,rect|
        paper_detail::decorated::decorated_reading(w,page,(owner,balloon,text),layout,params,data,rect),
    [page:u8 / page_len, owner:u8 / owner_len, balloon:u8 / balloon_len,
     text:u8 / text_len, layout:u32 / words, params:f64 / param_len],
    [data:u8 / data_len, rect:u32 / rect_len]);
stage!(carrot_balloon_owned, paper_detail::lettering::balloon_owned,
    [instance:u8 / instance_len, owner:u8 / owner_len, layout:u32 / words], []);
stage!(carrot_glyph_candidates, paper_detail::glyph_candidates,
    [page:u8 / page_len, instance:u8 / instance_len, layout:u32 / words],
    [records:u32 / capacity]);
stage!(carrot_ringing_sites, paper_detail::ringing_sites,
    [page:u8 / page_len, ink:u8 / ink_len, pixels:u8 / pixels_len, data:u8 / data_len,
     layout:u32 / words],
    [sites:u32 / capacity]);
stage!(carrot_panel_crossing, paper_detail::crossing::panel_crossing,
    [page:u8 / page_len, instance:u8 / instance_len, layout:u32 / words],
    [data:u8 / data_len]);
stage!(carrot_paired_stops, paper_detail::crossing::paired_stops,
    [page:u8 / page_len, instance:u8 / instance_len, layout:u32 / words],
    [data:u8 / data_len]);
stage!(carrot_glow_reading, paper_detail::lettering::glow_reading,
    [page:u8 / page_len, instance:u8 / instance_len, owner:u8 / owner_len, layout:u32 / words],
    [data:u8 / data_len]);
stage!(carrot_dotted_reading,
    |w,page,selected,owner,balloon,text,layout,params,data,pixels|
        paper_detail::dots::dotted_reading(w,page,(selected,owner,balloon,text),layout,params,(data,pixels)),
    [page:u8 / page_len, selected:u8 / selected_len, owner:u8 / owner_len, balloon:u8 / balloon_len,
     text:u8 / text_len, layout:u32 / words, params:f64 / param_len],
    [data:u8 / data_len, pixels:u8 / pixels_len]);

stage!(carrot_gradient_banks, paper_detail::gradient_banks,
    [page:u8 / page_len, layout:u32 / words], [banks:u8 / bank_len]);

stage!(carrot_gradient_patch, paper_detail::gradient::gradient_patch,
    [page:u8 / page_len, layout:u32 / words, banks:u8 / bank_len],
    [pixels:u8 / pixels_len, data:u8 / data_len]);

stage!(carrot_clip_selected_paper,
    |w,page,pixels,layout,owner,data|
        crate::paper_patch::clip_mask(w,page,None,pixels,layout,owner,data),
    [page:u8 / page_len, pixels:u8 / pixels_len, layout:u32 / words, owner:u8 / owner_len],
    [data:u8 / data_len]);

stage!(carrot_gradient_reading,
    |w,page,plan,banks,pixels,residual,ink,data,stats|
        paper_detail::gradient_reading(w,page,plan,banks,paper_detail::GradientReview{pixels,residual,ink,data,stats}),
    [page:u8 / page_len, layout:u32 / words, banks:u8 / bank_len],
    [pixels:u8 / pixels_len, residual:u8 / residual_len, ink:u8 / ink_len, data:u8 / data_len, stats:f64 / stat_len]);
