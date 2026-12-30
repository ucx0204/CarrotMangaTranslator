use super::{independent, record_count, separate, slice, span};

/// # Safety
/// Pin the source page, exclusive model input and six size words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_detector_input(
    page: *const u8,
    bytes: usize,
    output: *mut f32,
    values: usize,
    plan: *const u32,
    count: usize,
    first: usize,
    end: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (span(page, bytes), span(output, values), span(plan, count))
    else {
        return 0;
    };
    if count != 6 || !independent(&[a, b, c]) {
        return 0;
    }
    // SAFETY: all addresses and sizes are validated, arrays cannot overlap.
    unsafe {
        let Some(size) = crate::DetectorSize::read(slice::from_raw_parts(plan, count)) else {
            return 0;
        };
        crate::detector_input(
            slice::from_raw_parts(page, bytes),
            size,
            first..end,
            slice::from_raw_parts_mut(output, values),
        ) as u32
    }
}

/// # Safety
/// Pin RGB and separate grayscale, label and component outputs until return.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_font_ink(
    rgb: *const u8,
    bytes: usize,
    width: usize,
    mode: u32,
    gray: *mut u8,
    labels: *mut i32,
    pixels: usize,
    parts: *mut u32,
    count: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c), Some(d)) = (
        span(rgb, bytes),
        span(gray, pixels),
        span(labels, pixels),
        span(parts, count),
    ) else {
        return -1;
    };
    if !independent(&[a, b, c, d]) {
        return -1;
    }
    let filter = match mode {
        0 => crate::Grayscale::OpenCv,
        1 => crate::Grayscale::Pil,
        _ => return -1,
    };
    // SAFETY: all output addresses are aligned and the spans do not alias.
    unsafe {
        record_count(crate::font_ink_components(
            slice::from_raw_parts(rgb, bytes),
            width,
            filter,
            slice::from_raw_parts_mut(gray, pixels),
            slice::from_raw_parts_mut(labels, pixels),
            slice::from_raw_parts_mut(parts, count),
        ))
    }
}

/// # Safety
/// Pin an RGB crop and a separate nine-double output.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_font_morphology(
    rgb: *const u8,
    bytes: usize,
    width: usize,
    summary: *mut f64,
    count: usize,
) -> u32 {
    let (Some(src), Some(dst)) = (span(rgb, bytes), span(summary, count)) else {
        return 0;
    };
    if count != 9 || !separate(&src, &dst) {
        return 0;
    }
    // SAFETY: the output is aligned, valid and disjoint from the RGB view.
    unsafe {
        let Some(values) = crate::font_morphology(slice::from_raw_parts(rgb, bytes), width) else {
            return 0;
        };
        slice::from_raw_parts_mut(summary, count).copy_from_slice(&values);
    }
    1
}

/// # Safety
/// Pin an RGB crop and an exclusively writable mask for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_font_foreground(
    rgb: *const u8,
    bytes: usize,
    width: usize,
    output: *mut u8,
    pixels: usize,
) -> i32 {
    let (Some(src), Some(dst)) = (span(rgb, bytes), span(output, pixels)) else {
        return -1;
    };
    if !separate(&src, &dst) {
        return -1;
    }
    // SAFETY: the validated spans are disjoint and pinned by the host.
    unsafe {
        crate::font_foreground(
            slice::from_raw_parts(rgb, bytes),
            width,
            slice::from_raw_parts_mut(output, pixels),
        )
        .map_or(-1, i32::from)
    }
}

/// # Safety
/// Pin RGB bytes, the host Lanczos kernels, and an exclusive tensor view.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_font_view(
    rgb: *const u8,
    bytes: usize,
    width: usize,
    plan: *const f64,
    count: usize,
    output: *mut f32,
    values: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (span(rgb, bytes), span(plan, count), span(output, values))
    else {
        return 0;
    };
    if !independent(&[a, b, c]) {
        return 0;
    }
    // SAFETY: scalar alignment and all byte ranges were checked above.
    unsafe {
        crate::font_view(
            slice::from_raw_parts(rgb, bytes),
            width,
            slice::from_raw_parts(plan, count),
            slice::from_raw_parts_mut(output, values),
        ) as u32
    }
}

/// # Safety
/// Source and destination are separate pinned byte planes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_balloon_mask(
    mask: *const u8,
    output: *mut u8,
    pixels: usize,
    width: usize,
    erosion: u32,
) -> u32 {
    let (Some(a), Some(b)) = (span(mask, pixels), span(output, pixels)) else {
        return 0;
    };
    if !separate(&a, &b) || erosion > 1 {
        return 0;
    }
    let apply = if erosion == 1 {
        crate::erode_one
    } else {
        crate::fill_enclosed
    };
    // SAFETY: input and destination are disjoint and valid for pixels bytes.
    unsafe {
        apply(
            slice::from_raw_parts(mask, pixels),
            width,
            slice::from_raw_parts_mut(output, pixels),
        ) as u32
    }
}

