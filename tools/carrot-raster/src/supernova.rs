//! Bilinear RGB upsampling into Hayai's row-major 16×16 patch tensor.
//! Keep the same two independent 8-bit roundings as the imaging runtime.
use crate::rgba::Rgb;
pub(crate) mod layout;

const SHIFT: u32 = 22;
const UNIT: u32 = 1 << SHIFT;
const EDGE: usize = 16;
const AREA: usize = EDGE * EDGE;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Pair {
    first: usize,
    second: usize,
    a: u32,
    b: u32,
}

impl Pair {
    fn new(p: usize, n: usize, out: usize) -> Self {
        // Pixel centers are half-integers. Express the input coordinate over
        // 2*out, clamping to the first and last sample at either edge.
        let den = 2 * out;
        let num = ((2 * p + 1) * n).saturating_sub(out).min((n - 1) * den);
        let first = num / den;
        let second = (first + 1).min(n - 1);
        // The denominator is at most 16,384, so a coefficient cannot be
        // exactly halfway between two 22-bit weights. The pair sums to UNIT.
        let b = (((num % den) as u64 * u64::from(UNIT) + out as u64) / den as u64) as u32;
        Self {
            first,
            second,
            a: UNIT - b,
            b,
        }
    }
    #[inline]
    fn mix(self, left: u8, right: u8) -> u8 {
        ((self.a * u32::from(left) + self.b * u32::from(right) + UNIT / 2) >> SHIFT) as u8
    }
}

fn scan<const N: usize>(pixels: &[Rgb], columns: &[Pair], row: &mut [[u8; N]]) {
    for (&p, dst) in columns.iter().zip(row) {
        let (a, b) = (pixels[p.first], pixels[p.second]);
        for k in 0..N {
            dst[k] = p.mix(a[k], b[k]);
        }
    }
}

#[inline(always)]
fn write_line<const N: usize, T: Sample>(
    pixels: &mut [[T; 3]],
    a: &[[u8; N]],
    b: &[[u8; N]],
    p: Pair,
) {
    let top = a.as_flattened();
    let bottom = b.as_flattened();
    let mut line = [[0u8; 3]; EDGE];
    let row = line.as_flattened_mut();
    // Process 16 contiguous samples per iteration for either color layout.
    let mut gray = [0u8; EDGE];
    for k in 0..N {
        let pos = k * EDGE;
        let a = top[pos..].first_chunk::<EDGE>().unwrap();
        let b = bottom[pos..].first_chunk::<EDGE>().unwrap();
        let target = if N == 1 {
            &mut gray
        } else {
            row[pos..].first_chunk_mut::<EDGE>().unwrap()
        };
        for i in 0..EDGE {
            target[i] = p.mix(a[i], b[i]);
        }
    }
    if N == 1 {
        T::write_gray(pixels, &gray)
    } else {
        T::write(pixels, &line)
    }
}

#[inline(always)]
fn resize<const N: usize, T: Sample>(
    pixels: &[Rgb],
    src_w: usize,
    w: usize,
    h: usize,
    out: &mut [[T; 3]],
) {
    let src_h = pixels.len() / src_w;
    let columns: Vec<_> = (0..w).map(|i| Pair::new(i, src_w, w)).collect();
    // Upsampling needs only two adjacent rows. Retain the horizontal rounding
    // in these slots, then write each vertical result directly into its patch.
    let mut rows = [vec![[0u8; N]; w], vec![[0u8; N]; w]];
    let mut next = 0;
    for (y, group) in out.chunks_exact_mut(w * EDGE).enumerate() {
        for yoff in 0..EDGE {
            let p = Pair::new(y * EDGE + yoff, src_h, h);
            while next <= p.second {
                scan(
                    &pixels[next * src_w..][..src_w],
                    &columns,
                    &mut rows[next & 1],
                );
                next += 1;
            }
            let a = &rows[p.first & 1];
            let b = &rows[p.second & 1];
            for (x, patch) in group.as_chunks_mut::<AREA>().0.iter_mut().enumerate() {
                let at = x * EDGE;
                write_line(
                    &mut patch[yoff * EDGE..][..EDGE],
                    &a[at..][..EDGE],
                    &b[at..][..EDGE],
                    p,
                );
            }
        }
    }
}

