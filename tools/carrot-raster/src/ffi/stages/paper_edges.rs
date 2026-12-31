//! ABI 13, selection checks and white paper correction.
use super::{record_count, slice, span, valid_borrows};
use crate::paper_edges;

stage!(carrot_covered_ink, paper_edges::covered_ink,
    [ink:u8 / ink_len, approved:u8 / approved_len], []);
stage!(carrot_white_edges,
    |w,original,changed,protected,owner,measured,plan,result|
        paper_edges::white_edges(w,original,(changed,protected),(owner,measured),plan,result),
    [original:u8 / original_len, changed:u8 / changed_len, protected:u8 / protected_len,
     owner:u8 / owner_len, measured:u8 / measured_len, plan:u32 / words],
    [result:u8 / result_len]);
stage!(carrot_paper_drawing,
    |w,page,data,pixels,owner,balloon,print,layout,metrics|
        paper_edges::drawing::paper_drawing(w,page,(data,pixels),(owner,balloon,print),layout,metrics),
    [page:u8 / page_len, data:u8 / data_len, pixels:u8 / pixel_len,
     owner:u8 / owner_len, balloon:u8 / balloon_len, print:u8 / print_len,
     layout:u32 / words, metrics:f64 / metric_len], []);
