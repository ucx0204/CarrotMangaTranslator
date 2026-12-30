use super::{independent, separate, slice, span};

/// # Safety
/// Caller pins one readable index list and a disjoint writable plan.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_poisson_plan(
    positions: *const i32,
    n: usize,
    width: usize,
    plan: *mut i32,
    words: usize,
) -> u32 {
    let (Some(a), Some(b)) = (span(positions, n), span(plan, words)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    unsafe {
        crate::poisson_plan(
            slice::from_raw_parts(positions, n),
            width,
            slice::from_raw_parts_mut(plan, words),
        )
    }
    .unwrap_or(0) as u32
}

/// # Safety
/// Caller pins an immutable plan and constraints, and an exclusive channel.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_poisson_step(
    plan: *const i32,
    words: usize,
    values: *mut f32,
    rhs: *const f32,
    n: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c)) = (span(plan, words), span(values, n), span(rhs, n)) else {
        return -1;
    };
    if !independent(&[a, b, c]) {
        return -1;
    }
    unsafe {
        crate::poisson_step(
            slice::from_raw_parts(plan, words),
            slice::from_raw_parts_mut(values, n),
            slice::from_raw_parts(rhs, n),
        )
    }
    .map_or(-1, i32::from)
}

/// # Safety
/// The host pins two read-only planes and a separate writable output.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_follow_ink(
    guide: *const u8,
    ink: *const u8,
    out: *mut u8,
    n: usize,
    width: usize,
    stroke: f64,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (span(guide, n), span(ink, n), span(out, n)) else {
        return 0;
    };
    if !separate(&a, &c) || !separate(&b, &c) {
        return 0;
    }
    unsafe {
        crate::follow_ink(
            slice::from_raw_parts(guide, n),
            slice::from_raw_parts(ink, n),
            width,
            stroke,
            slice::from_raw_parts_mut(out, n),
        ) as u32
    }
}

/// # Safety
/// The guide is read-only. The caller gives exclusive access to the layer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_align_ink(
    guide: *const u8,
    layer: *mut u8,
    bytes: usize,
    width: usize,
    contrast: f64,
) -> i32 {
    let (Some(a), Some(b)) = (span(guide, bytes), span(layer, bytes)) else {
        return -1;
    };
    if !separate(&a, &b) {
        return -1;
    }
    unsafe {
        crate::align_ink(
            slice::from_raw_parts(guide, bytes),
            slice::from_raw_parts_mut(layer, bytes),
            width,
            contrast,
        )
    }
    .map_or(-1, i32::from)
}

/// # Safety
/// Both alpha planes are pinned for n bytes with a separate output.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_grow_alpha(
    source: *const u8,
    target: *mut u8,
    n: usize,
    width: usize,
    radius: usize,
) -> u32 {
    let (Some(a), Some(b)) = (span(source, n), span(target, n)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    unsafe {
        crate::grow_alpha(
            slice::from_raw_parts(source, n),
            width,
            radius,
            slice::from_raw_parts_mut(target, n),
        ) as u32
    }
}
