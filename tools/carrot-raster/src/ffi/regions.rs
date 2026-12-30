use super::{independent, separate, slice, span};

/// # Safety
/// The host pins readable logits and two separate, writable outputs.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_detection_mask(
    logits: *const f32,
    mask: *mut u8,
    n: usize,
    width: usize,
    tail: f64,
    gain: f64,
    stats: *mut u32,
    count: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c)) = (span(logits, n), span(mask, n), span(stats, count)) else {
        return -1;
    };
    if count != 5 || !independent(&[a, b, c]) {
        return -1;
    }
    let result = unsafe {
        crate::detection_mask(
            slice::from_raw_parts(logits, n),
            width,
            tail,
            gain,
            slice::from_raw_parts_mut(mask, n),
        )
    };
    match result {
        Some(Some(info)) => {
            let r = info.bounds;
            unsafe { slice::from_raw_parts_mut(stats, count) }
                .copy_from_slice(&[info.area, r.x, r.y, r.x + r.w, r.y + r.h].map(|v| v as u32));
            1
        }
        Some(None) => 0,
        None => -1,
    }
}

/// # Safety
/// A readable mask and disjoint profile are pinned for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_mask_profile(
    src: *const u8,
    n: usize,
    width: usize,
    out: *mut f64,
    count: usize,
) -> u32 {
    let (Some(a), Some(b)) = (span(src, n), span(out, count)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    unsafe {
        crate::mask_profile(
            slice::from_raw_parts(src, n),
            width,
            slice::from_raw_parts_mut(out, count),
        ) as u32
    }
}

/// # Safety
/// Both readable planes must contain n bytes. Their ranges may coincide.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_mask_intersection(a: *const u8, b: *const u8, n: usize) -> i32 {
    if span(a, n).is_none() || span(b, n).is_none() {
        return -1;
    }
    unsafe { crate::mask_intersection(slice::from_raw_parts(a, n), slice::from_raw_parts(b, n)) }
        .map_or(-1, |v| v as i32)
}

/// # Safety
/// The target is pinned and exclusively writable for n bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_mask_union(src: *const u8, out: *mut u8, n: usize) -> u32 {
    let (Some(a), Some(b)) = (span(src, n), span(out, n)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    unsafe {
        crate::union_into(
            slice::from_raw_parts(src, n),
            slice::from_raw_parts_mut(out, n),
        ) as u32
    }
}

/// # Safety
/// The host pins three read-only masks, fifteen coordinates and a disjoint
/// eight-double result for the whole call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_lossless_cut(
    left: *const u8,
    right: *const u8,
    protected: *const u8,
    n: usize,
    request: *const f64,
    count: usize,
    dest: *mut f64,
    values: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c), Some(d), Some(e)) = (
        span(left, n),
        span(right, n),
        span(protected, n),
        span(request, count),
        span(dest, values),
    ) else {
        return -1;
    };
    if ![a, b, c, d].iter().all(|r| separate(&e, r)) {
        return -1;
    }
    unsafe {
        crate::lossless_cut(
            slice::from_raw_parts(left, n),
            slice::from_raw_parts(right, n),
            slice::from_raw_parts(protected, n),
            slice::from_raw_parts(request, count),
            slice::from_raw_parts_mut(dest, values),
        )
    }
    .map_or(-1, i32::from)
}

/// # Safety
/// One square plane and one disjoint page-relative output are pinned.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_layout_mask(
    src: *const f32,
    values: usize,
    side: usize,
    x: f64,
    y: f64,
    out: *mut f32,
    n: usize,
) -> u32 {
    let (Some(a), Some(b)) = (span(src, values), span(out, n)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    unsafe {
        crate::layout_mask(
            slice::from_raw_parts(src, values),
            side,
            [x, y],
            slice::from_raw_parts_mut(out, n),
        ) as u32
    }
}

/// # Safety
/// The logits plane is pinned and exclusively writable for n values.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_clip_logits(
    data: *mut f32,
    n: usize,
    width: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> u32 {
    if span(data, n).is_none() {
        return 0;
    }
    unsafe {
        crate::clip_logits(
            slice::from_raw_parts_mut(data, n),
            width,
            [left, top, right, bottom],
        ) as u32
    }
}

/// # Safety
/// Both writable views are pinned and exclusive to this operation.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_claim_logits(data: *mut f32, owners: *mut u8, n: usize) -> u32 {
    let (Some(a), Some(b)) = (span(data, n), span(owners, n)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    unsafe {
        crate::claim_logits(
            slice::from_raw_parts_mut(data, n),
            slice::from_raw_parts_mut(owners, n),
        ) as u32
    }
}

/// # Safety
/// The destination and disjoint readable addition are pinned for n values.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_merge_logits(data: *mut f32, more: *const f32, n: usize) -> u32 {
    let (Some(a), Some(b)) = (span(data, n), span(more, n)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    unsafe {
        crate::merge_logits(
            slice::from_raw_parts_mut(data, n),
            slice::from_raw_parts(more, n),
        ) as u32
    }
}

/// # Safety
/// The host pins inputs and two independent writable float arrays.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_ownership_field(
    logits: *const f32,
    n: usize,
    width: usize,
    plan: *const f64,
    count: usize,
    costs: *mut f32,
    distances: *mut f64,
    values: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c), Some(d)) = (
        span(logits, n),
        span(plan, count),
        span(costs, n),
        span(distances, values),
    ) else {
        return -1;
    };
    if !independent(&[a, b, c, d]) {
        return -1;
    }
    unsafe {
        crate::ownership_field(
            slice::from_raw_parts(logits, n),
            width,
            slice::from_raw_parts(plan, count),
            slice::from_raw_parts_mut(costs, n),
            slice::from_raw_parts_mut(distances, values),
        )
    }
    .map_or(-1, i32::from)
}

/// # Safety
/// The byte output is exclusive. Optional pinned costs and fields are
/// supplied together, or both null with length zero for geometry only.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_partition_mask(
    mask: *const u8,
    dest: *mut u8,
    n: usize,
    width: usize,
    plan: *const f64,
    count: usize,
    costs: *const f32,
    grid: usize,
    fields: *const f64,
    size: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c)) = (span(mask, n), span(dest, n), span(plan, count)) else {
        return -1;
    };
    if !separate(&a, &b) || !separate(&b, &c) {
        return -1;
    }
    let (costs, fields) = if costs.is_null() && fields.is_null() && grid == 0 && size == 0 {
        (&[][..], &[][..])
    } else {
        let (Some(d), Some(e)) = (span(costs, grid), span(fields, size)) else {
            return -1;
        };
        if !separate(&b, &d) || !separate(&b, &e) {
            return -1;
        }
        unsafe {
            (
                slice::from_raw_parts(costs, grid),
                slice::from_raw_parts(fields, size),
            )
        }
    };
    unsafe {
        crate::partition_mask(
            crate::Partition {
                source: slice::from_raw_parts(mask, n),
                width,
                parameters: slice::from_raw_parts(plan, count),
                costs,
                fields,
            },
            slice::from_raw_parts_mut(dest, n),
        )
    }
    .map_or(-1, |n| n as i32)
}
