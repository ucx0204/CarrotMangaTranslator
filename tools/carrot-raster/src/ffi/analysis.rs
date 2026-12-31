use super::{independent, separate, slice, span};

/// # Safety
/// Pin a readable page, two separate byte planes and two summary values.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_fit_paper(
    page: *const u8,
    bytes: usize,
    stride: usize,
    width: usize,
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    output: *mut u8,
    length: usize,
    errors: *mut u8,
    pixels: usize,
    summary: *mut f64,
    count: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c), Some(d)) = (
        span(page, bytes),
        span(output, length),
        span(errors, pixels),
        span(summary, count),
    ) else {
        return -1;
    };
    if count != 2 || !independent(&[a, b, c, d]) {
        return -1;
    }
    // SAFETY: the exclusively writable outputs have validated lengths and alignment.
    unsafe {
        crate::fit_paper(
            slice::from_raw_parts(page, bytes),
            stride,
            width,
            [x, y, w, h],
            slice::from_raw_parts_mut(output, length),
            slice::from_raw_parts_mut(errors, pixels),
            &mut *summary.cast::<[f64; 2]>(),
        )
        .map_or(-1, i32::from)
    }
}

/// # Safety
/// Tone and output are separate pinned planes of exactly pixels bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_printed_pigment(
    tone: *const u8,
    pixels: usize,
    width: usize,
    output: *mut u8,
) -> i32 {
    let (Some(src), Some(dst)) = (span(tone, pixels), span(output, pixels)) else {
        return -1;
    };
    if !separate(&src, &dst) {
        return -1;
    }
    // SAFETY: valid, non-overlapping views are kept live by the caller.
    unsafe {
        crate::printed_pigment(
            slice::from_raw_parts(tone, pixels),
            width,
            slice::from_raw_parts_mut(output, pixels),
        )
        .map_or(-1, i32::from)
    }
}

/// # Safety
/// Two non-overlapping mask planes and eight read-only frame words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_project_mask(
    source: *const u8,
    pixels: usize,
    output: *mut u8,
    size: usize,
    frames: *const u32,
    count: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (
        span(source, pixels),
        span(output, size),
        span(frames, count),
    ) else {
        return 0;
    };
    if count != 8 || !independent(&[a, b, c]) {
        return 0;
    }
    // SAFETY: frames is aligned, readable and separate from both planes.
    let plan = unsafe { slice::from_raw_parts(frames, count) };
    let (Some(src), Some(dst)) = (crate::Rect::read(plan), crate::Rect::read(&plan[4..])) else {
        return 0;
    };
    // SAFETY: checked address ranges. The caller pins both arrays.
    unsafe {
        crate::project_mask(
            slice::from_raw_parts(source, pixels),
            src,
            dst,
            slice::from_raw_parts_mut(output, size),
        ) as u32
    }
}

/// # Safety
/// Frame contains four writable words. No aliases to the source plane.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_mask_bounds(
    source: *const u8,
    pixels: usize,
    width: usize,
    frame: *mut u32,
    count: usize,
) -> i32 {
    let (Some(a), Some(b)) = (span(source, pixels), span(frame, count)) else {
        return -1;
    };
    if count != 4 || !separate(&a, &b) {
        return -1;
    }
    // SAFETY: both byte spans are nonempty and separate.
    let (mask, words) = unsafe {
        (
            slice::from_raw_parts(source, pixels),
            slice::from_raw_parts_mut(frame, count),
        )
    };
    let Some(crop) = crate::Rect::read(words) else {
        return -1;
    };
    match crate::mask_bounds(mask, width, crop) {
        Some(Some(rect)) => {
            words.copy_from_slice(&[rect.x as u32, rect.y as u32, rect.w as u32, rect.h as u32]);
            1
        }
        Some(None) => 0,
        None => -1,
    }
}

/// # Safety
/// The host pins the logit grid, an exclusive output mask and fifteen
/// words for both rectangles and the strip, plus an optional column pair.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_instance_mask(
    logits: *const f32,
    values: usize,
    output: *mut u8,
    size: usize,
    params: *const u32,
    count: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c)) = (
        span(logits, values),
        span(output, size),
        span(params, count),
    ) else {
        return -1;
    };
    if !matches!(count, 15 | 17) || !independent(&[a, b, c]) {
        return -1;
    }
    // SAFETY: validated pinned, disjoint spans and scalar alignment.
    let plan = unsafe { slice::from_raw_parts(params, count) };
    let (Some(bounds), Some(clip), Some(grid)) = (
        crate::Rect::read(plan),
        crate::Rect::read(&plan[4..]),
        crate::InstanceGrid::read(&plan[8..15]),
    ) else {
        return -1;
    };
    // SAFETY: no mutable alias of either pinned input.
    unsafe {
        crate::windows::project_instance::<true>(
            slice::from_raw_parts(logits, values),
            grid,
            bounds,
            clip,
            &plan[15..],
            slice::from_raw_parts_mut(output, size),
        )
        .map_or(-1, i32::from)
    }
}

/// # Safety
/// The host pins the strided crop, ten frame words, and two exclusive outputs.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_flat_dialogue(
    page: *const u8,
    bytes: usize,
    plan: *const u32,
    count: usize,
    mask: *mut u8,
    pixels: usize,
    color: *mut u8,
    channels: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c), Some(d)) = (
        span(page, bytes),
        span(plan, count),
        span(mask, pixels),
        span(color, channels),
    ) else {
        return -1;
    };
    if count != 10 || !independent(&[a, b, c, d]) {
        return -1;
    }
    let plan = unsafe { slice::from_raw_parts(plan, count) };
    let (Some(bounds), Some(word), Ok(chroma)) = (
        crate::Rect::read(plan),
        crate::Rect::read(&plan[4..]),
        u8::try_from(plan[9]),
    ) else {
        return -1;
    };
    unsafe {
        crate::flat_dialogue(
            slice::from_raw_parts(page, bytes),
            plan[8] as usize,
            bounds,
            word,
            chroma,
            slice::from_raw_parts_mut(mask, pixels),
            slice::from_raw_parts_mut(color, channels),
        )
    }
    .map_or(-1, i32::from)
}

/// # Safety
/// The mask and luminance arrays are pinned and readable, with a separate output plane.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_printed_keyline(
    instance: *const u8,
    tone: *const f32,
    output: *mut u8,
    pixels: usize,
    width: usize,
    sound: u32,
) -> i32 {
    let (Some(a), Some(b), Some(c)) = (
        span(instance, pixels),
        span(tone, pixels),
        span(output, pixels),
    ) else {
        return -1;
    };
    if sound > 1 || !separate(&a, &c) || !separate(&b, &c) {
        return -1;
    }
    unsafe {
        crate::printed_keyline(
            slice::from_raw_parts(instance, pixels),
            slice::from_raw_parts(tone, pixels),
            width,
            sound == 1,
            slice::from_raw_parts_mut(output, pixels),
        )
    }
    .map_or(-1, i32::from)
}
