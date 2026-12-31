//! Synchronous C ABI. The host keeps the views pinned for the whole call.
use std::{mem, ops::Range, slice};

mod analysis;
mod composite;
mod detector;
mod regions;
mod registration;
mod retouch;
mod stages;
#[unsafe(no_mangle)]
pub extern "C" fn carrot_raster_abi() -> u32 {
    15
}

fn span<T>(ptr: *const T, len: usize) -> Option<Range<usize>> {
    let bytes = len.checked_mul(mem::size_of::<T>())?;
    if ptr.is_null() || !ptr.is_aligned() || bytes == 0 || bytes > isize::MAX as usize {
        return None;
    }
    Some(ptr.addr()..ptr.addr().checked_add(bytes)?)
}

fn separate(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.end <= b.start || b.end <= a.start
}

fn independent(views: &[Range<usize>]) -> bool {
    views
        .iter()
        .enumerate()
        .all(|(i, left)| views[i + 1..].iter().all(|right| separate(left, right)))
}

// A packed record result is the number of words used. Valid empty results
// must be distinguishable from an insufficient destination or bad shape.
fn record_count(words: Option<usize>) -> i32 {
    words.and_then(|n| i32::try_from(n).ok()).unwrap_or(-1)
}

/// # Safety
/// The caller pins a readable mask and an exclusive word buffer. The
/// destination must be discarded on any negative return value.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_mask_components(
    mask: *const u8,
    pixels: usize,
    width: usize,
    neighbors: u32,
    minimum: usize,
    words: *mut u32,
    slots: usize,
) -> i32 {
    let (Some(src), Some(out)) = (span(mask, pixels), span(words, slots)) else {
        return -1;
    };
    let kind = match neighbors {
        4 => super::Neighbors::Four,
        8 => super::Neighbors::Eight,
        _ => return -1,
    };
    if !separate(&src, &out) {
        return -1;
    }
    // SAFETY: the host owns both disjoint views for the complete scan.
    unsafe {
        record_count(super::mask_components(
            slice::from_raw_parts(mask, pixels),
            width,
            kind,
            minimum,
            slice::from_raw_parts_mut(words, slots),
        ))
    }
}

/// # Safety
/// The strided source and packed selection are pinned for reading and the
/// destination is exclusively writable for the duration of this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_printed_glyphs(
    page: *const u8,
    bytes: usize,
    stride: usize,
    width: usize,
    selection: *const u8,
    pixels: usize,
    margin: usize,
    words: *mut u32,
    slots: usize,
) -> i32 {
    let (Some(src), Some(mask), Some(dst)) = (
        span(page, bytes),
        span(selection, pixels),
        span(words, slots),
    ) else {
        return -1;
    };
    if !independent(&[src, mask, dst]) {
        return -1;
    }
    // SAFETY: verified all spans and alignment before borrowing the views.
    unsafe {
        record_count(super::printed_glyphs(
            slice::from_raw_parts(page, bytes),
            stride,
            width,
            slice::from_raw_parts(selection, pixels),
            margin,
            slice::from_raw_parts_mut(words, slots),
        ))
    }
}

/// # Safety
/// The host pins readable bytes and an exclusively writable offset table
/// until return. A zero result means the caller must use the original bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_chapter_blocks(
    input: *const u8,
    bytes: usize,
    output: *mut u32,
    slots: usize,
) -> u32 {
    let (Some(src), Some(dst)) = (span(input, bytes), span(output, slots)) else {
        return 0;
    };
    if !separate(&src, &dst) || slots > 4000 || !slots.is_multiple_of(2) {
        return 0;
    }
    // SAFETY: ranges are pinned, correctly aligned and disjoint.
    unsafe {
        super::chapter_block_ranges(
            slice::from_raw_parts(input, bytes),
            slice::from_raw_parts_mut(output, slots),
        )
        .unwrap_or(0) as u32
    }
}

/// # Safety
/// The host pins one readable and one exclusively writable byte tile of
/// exactly the same length for the duration of this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_byte_planes(
    input: *const u8,
    output: *mut u8,
    bytes: usize,
    inverse: u32,
) -> u32 {
    let (Some(src), Some(dst)) = (span(input, bytes), span(output, bytes)) else {
        return 0;
    };
    if inverse > 1 || !separate(&src, &dst) {
        return 0;
    }
    // SAFETY: the host pins both valid byte views, whose spans do not overlap.
    unsafe {
        super::reorder_byte_planes(
            slice::from_raw_parts(input, bytes),
            slice::from_raw_parts_mut(output, bytes),
            inverse != 0,
        ) as u32
    }
}

