use super::{Range, separate, slice, span};

fn optional<T>(p: *const T, n: usize, dest: &Range<usize>) -> bool {
    (n == 0 && p.is_null()) || span(p, n).is_some_and(|r| separate(&r, dest))
}

/// # Safety
/// The host pins two float images, a four-word rectangle and optional
/// permission mask, with a disjoint fit result.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_fit_registration(
    source: *const f32,
    generated: *const f32,
    n: usize,
    width: usize,
    frame: *const u32,
    count: usize,
    mask: *const u8,
    pixels: usize,
    output: *mut f64,
    size: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c), Some(out)) = (
        span(source, n),
        span(generated, n),
        span(frame, count),
        span(output, size),
    ) else {
        return 0;
    };
    if count != 4 || ![a, b, c].iter().all(|r| separate(&out, r)) || !optional(mask, pixels, &out) {
        return 0;
    }
    unsafe {
        let Some(rect) = crate::Rect::read(slice::from_raw_parts(frame, count)) else {
            return 0;
        };
        let permission = (pixels > 0).then(|| slice::from_raw_parts(mask, pixels));
        crate::fit_registration(
            slice::from_raw_parts(source, n),
            slice::from_raw_parts(generated, n),
            width,
            rect,
            permission,
            slice::from_raw_parts_mut(output, size),
        ) as u32
    }
}

/// # Safety
/// All inputs stay pinned until return. Base is exclusively writable,
/// including when the optional mask and opacity planes are present.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_composite_registered(
    base: *mut u8,
    bytes: usize,
    source: *const u8,
    source_size: usize,
    frame: *const u32,
    count: usize,
    warp: *const f64,
    values: usize,
    mask: *const u8,
    pixels: usize,
    alpha: *const f64,
    blend: usize,
) -> u32 {
    let (Some(out), Some(a), Some(b), Some(c)) = (
        span(base, bytes),
        span(source, source_size),
        span(frame, count),
        span(warp, values),
    ) else {
        return 0;
    };
    if count != 8
        || ![a, b, c].iter().all(|r| separate(&out, r))
        || !optional(mask, pixels, &out)
        || !optional(alpha, blend, &out)
    {
        return 0;
    }
    unsafe {
        let f = slice::from_raw_parts(frame, count);
        let Some(erase) = crate::Rect::read(f) else {
            return 0;
        };
        let target = crate::Rect {
            x: f[6] as usize,
            y: f[7] as usize,
            ..erase
        };
        let patch = crate::RegisteredPatch {
            source: slice::from_raw_parts(source, source_size),
            width: f[4] as usize,
            erase,
            target,
            stride: f[5] as usize,
            warp: slice::from_raw_parts(warp, values),
            permission: (pixels > 0).then(|| slice::from_raw_parts(mask, pixels)),
            opacity: (blend > 0).then(|| slice::from_raw_parts(alpha, blend)),
        };
        crate::composite_registered(slice::from_raw_parts_mut(base, bytes), patch) as u32
    }
}