/// # Safety
/// Pin a binary source mask and exclusive f32 grid of the same length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_balloon_distances(
    mask: *const u8,
    output: *mut f32,
    pixels: usize,
    width: usize,
) -> u32 {
    let (Some(a), Some(b)) = (span(mask, pixels), span(output, pixels)) else {
        return 0;
    };
    if !separate(&a, &b) {
        return 0;
    }
    // SAFETY: checked address ranges and alignment.
    unsafe {
        crate::boundary_distances(
            slice::from_raw_parts(mask, pixels),
            width,
            slice::from_raw_parts_mut(output, pixels),
        ) as u32
    }
}

/// # Safety
/// The caller pins the BGRA source, an exclusive byte mask and two counts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_font_core(
    page: *const u8,
    bytes: usize,
    stride: usize,
    width: usize,
    output: *mut u8,
    pixels: usize,
    counts: *mut u32,
    size: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (span(page, bytes), span(output, pixels), span(counts, size))
    else {
        return 0;
    };
    if !independent(&[a, b, c]) || size != 2 {
        return 0;
    }
    // SAFETY: valid, disjoint pinned ranges.
    unsafe {
        let Some(summary) = crate::source_font_core(
            slice::from_raw_parts(page, bytes),
            stride,
            width,
            slice::from_raw_parts_mut(output, pixels),
        ) else {
            return 0;
        };
        slice::from_raw_parts_mut(counts, size).copy_from_slice(&summary);
    }
    1
}

/// # Safety
/// Source bitmap, frame, sample description, and two exclusive outputs
/// remain pinned throughout this synchronous call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_balloon_flood(
    source: *const u8,
    bytes: usize,
    stride: usize,
    frame: *const u32,
    words: usize,
    request: *const f64,
    count: usize,
    out: *mut u8,
    n: usize,
    stats: *mut f64,
    summary: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c), Some(d), Some(e)) = (
        span(source, bytes),
        span(frame, words),
        span(request, count),
        span(out, n),
        span(stats, summary),
    ) else {
        return 0;
    };
    if words != 4 || summary != 4 || !independent(&[a, b, c, d, e]) {
        return 0;
    }
    unsafe {
        let Some(crop) = crate::Rect::read(slice::from_raw_parts(frame, words)) else {
            return 0;
        };
        let Some(f) = crate::balloon_flood(
            slice::from_raw_parts(source, bytes),
            stride,
            crop,
            slice::from_raw_parts(request, count),
            slice::from_raw_parts_mut(out, n),
        ) else {
            return 0;
        };
        slice::from_raw_parts_mut(stats, summary).copy_from_slice(&[
            f.area as f64,
            f.coverage,
            f.edge,
            f64::from(f.crossed),
        ]);
    }
    1
}

/// # Safety
/// The host pins a BGRA page, line geometry and a separate output tensor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_glyph_support(
    page: *const u8,
    bytes: usize,
    width: usize,
    geometry: *const f64,
    count: usize,
    out: *mut f32,
    values: usize,
) -> i32 {
    let (Some(a), Some(b), Some(c)) = (span(page, bytes), span(geometry, count), span(out, values))
    else {
        return -1;
    };
    if !independent(&[a, b, c]) {
        return -1;
    }
    unsafe {
        crate::glyph_support(
            slice::from_raw_parts(page, bytes),
            width,
            slice::from_raw_parts(geometry, count),
            slice::from_raw_parts_mut(out, values),
        )
    }
    .map_or(-1, i32::from)
}

/// # Safety
/// The host pins the label map, component table and a disjoint writable tensor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_expression_cells(
    src: *const i32,
    pixels: usize,
    width: usize,
    parts: *const u32,
    count: usize,
    out: *mut f32,
    values: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (span(src, pixels), span(parts, count), span(out, values))
    else {
        return 0;
    };
    if !independent(&[a, b, c]) {
        return 0;
    }
    unsafe {
        crate::expression_cells(
            slice::from_raw_parts(src, pixels),
            width,
            slice::from_raw_parts(parts, count),
            slice::from_raw_parts_mut(out, values),
        ) as u32
    }
}

/// # Safety
/// The host pins grayscale bytes, component table and a disjoint writable tensor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_texture_cells(
    src: *const u8,
    pixels: usize,
    width: usize,
    dark: u32,
    parts: *const u32,
    count: usize,
    out: *mut f32,
    values: usize,
) -> u32 {
    let (Some(a), Some(b), Some(c)) = (span(src, pixels), span(parts, count), span(out, values))
    else {
        return 0;
    };
    if dark > 1 || !independent(&[a, b, c]) {
        return 0;
    }
    unsafe {
        crate::texture_cells(
            slice::from_raw_parts(src, pixels),
            width,
            dark == 1,
            slice::from_raw_parts(parts, count),
            slice::from_raw_parts_mut(out, values),
        ) as u32
    }
}