/// # Safety
/// The host pins one readable BGRA crop and one exclusively writable
/// one-byte-per-pixel grid. The pitch and width are in pixels.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_lettering_gray(
    input: *const u8,
    bytes: usize,
    stride: usize,
    width: usize,
    output: *mut u8,
    pixels: usize,
) -> u32 {
    let (Some(src), Some(dst)) = (span(input, bytes), span(output, pixels)) else {
        return 0;
    };
    if !separate(&src, &dst) {
        return 0;
    }
    // SAFETY: ranges are valid for the duration of the call and disjoint.
    unsafe {
        super::lettering_gray(
            slice::from_raw_parts(input, bytes),
            stride,
            width,
            slice::from_raw_parts_mut(output, pixels),
        ) as u32
    }
}

/// # Safety
/// The host pins a readable BGRA crop and three writable, exclusive views
/// for the call. Lengths are element counts. The stride is in page pixels.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_pattern_samples(
    input: *const u8,
    bytes: usize,
    stride: usize,
    width: usize,
    step: usize,
    grid: *mut f32,
    pixels: usize,
    samples: *mut f64,
    size: usize,
    histogram: *mut u32,
    bins: usize,
) -> u32 {
    let (Some(src), Some(light), Some(ranks), Some(colors)) = (
        span(input, bytes),
        span(grid, pixels),
        span(samples, size),
        span(histogram, bins),
    ) else {
        return 0;
    };
    if !independent(&[src, light, ranks, colors]) {
        return 0;
    }
    // SAFETY: the caller pins the views, and lengths, disjointness and
    // alignment are checked before creating the slices.
    unsafe {
        super::sample_pattern(
            slice::from_raw_parts(input, bytes),
            stride,
            width,
            step,
            slice::from_raw_parts_mut(grid, pixels),
            slice::from_raw_parts_mut(samples, size),
            slice::from_raw_parts_mut(histogram, bins),
        ) as u32
    }
}

/// # Safety
/// Input, luminance grid and cutoffs are readable and the output is
/// exclusively writable until the call returns. A negative count is failure.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_pattern_ink(
    input: *const u8,
    bytes: usize,
    stride: usize,
    width: usize,
    grid: *const f32,
    output: *mut u8,
    pixels: usize,
    limits: *const f64,
    size: usize,
) -> i32 {
    let (Some(src), Some(light), Some(dst), Some(cutoffs)) = (
        span(input, bytes),
        span(grid, pixels),
        span(output, pixels),
        span(limits, size),
    ) else {
        return -1;
    };
    if !independent(&[src, light, dst, cutoffs]) {
        return -1;
    }
    // SAFETY: the host keeps the aligned disjoint views pinned and valid
    // for exactly the checked number of elements.
    unsafe {
        super::classify_pattern(
            slice::from_raw_parts(input, bytes),
            stride,
            width,
            slice::from_raw_parts(grid, pixels),
            slice::from_raw_parts_mut(output, pixels),
            slice::from_raw_parts(limits, size),
        )
        .unwrap_or(-1)
    }
}

#[cfg(test)]
#[test]
fn pattern_views_are_checked_before_reading_or_writing() {
    let mut input = [0u8; 24];
    let mut grid = [2.0f32; 6];
    let mut ranks = [3.0f64; 6];
    let mut colors = [4u32; 768];
    let limits = [35., 215., 20., 0., 0., 0., 34.];
    let mut out = [5u8; 6];
    let point = grid.as_mut_ptr();
    let values = ranks.as_mut_ptr();
    let hist = colors.as_mut_ptr();
    let src = input.as_mut_ptr();
    // SAFETY: every valid view below belongs to this stack frame. Null,
    // overlapping and misaligned inputs must be rejected before dereference.
    unsafe {
        let sample = |source, light, stats, bins| {
            carrot_pattern_samples(source, 24, 3, 3, 1, light, 6, values, 6, stats, bins)
        };
        assert_eq!(sample(std::ptr::null(), point, hist, 768), 0);
        assert_eq!(sample(src, point.cast::<u8>().add(1).cast(), hist, 768), 0);
        assert_eq!(sample(src, hist.cast(), hist, 768), 0);
        assert_eq!(sample(src, point, hist, 767), 0);
        assert_eq!(grid, [2.; 6]);
        assert_eq!(ranks, [3.; 6]);
        assert_eq!(colors, [4; 768]);
        assert_eq!(sample(src, point, hist, 768), 1);
        assert_eq!(grid, [0.; 6]);
        assert_eq!(ranks, [0.; 6]);
        assert_eq!(colors[0], 6);
        let ink = |target, values, size| {
            carrot_pattern_ink(src, 24, 3, 3, point, target, 6, values, size)
        };
        assert_eq!(ink(src, limits.as_ptr(), 7), -1);
        assert_eq!(ink(point.cast(), limits.as_ptr(), 7), -1);
        assert_eq!(ink(out.as_mut_ptr(), std::ptr::null(), 7), -1);
        assert_eq!(ink(out.as_mut_ptr(), limits.as_ptr(), 6), -1);
        assert_eq!(out, [5; 6]);
        assert_eq!(ink(out.as_mut_ptr(), limits.as_ptr(), 7), 0);
        assert_eq!(out, [0; 6]);
    }
}