// A reduction uses the original antialiased resize on the host. Its
// output already has the desired dimensions, so write complete patch
// rows directly, without allocating filters or resampling twice.
#[inline(always)]
fn split_patches<T: Sample>(pixels: &[Rgb], width: usize, out: &mut [[T; 3]]) {
    for (src, group) in pixels
        .chunks_exact(width * EDGE)
        .zip(out.chunks_exact_mut(width * EDGE))
    {
        for (y, row) in src.chunks_exact(width).enumerate() {
            for (line, patch) in row
                .as_chunks::<EDGE>()
                .0
                .iter()
                .zip(group.as_chunks_mut::<AREA>().0)
            {
                T::write(&mut patch[y * EDGE..(y + 1) * EDGE], line);
            }
        }
    }
}

trait Sample: Copy {
    const PAD: Self;
    fn write_gray(dst: &mut [[Self; 3]], row: &[u8; EDGE]);
    fn write(dst: &mut [[Self; 3]], row: &[Rgb; EDGE]);
}
impl Sample for u8 {
    const PAD: u8 = 0;

    #[inline(always)]
    fn write_gray(dst: &mut [[Self; 3]], row: &[u8; EDGE]) {
        let mut line = [[0u8; 3]; EDGE];
        for (j, v) in line.as_flattened_mut().iter_mut().enumerate() {
            *v = row[j / 3];
        }
        Self::write(dst, &line);
    }
    #[inline(always)]
    fn write(dst: &mut [[Self; 3]], row: &[Rgb; EDGE]) {
        dst.copy_from_slice(row);
    }
}

// Match Torch's mul_ and sub_ with two independent float32 roundings.
#[inline]
fn normalized_sample(byte: u8) -> f32 {
    f32::from(byte) * (2.0 / 255.0) - 1.0
}

impl Sample for f32 {
    const PAD: f32 = -1.0;

    #[inline(always)]
    fn write_gray(dst: &mut [[Self; 3]], row: &[u8; EDGE]) {
        // Normalize each neutral intensity only once, then replicate the result.
        let mono = row.map(normalized_sample);
        for (out, v) in dst.iter_mut().zip(mono) {
            *out = [v; 3];
        }
    }

    #[inline(always)]
    fn write(dst: &mut [[Self; 3]], row: &[Rgb; EDGE]) {
        for (v, &byte) in dst.as_flattened_mut().iter_mut().zip(row.as_flattened()) {
            *v = normalized_sample(byte);
        }
    }
}
/// Accelerator input stays packed RGB8, including zero-valued padding.
pub fn patches(width: usize, rgb: &[u8], shape: &[u32], out: &mut [u8]) -> Option<usize> {
    sample(width, rgb, shape, out)
}
/// CPU batches can skip the intermediate RGB8 array and two whole-tensor passes.
pub fn cpu_patches(width: usize, rgb: &[u8], shape: &[u32], out: &mut [f32]) -> Option<usize> {
    sample(width, rgb, shape, out)
}
// Validate the full destination before writing. Only the trailing patch
// slots may be padding. The host retains reductions and oversized grids.
fn sample<T: Sample>(width: usize, rgb: &[u8], shape: &[u32], out: &mut [T]) -> Option<usize> {
    let [cols, rows] = *shape else {
        return None;
    };
    let (cols, rows) = (cols as usize, rows as usize);
    if cols == 0 || rows == 0 || cols.checked_mul(rows)? > 512 {
        return None;
    }
    let (w, h) = (cols * EDGE, rows * EDGE);
    let (pixels, tail) = rgb.as_chunks::<3>();
    if width == 0
        || width > w
        || pixels.is_empty()
        || !tail.is_empty()
        || !pixels.len().is_multiple_of(width)
        || pixels.len() / width > h
        || out.len() < w * h * 3
        || out.len() > 512 * AREA * 3
        || !out.len().is_multiple_of(AREA * 3)
    {
        return None;
    }
    let (target, tail) = out.split_at_mut(w * h * 3);
    tail.fill(T::PAD);
    let dst = target.as_chunks_mut::<3>().0;
    if width == w && pixels.len() == w * h {
        crate::pattern::raster_rows(|| split_patches(pixels, w, dst));
        return Some(1);
    }
    let gray = pixels
        .iter()
        .fold(0u8, |sum, &[r, g, b]| sum | (r ^ g) | (g ^ b))
        == 0;
    crate::pattern::raster_rows(|| {
        if gray {
            resize::<1, _>(pixels, width, w, h, dst)
        } else {
            resize::<3, _>(pixels, width, w, h, dst)
        }
    });
    Some(1)
}

