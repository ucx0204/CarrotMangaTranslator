//! Resize the two lettering surfaces without an intermediate Electron
//! bitmap. The host verifies its own pixel order, rounding and resize
//! filter before using either path. Other platforms keep nativeImage.
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
mod horizontal;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
mod stream;
#[cfg(all(test, target_os = "windows", target_arch = "x86_64"))]
mod tests;

/// Untagged RGB scanlines -> opaque RGBA inset and measured paper.
/// Layout is [left, top, width, height, canvas width, reuse paper].
pub fn fit_reference(
    width: usize,
    rows: &[u8],
    layout: &[u32],
    paper: &mut [u8],
    canvas: &mut [u8],
) -> Option<usize> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    if is_x86_feature_detected!("avx2") {
        // SAFETY: runtime detection established AVX2. The callee validates all views.
        return unsafe { stream::fit(width, rows, layout, paper, canvas) };
    }
    let _ = (width, rows, layout, paper, canvas);
    Some(0)
}

/// Straight RGBA -> premultiplied BGRA for the existing host-specific
/// unpremultiplication table. The shape contains only the output width.
pub fn resize_layer(width: usize, layer: &[u8], shape: &[u32], out: &mut [u8]) -> Option<usize> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    if is_x86_feature_detected!("avx2") {
        // SAFETY: runtime detection established AVX2. The callee validates all views.
        return unsafe { stream::layer(width, layer, shape, out) };
    }
    let _ = (width, layer, shape, out);
    Some(0)
}