/// # Safety
/// For the duration of this call, input must have `pixels` readable bytes
/// and output must have `pixels` writable u16 values. No other thread may
/// change either view or read the output.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_ink_distances(
    input: *const u8,
    output: *mut u16,
    pixels: usize,
    width: usize,
    inverse: u32,
) -> u32 {
    let (Some(src), Some(dst)) = (span(input, pixels), span(output, pixels)) else {
        return 0;
    };
    if !separate(&src, &dst) || inverse > 1 {
        return 0;
    }
    // SAFETY: sizes, alignment and disjointness were checked above. The
    // host guarantees validity and exclusive access for the synchronous call.
    let (mask, grid) = unsafe {
        (
            slice::from_raw_parts(input, pixels),
            slice::from_raw_parts_mut(output, pixels),
        )
    };
    super::ink_distances(mask, width, inverse == 1, grid) as u32
}

/// # Safety
/// Input is a readable array of `pixels` bytes, output a writable array
/// of `pixels` floats. Neither can be concurrently modified.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_mask_distances(
    input: *const u8,
    output: *mut f32,
    pixels: usize,
    width: usize,
) -> u32 {
    let (Some(src), Some(dst)) = (span(input, pixels), span(output, pixels)) else {
        return 0;
    };
    if !separate(&src, &dst) {
        return 0;
    }
    // SAFETY: lengths, alignment and disjointness checked above. Both
    // arrays are pinned and the caller grants exclusive output access.
    unsafe {
        super::mask_distances(
            slice::from_raw_parts(input, pixels),
            width,
            slice::from_raw_parts_mut(output, pixels),
        ) as u32
    }
}

/// # Safety
/// The host lends two valid byte arrays of `pixels` bytes, with no
/// concurrent writes or access to the writable output.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_dilate_disk(
    input: *const u8,
    output: *mut u8,
    pixels: usize,
    width: usize,
    radius: usize,
) -> u32 {
    let (Some(src), Some(dst)) = (span(input, pixels), span(output, pixels)) else {
        return 0;
    };
    if !separate(&src, &dst) {
        return 0;
    }
    // SAFETY: byte ranges are non-overlapping, checked for overflow and
    // kept valid until the synchronous call returns.
    unsafe {
        super::dilate_disk(
            slice::from_raw_parts(input, pixels),
            width,
            radius,
            slice::from_raw_parts_mut(output, pixels),
        ) as u32
    }
}

/// # Safety
/// Each input must have `pixels * 4` readable bytes, and output must have
/// `pixels` writable bytes. No other thread may change the input buffers
/// or access output until this function returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_bitmap_difference(
    before: *const u8,
    after: *const u8,
    output: *mut u8,
    pixels: usize,
) -> u32 {
    let Some(bytes) = pixels.checked_mul(4) else {
        return 0;
    };
    let (Some(a), Some(b), Some(dst)) = (
        span(before, bytes),
        span(after, bytes),
        span(output, pixels),
    ) else {
        return 0;
    };
    if !separate(&a, &dst) || !separate(&b, &dst) {
        return 0;
    }
    // SAFETY: both immutable views may refer to the same image, but
    // neither overlaps the output. The caller guarantees their validity.
    let (left, right, result) = unsafe {
        (
            slice::from_raw_parts(before, bytes),
            slice::from_raw_parts(after, bytes),
            slice::from_raw_parts_mut(output, pixels),
        )
    };
    super::bitmap_difference(left, right, result) as u32
}