// Evaluate all requested NaFlex grids together. The host retains the
// aspect-ratio tiers and precision limits that choose between them.
fn fit_grid(width: usize, height: u32, limit: u32) -> [u32; 2] {
    let grid = |scale: f64| {
        [height as f64, width as f64].map(|n| (n * scale / EDGE as f64).ceil().max(1.0) as u32)
    };
    let count = |[h, w]: [u32; 2]| u64::from(h) * u64::from(w);
    // Match the worker's search including the stopping point near a
    // patch boundary. A continuous-area fit can change the winning grid.
    let fit = |mut lo: f64, mut hi: f64, budget: u32| {
        while hi - lo >= 1e-5 {
            let mid = (lo + hi) / 2.0;
            if count(grid(mid)) <= u64::from(budget) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        lo
    };
    let scale = fit(1e-5, 4.0, limit);
    let shape = grid(scale);
    if count(shape) < 64 {
        grid(fit(scale, 100.0, limit.min(64)))
    } else {
        shape
    }
}

pub fn grids(width: usize, plan: &[u32], out: &mut [u32]) -> Option<usize> {
    let (&height, limits) = plan.split_first()?;
    if !(1..=65535).contains(&width)
        || !(1..=65535).contains(&height)
        || !(1..=5).contains(&limits.len())
        || out.len() != limits.len() * 2
        || limits.iter().any(|n| !(1..=512).contains(n))
    {
        return None;
    }
    for (shape, &limit) in out.as_chunks_mut::<2>().0.iter_mut().zip(limits) {
        *shape = fit_grid(width, height, limit);
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aspect_grids_stay_within_budget_and_reject_bad_shapes() {
        let budgets = [128, 192, 256, 384, 512];
        for (w, h) in [
            (1, 1),
            (2, 43),
            (89, 113),
            (700, 31),
            (704, 931),
            (65535, 1),
            (65535, 65535),
        ] {
            let mut out = [0; 10];
            let plan = [h, 128, 192, 256, 384, 512];
            assert_eq!(grids(w, &plan, &mut out), Some(1));
            for (&[rows, cols], limit) in out.as_chunks::<2>().0.iter().zip(budgets) {
                assert!(rows >= 1 && cols >= 1 && rows * cols <= limit);
                assert_eq!(fit_grid(h as usize, w as u32, limit), [cols, rows]);
            }
        }
        let mut out = [19; 2];
        for plan in [&[0, 128][..], &[1, 513], &[1, 0], &[1], &[10, 1, 2]] {
            assert_eq!(grids(5, plan, &mut out), None);
        }
        assert!(grids(65536, &[6, 512], &mut out).is_none());
        assert_eq!(out, [19, 19]);
    }

    fn tap(line: usize, n: usize, d: usize) -> Pair {
        let center = (line as f64 + 0.5) * (n as f64 / d as f64);
        let first = (center - 0.5) as usize;
        let second = (first + 1).min(n - 1);
        let weight = |i: usize| (1.0 - (i as f64 - center + 0.5).abs()).max(0.0);
        let a = weight(first);
        let b = if second == first { 0.0 } else { weight(second) };
        let fixed = |v: f64| ((v / (a + b)) * f64::from(UNIT) + 0.5) as u32;
        Pair {
            first,
            second,
            a: fixed(a),
            b: fixed(b),
        }
    }

    #[test]
    fn fixed_pairs_match_two_separately_quantized_pillow_weights() {
        for count in [1, 2, 3, 5, 16, 29, 127, 511, 512] {
            let d = count * EDGE;
            for n in [1, 2, 3, d / 2 - 1, d / 2, d / 2 + 1, d - 1, d] {
                for i in 0..d {
                    assert_eq!(Pair::new(i, n, d), tap(i, n, d));
                }
            }
        }
    }

    fn compare(src: &[u8], width: usize, nx: usize, ny: usize) {
        let h = src.len() / width / 3;
        let shape = [nx as u32, ny as u32];
        let len = nx * ny * AREA * 3;
        let pad = AREA * 3;
        let mut bytes = vec![66; len + pad];
        let mut floats = vec![66.0; len + pad];
        assert_eq!(patches(width, src, &shape, &mut bytes), Some(1));
        assert_eq!(cpu_patches(width, src, &shape, &mut floats), Some(1));
        for y in 0..ny * EDGE {
            let t = tap(y, h, ny * EDGE);
            for x in 0..nx * EDGE {
                let p = tap(x, width, nx * EDGE);
                let patch = y / EDGE * nx + x / EDGE;
                let at = 3 * (patch * AREA + y % EDGE * EDGE + x % EDGE);
                for k in 0..3 {
                    let column = |v: usize| src[(v * width + p.first) * 3 + k];
                    let horizontal =
                        |v: usize| p.mix(column(v), src[(v * width + p.second) * 3 + k]);
                    let expected = t.mix(horizontal(t.first), horizontal(t.second));
                    assert_eq!(bytes[at + k], expected);
                    let unit = f32::from(expected) * (2.0f32 / 255.0);
                    assert_eq!(floats[at + k].to_bits(), (unit - 1.0).to_bits());
                }
            }
        }
        assert!(bytes[len..].iter().all(|&v| v == 0));
        assert!(floats[len..].iter().all(|&v| v == -1.0));
    }

    #[test]
    fn patch_order_and_two_pass_rounding_include_single_pixel_edges_and_padding() {
        for (w, h, nx, ny) in [
            (1, 1, 1, 1),
            (16, 16, 1, 1),
            (48, 32, 3, 2),
            (16, 160, 1, 10),
            (21, 19, 2, 3),
            (1, 143, 1, 10),
            (121, 2, 8, 1),
        ] {
            let mut rgb = Vec::new();
            for i in 0..w * h {
                rgb.extend([(i * 97 + 5) as u8; 3]);
            }
            compare(&rgb, w, nx, ny);
            *rgb.last_mut().unwrap() ^= 1;
            compare(&rgb, w, nx, ny);
        }
    }

    #[test]
    fn every_gray_level_keeps_rgb_bytes_and_normalization_bits() {
        for start in (0..256).step_by(EDGE) {
            let mono = std::array::from_fn(|i| (start + i) as u8);
            let mut bytes = [[199; 3]; EDGE];
            let mut floats = [[f32::NAN; 3]; EDGE];
            u8::write_gray(&mut bytes, &mono);
            f32::write_gray(&mut floats, &mono);
            for (i, &v) in mono.iter().enumerate() {
                assert_eq!(bytes[i], [v; 3]);
                let pixel = f32::from(v) * (2.0f32 / 255.0);
                assert_eq!(floats[i].map(f32::to_bits), [(pixel - 1.0).to_bits(); 3]);
            }
        }
    }

    #[test]
    fn malformed_and_reduced_crops_do_not_change_the_destination() {
        let mut out = vec![74; AREA * 3];
        let src = vec![0; 17 * 17 * 3];
        for (w, s, grid) in [
            (0, 3, [1, 1]),
            (1, 0, [1, 1]),
            (1, 4, [1, 1]),
            (2, 9, [1, 1]),
            (1, 3, [0, 1]),
            (1, 3, [u32::MAX, u32::MAX]),
            (17, 51, [1, 1]),
            (1, 51, [1, 1]),
            (1, 3, [2, 1]),
        ] {
            assert!(patches(w, &src[..s], &grid, &mut out).is_none());
        }
        assert!(patches(1, &src[..3], &[1, 1], &mut out[1..]).is_none());
        assert!(patches(1, &src[..3], &[1], &mut out).is_none());
        assert!(out.iter().all(|&v| v == 74));
    }
}
