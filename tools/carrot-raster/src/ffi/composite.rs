use super::{Range, independent, record_count, separate, slice, span};

/// # Safety
/// The host pins a table of rectangles and exclusive row storage.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_alpha_plan(
    width: usize,
    height: usize,
    frames: *const u32,
    count: usize,
    rows: *mut u32,
    size: usize,
) -> i32 {
    let (Some(a), Some(b)) = (span(frames, count), span(rows, size)) else {
        return -1;
    };
    if !separate(&a, &b) {
        return -1;
    }
    // SAFETY: pinned and disjoint input and output words.
    unsafe {
        record_count(crate::plan_alpha(
            width,
            height,
            slice::from_raw_parts(frames, count),
            slice::from_raw_parts_mut(rows, size),
        ))
    }
}

// An absent optional mask is exactly (null, 0). A nonempty mask must be
// disjoint from any mutable destination. Read-only masks may coincide.
fn readable_mask(p: *const u8, n: usize, out: &Range<usize>) -> bool {
    (n == 0 && p.is_null()) || span(p, n).is_some_and(|src| separate(&src, out))
}

/// # Safety
/// A non-null pointer must be valid for n bytes for the pinned call.
unsafe fn optional_mask<'a>(p: *const u8, n: usize) -> Option<&'a [u8]> {
    if p.is_null() {
        return None;
    }
    // SAFETY: the caller has checked readable_mask.
    Some(unsafe { slice::from_raw_parts(p, n) })
}

/// # Safety
/// All input buffers, including optional masks, are pinned. Only the
/// weight plane is writable. It must be discarded on a zero result.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_alpha_layer(
    plan: *const u32,
    count: usize,
    rows: *const u32,
    size: usize,
    weights: *mut f32,
    slots: usize,
    core: *const u8,
    pixels: usize,
    allowed: *const u8,
    region: usize,
    mask: *const u8,
    page: usize,
) -> u32 {
    let (Some(a), Some(b), Some(dst), Some(c)) = (
        span(plan, count),
        span(rows, size),
        span(weights, slots),
        span(core, pixels),
    ) else {
        return 0;
    };
    if count != 10
        || ![a, b, c].iter().all(|r| separate(r, &dst))
        || !readable_mask(allowed, region, &dst)
        || !readable_mask(mask, page, &dst)
    {
        return 0;
    }
    // SAFETY: the plan has exactly ten valid words.
    let fields = unsafe { slice::from_raw_parts(plan, count) };
    let (Some(bounds), Some(frame)) = (crate::Rect::read(fields), crate::Rect::read(&fields[4..]))
    else {
        return 0;
    };
    // SAFETY: all pinned sources checked against the exclusive weight plane.
    unsafe {
        let layer = crate::Layer {
            core: slice::from_raw_parts(core, pixels),
            bounds,
            frame,
            allowed: optional_mask(allowed, region),
            feather: fields[9] as usize,
        };
        crate::accumulate_alpha(
            fields[8] as usize,
            slice::from_raw_parts(rows, size),
            slice::from_raw_parts_mut(weights, slots),
            optional_mask(mask, page),
            layer,
        )
        .is_some() as u32
    }
}

/// # Safety
/// The host pins both BGRA arrays, the compact alpha map and the optional
/// ownership mask. Only the original bitmap is writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_blend_sparse(
    bitmap: *mut u8,
    generated: *const u8,
    bytes: usize,
    width: usize,
    rows: *const u32,
    size: usize,
    weights: *const f32,
    slots: usize,
    mask: *const u8,
    pixels: usize,
) -> u32 {
    let (Some(dst), Some(src), Some(a), Some(b)) = (
        span(bitmap, bytes),
        span(generated, bytes),
        span(rows, size),
        span(weights, slots),
    ) else {
        return 0;
    };
    if ![src, a, b].iter().all(|p| separate(p, &dst)) || !readable_mask(mask, pixels, &dst) {
        return 0;
    }
    // SAFETY: the exclusive destination does not overlap any input.
    unsafe {
        crate::blend_sparse(
            slice::from_raw_parts_mut(bitmap, bytes),
            slice::from_raw_parts(generated, bytes),
            width,
            slice::from_raw_parts(rows, size),
            slice::from_raw_parts(weights, slots),
            optional_mask(mask, pixels),
        ) as u32
    }
}

/// # Safety
/// The two pinned BGRA arrays and binary mask must not alias.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_blend_binary(
    bitmap: *mut u8,
    generated: *const u8,
    bytes: usize,
    mask: *const u8,
    pixels: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (
        span(bitmap, bytes),
        span(generated, bytes),
        span(mask, pixels),
    ) else {
        return 0;
    };
    if !independent(&[a, b, c]) {
        return 0;
    }
    // SAFETY: checked all spans before constructing slices.
    unsafe {
        crate::blend_binary(
            slice::from_raw_parts_mut(bitmap, bytes),
            slice::from_raw_parts(generated, bytes),
            slice::from_raw_parts(mask, pixels),
        ) as u32
    }
}

/// # Safety
/// The page is pinned and writable. All other views, including the
/// optional write constraint, remain readable until this function returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_blend_patch(
    bitmap: *mut u8,
    bytes: usize,
    generated: *const u8,
    size: usize,
    mask: *const u8,
    pixels: usize,
    allowed: *const u8,
    limit: usize,
    plan: *const u32,
    count: usize,
) -> u32 {
    let (Some(dst), Some(src), Some(a), Some(b)) = (
        span(bitmap, bytes),
        span(generated, size),
        span(mask, pixels),
        span(plan, count),
    ) else {
        return 0;
    };
    if count != 11
        || ![src, a, b].iter().all(|p| separate(p, &dst))
        || !readable_mask(allowed, limit, &dst)
    {
        return 0;
    }
    // SAFETY: checked length, alignment and separation from the page.
    let data = unsafe { slice::from_raw_parts(plan, count) };
    let (Some(bounds), Some(write)) = (crate::Rect::read(data), crate::Rect::read(&data[4..]))
    else {
        return 0;
    };
    if data[10] > 1 {
        return 0;
    }
    // SAFETY: only the page is borrowed for writing.
    unsafe {
        let patch = crate::Patch {
            width: data[8] as usize,
            generated: slice::from_raw_parts(generated, size),
            bounds,
            write,
            mask: slice::from_raw_parts(mask, pixels),
            allowed: optional_mask(allowed, limit),
            feather: data[9] as usize,
            generated_alpha: data[10] != 0,
        };
        crate::blend_patch(slice::from_raw_parts_mut(bitmap, bytes), patch) as u32
    }
}

/// # Safety
/// The mask and output must be disjoint pinned byte buffers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_dilate_square(
    mask: *const u8,
    output: *mut u8,
    pixels: usize,
    width: usize,
    radius: usize,
) -> u32 {
    let (Some(src), Some(dst)) = (span(mask, pixels), span(output, pixels)) else {
        return 0;
    };
    if !separate(&src, &dst) {
        return 0;
    }
    // SAFETY: disjoint validated ranges.
    unsafe {
        crate::dilate_square(
            slice::from_raw_parts(mask, pixels),
            width,
            radius,
            slice::from_raw_parts_mut(output, pixels),
        ) as u32
    }
}