/// # Safety
/// The host supplies one readable and one exclusively writable array for
/// the whole call. Both of their exact byte lengths are passed explicitly.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_mask_scanlines(
    input: *const u8,
    input_len: usize,
    output: *mut u8,
    output_len: usize,
    width: usize,
    decode: u32,
) -> u32 {
    let filter = match decode {
        0 => super::filter_mask,
        1 => super::unfilter_mask,
        _ => return 0,
    };
    // SAFETY: the caller pins these byte views for this call.
    unsafe { scanlines(input, input_len, output, output_len, width, filter) }
}

/// # Safety
/// The host pins the input RGBA bytes and an exclusive output array for
/// the whole call. Width is in pixels. Both lengths are in bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_rgba_scanlines(
    input: *const u8,
    input_len: usize,
    output: *mut u8,
    output_len: usize,
    width: usize,
) -> u32 {
    // SAFETY: the caller pins these byte views for this call.
    unsafe {
        scanlines(
            input,
            input_len,
            output,
            output_len,
            width,
            super::filter_rgba,
        )
    }
}

/// # Safety
/// The input consists of filtered 8-bit RGB or RGBA rows. The output is
/// exclusive unassociated RGBA. The host pins both byte ranges until return.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn carrot_color_scanlines(
    input: *const u8,
    input_len: usize,
    output: *mut u8,
    output_len: usize,
    width: usize,
    channels: u32,
) -> u32 {
    let decode = match channels {
        3 => super::unfilter_rgb,
        4 => super::unfilter_rgba,
        _ => return 0,
    };
    // SAFETY: the caller pins these byte views for this call.
    unsafe { scanlines(input, input_len, output, output_len, width, decode) }
}

unsafe fn scanlines(
    input: *const u8,
    input_len: usize,
    output: *mut u8,
    output_len: usize,
    width: usize,
    filter: fn(&[u8], usize, &mut [u8]) -> bool,
) -> u32 {
    let (Some(src), Some(dst)) = (span(input, input_len), span(output, output_len)) else {
        return 0;
    };
    if !separate(&src, &dst) {
        return 0;
    }
    // SAFETY: input and output lengths reflect the pinned host views,
    // checked above for overflow and disjointness.
    let (source, target) = unsafe {
        (
            slice::from_raw_parts(input, input_len),
            slice::from_raw_parts_mut(output, output_len),
        )
    };
    filter(source, width, target) as u32
}

#[cfg(test)]
#[test]
fn scanlines_reject_inconsistent_views_before_writing() {
    let mask = [0, 0, 1, 0, 0, 1u8];
    let mut dst = [17u8; 8];
    let mut restored = [2u8; 6];
    let ptr = dst.as_mut_ptr();
    // SAFETY: all calls use the live arrays above, with malformed or
    // overlapping inputs rejected before constructing references.
    unsafe {
        assert_eq!(carrot_mask_scanlines(mask.as_ptr(), 6, ptr, 8, 3, 2), 0);
        assert_eq!(carrot_mask_scanlines(mask.as_ptr(), 6, ptr, 7, 3, 0), 0);
        assert_eq!(carrot_mask_scanlines(ptr.add(1), 6, ptr, 8, 3, 0), 0);
        assert_eq!(carrot_mask_scanlines(mask.as_ptr(), 6, ptr, 0, 3, 0), 0);
        assert_eq!(carrot_mask_scanlines(std::ptr::null(), 6, ptr, 8, 3, 0), 0);
        assert_eq!(dst, [17; 8]);
        assert_eq!(
            carrot_mask_scanlines(mask.as_ptr(), 6, dst.as_mut_ptr(), 8, 3, 0),
            1
        );
        assert_eq!(
            carrot_mask_scanlines(dst.as_ptr(), 8, restored.as_mut_ptr(), 6, 3, 1),
            1
        );
    }
    assert_eq!(restored, mask);
}

