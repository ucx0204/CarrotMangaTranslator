//! Synchronous C ABI. The host keeps the views pinned for the whole call.
use std::{mem, ops::Range, slice};

#[unsafe(no_mangle)]
pub extern "C" fn carrot_raster_abi() -> u32 {
    1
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_bad_dimensions_and_overlapping_output_before_writing() {
        let pixels = [255u8; 16];
        let mut dest = [77u16; 16];
        assert_eq!(carrot_raster_abi(), 1);
        // SAFETY: all nonempty views use live arrays, invalid arguments are
        // rejected by the ABI before slices can be constructed.
        unsafe {
            let out = dest.as_mut_ptr();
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