#[cfg(test)]
mod tests {
    #[test]
    fn packed_operations_distinguish_empty_results_from_failed_calls() {
        let page = [255; 64];
        let mask = [0; 16];
        let mut words = [0u32; 32];
        let dest = words.as_mut_ptr();
        unsafe {
            assert_eq!(
                carrot_mask_components(mask.as_ptr(), 16, 4, 8, 1, dest, 32),
                0
            );
            assert_eq!(
                carrot_mask_components(mask.as_ptr(), 16, 4, 6, 1, dest, 32),
                -1
            );
            assert_eq!(
                carrot_mask_components(mask.as_ptr(), 16, 4, 4, 1, std::ptr::null_mut(), 32),
                -1
            );
            assert_eq!(
                carrot_mask_components(dest.cast(), 16, 4, 8, 1, dest, 32),
                -1
            );
            assert_eq!(
                carrot_printed_glyphs(page.as_ptr(), 64, 4, 4, mask.as_ptr(), 16, 6, dest, 32),
                0
            );
            assert_eq!(
                carrot_printed_glyphs(page.as_ptr(), 64, 4, 4, dest.cast(), 16, 6, dest, 32),
                -1
            );
            assert_eq!(
                carrot_printed_glyphs(page.as_ptr(), 64, 4, 4, mask.as_ptr(), 16, 6, dest, 0),
                -1
            );
        }
    }

    use super::*;

    #[test]
    fn chapter_input_and_offsets_must_be_disjoint_aligned_and_sized() {
        let text = format!(r#"{{"pages":[{{"blocks":["{}"]}}]}}"#, "x".repeat(170));
        let input = text.as_ptr();
        let n = text.len();
        let mut result = [0u32; 4];
        let out = result.as_mut_ptr();
        // SAFETY: only the final call can create slices. Other pointers are
        // invalid by shape or overlap and must be rejected first.
        unsafe {
            assert_eq!(carrot_chapter_blocks(std::ptr::null(), n, out, 2), 0);
            assert_eq!(carrot_chapter_blocks(input, n, out, 1), 0);
            assert_eq!(carrot_chapter_blocks(input, n, out, 4002), 0);
            assert_eq!(carrot_chapter_blocks(input, n, out.byte_add(1), 2), 0);
            assert_eq!(carrot_chapter_blocks(out.cast(), 4, out, 2), 0);
            assert_eq!(carrot_chapter_blocks(input, n, out, 2), 2);
        }
        let start = result[0] as usize;
        let end = result[1] as usize;
        assert_eq!(&text[start..end], format!(r#"["{}"]"#, "x".repeat(170)));
    }

    #[test]
    fn gray_and_byte_planes_require_disjoint_complete_buffers() {
        let mut raw = [0u8; 16];
        for (i, byte) in raw.iter_mut().enumerate() {
            *byte = i as u8;
        }
        let ptr = raw.as_mut_ptr();
        let mut dst = [199u8; 16];
        let out = dst.as_mut_ptr();
        // SAFETY: valid ranges are backed by live stack arrays. Null or
        // overlapping pointers must return before constructing any slices.
        unsafe {
            assert_eq!(carrot_lettering_gray(std::ptr::null(), 16, 2, 2, out, 4), 0);
            assert_eq!(carrot_lettering_gray(ptr, 16, 2, 2, ptr, 4), 0);
            assert_eq!(carrot_lettering_gray(ptr, 16, 1, 2, out, 4), 0);
            assert_eq!(carrot_byte_planes(ptr, ptr, 16, 0), 0);
            assert_eq!(carrot_byte_planes(ptr, out, 16, 2), 0);
            assert_eq!(carrot_byte_planes(ptr, out, 15, 1), 0);
            assert_eq!(carrot_byte_planes(ptr, std::ptr::null_mut(), 16, 0), 0);
            assert_eq!(dst, [199; 16]);
            assert_eq!(carrot_lettering_gray(ptr, 16, 2, 2, out, 4), 1);
            assert_eq!(&dst[..4], &[1, 5, 9, 13]);
            assert_eq!(carrot_byte_planes(ptr, out, 16, 0), 1);
            assert_eq!(dst, [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15]);
            let mut restored = [0; 16];
            assert_eq!(carrot_byte_planes(out, restored.as_mut_ptr(), 16, 1), 1);
            assert_eq!(restored, raw);
        }
    }

    #[test]
    fn unfilter_requires_disjoint_complete_rgb_or_rgba_buffers() {
        let rgb = [1, 123, 42, 3];
        let rgba = [1, 123, 42, 3, 0];
        let mut dst = [11u8; 4];
        let ptr = dst.as_mut_ptr();
        // SAFETY: all views are live. Invalid lengths, channels and overlap
        // must be rejected before constructing aliased slices.
        unsafe {
            assert_eq!(carrot_color_scanlines(ptr, 4, ptr, 4, 1, 3), 0);
            assert_eq!(carrot_color_scanlines(rgb.as_ptr(), 4, ptr, 4, 1, 2), 0);
            assert_eq!(carrot_color_scanlines(rgb.as_ptr(), 4, ptr, 4, 1, 4), 0);
            assert_eq!(carrot_color_scanlines(rgba.as_ptr(), 5, ptr, 3, 1, 4), 0);
            assert_eq!(dst, [11; 4]);
            assert_eq!(carrot_color_scanlines(rgb.as_ptr(), 4, ptr, 4, 1, 3), 1);
            assert_eq!(dst, [123, 42, 3, 255]);
            assert_eq!(carrot_color_scanlines(rgba.as_ptr(), 5, ptr, 4, 1, 4), 1);
            assert_eq!(dst, [123, 42, 3, 0]);
        }
    }

    #[test]
    fn writes_only_disjoint_whole_rgba_rows() {
        let source = [12, 22, 33, 0];
        let mut dst = [42u8; 5];
        let ptr = dst.as_mut_ptr();
        // SAFETY: all supplied arrays are live. Invalid lengths and
        // overlapping pointers are rejected before reading the source.
        unsafe {
            assert_eq!(carrot_rgba_scanlines(ptr, 4, ptr, 5, 1), 0);
            assert_eq!(carrot_rgba_scanlines(std::ptr::null(), 4, ptr, 5, 1), 0);
            assert_eq!(carrot_rgba_scanlines(source.as_ptr(), 4, ptr, 4, 1), 0);
            assert_eq!(dst, [42; 5]);
            assert_eq!(carrot_rgba_scanlines(source.as_ptr(), 4, ptr, 5, 1), 1);
        }
        assert_eq!(dst, [0, 12, 22, 33, 0]);
    }

    #[test]
    fn rejects_bad_dimensions_and_overlapping_output_before_writing() {
        let pixels = [255u8; 16];
        let mut dest = [77u16; 16];
        assert_eq!(carrot_raster_abi(), 15);
        // SAFETY: all nonempty views use live arrays, invalid arguments are
        // rejected by the ABI before slices can be constructed.
        unsafe {
            let out = dest.as_mut_ptr();
            let mut grid = [5.0; 16];
            assert_eq!(
                carrot_mask_distances(pixels.as_ptr(), grid.as_mut_ptr(), 16, 4),
                1
            );
            assert_eq!(grid, [0.0; 16]);
            assert_eq!(
                carrot_mask_distances(grid.as_ptr().cast(), grid.as_mut_ptr(), 16, 4),
                0
            );
            assert_eq!(
                carrot_mask_distances(std::ptr::null(), grid.as_mut_ptr(), 16, 4),
                0
            );
            assert_eq!(carrot_dilate_disk(out.cast(), out.cast(), 16, 4, 2), 0);
            let mut disk = [2; 16];
            assert_eq!(
                carrot_dilate_disk(pixels.as_ptr(), disk.as_mut_ptr(), 16, 4, 2),
                1
            );
            assert_eq!(disk, [1; 16]);
            assert_eq!(
                carrot_dilate_disk(pixels.as_ptr(), disk.as_mut_ptr(), usize::MAX, 4, 2),
                0
            );
            assert_eq!(carrot_ink_distances(pixels.as_ptr(), out, 16, 3, 1), 0);
            assert_eq!(carrot_ink_distances(pixels.as_ptr(), out, 16, 4, 2), 0);
            assert_eq!(carrot_ink_distances(out.cast(), out, 16, 4, 0), 0);
            assert_eq!(
                carrot_bitmap_difference(out.cast(), pixels.as_ptr(), out.cast(), 4),
                0
            );
            assert_eq!(
                carrot_bitmap_difference(pixels.as_ptr(), pixels.as_ptr(), out.cast(), usize::MAX),
                0
            );
            assert_eq!(dest, [77; 16]);
            let out = dest.as_mut_ptr();
            assert_eq!(carrot_ink_distances(pixels.as_ptr(), out, 16, 4, 0), 1);
            assert_eq!(dest, [0; 16]);
            let out = dest.as_mut_ptr();
            assert_eq!(
                carrot_bitmap_difference(pixels.as_ptr(), pixels.as_ptr(), out.cast(), 4),
                1
            );
        }
        assert!(span(std::ptr::null::<u8>(), 3).is_none());
        assert!(span(pixels.as_ptr(), 0).is_none());
    }
}
