//! PNG scanlines for grayscale masks and straight RGBA. Compression and container
//! handling stay with the host. No allocator, file access or image runtime.

mod binary;
#[cfg(test)]
mod color_tests;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
mod lanes;
#[cfg(target_arch = "x86_64")]
mod predict;

#[cfg(test)]
#[inline]
fn bit(value: u8) -> u8 {
    0u8.wrapping_sub(u8::from(value != 0))
}

#[inline]
fn average(a: u8, b: u8) -> u8 {
    ((u16::from(a) + u16::from(b)) >> 1) as u8
}

// PNG Paeth chooses the nearest sample to a + b - c. Compare it with
// the two midpoints between c and the neighbours instead. In a tie
// a neighbour wins over c. The neighbours can only tie for first when
// they have the same value.
#[inline]
pub(crate) fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let t = 3 * i16::from(c) - i16::from(a) - i16::from(b);
    let (lo, hi) = (a.min(b), a.max(b));
    if t <= i16::from(lo) {
        hi
    } else if t >= i16::from(hi) {
        lo
    } else {
        c
    }
}

fn prediction(kind: u8, left: u8, up: u8, diagonal: u8) -> u8 {
    match kind {
        1 => left,
        2 => up,
        3 => average(left, up),
        4 => paeth(left, up, diagonal),
        _ => 0,
    }
}

fn minimum_cost(costs: [u64; 5]) -> u8 {
    let mut best = 0;
    for i in 1..costs.len() {
        if costs[i] < costs[best] {
            best = i;
        }
    }
    best as u8
}

fn valid(mask: usize, width: usize, rows: usize) -> bool {
    width != 0
        && mask != 0
        && mask.is_multiple_of(width)
        && mask.checked_add(mask / width) == Some(rows)
}

fn filter_rows(
    input: &[u8],
    stride: usize,
    output: &mut [u8],
    encode: impl Fn(&[u8], &[u8], &mut [u8]),
) -> bool {
    if !valid(input.len(), stride, output.len()) {
        return false;
    }
    let mut previous: &[u8] = &[];
    for (row, line) in input
        .chunks_exact(stride)
        .zip(output.chunks_exact_mut(stride + 1))
    {
        if row.iter().all(|&v| v == 0) {
            line.fill(0);
        } else if row == previous {
            // Nonempty identical rows have zero Up cost and positive None/Sub.
            line.fill(0);
            line[0] = 2;
        } else {
            encode(row, previous, line);
        }
        previous = row;
    }
    true
}

/// Every nonzero input is ink. The destination has one extra byte per
/// scanline. Reject inconsistent shapes before writing to either view.
pub fn filter_mask(mask: &[u8], width: usize, output: &mut [u8]) -> bool {
    filter_rows(mask, width, output, binary::encode)
}

// Use byte neighbors from the same channel. The first pixel has no left
// neighbor. The first row has no previous scanline.
#[inline]
fn visit_color<const N: usize>(
    row: &[u8],
    previous: &[u8],
    mut pixel: impl FnMut(usize, u8, u8, u8, u8),
) {
    if previous.is_empty() {
        for (i, &value) in row.iter().enumerate() {
            pixel(i, value, if i < N { 0 } else { row[i - N] }, 0, 0);
        }
        return;
    }
    for i in 0..N {
        pixel(i, row[i], 0, previous[i], 0);
    }
    for i in N..row.len() {
        pixel(i, row[i], row[i - N], previous[i], previous[i - N]);
    }
}

// The first pixel has no left neighbour. Include any remainder in that
// prefix, leaving complete groups of 32 samples even on RGB24 rows.
// The first row is all prefix because its previous row is empty.
struct ColorRow<'a> {
    prefix: &'a [u8],
    above: &'a [u8],
    now: &'a [[u8; 32]],
    left: &'a [[u8; 32]],
    up: &'a [[u8; 32]],
    diagonal: &'a [[u8; 32]],
}

impl<'a> ColorRow<'a> {
    fn split<const N: usize>(row: &'a [u8], previous: &'a [u8]) -> Self {
        let head = if previous.is_empty() {
            row.len()
        } else {
            N + (row.len() - N) % 32
        };
        let (prefix, rest) = row.split_at(head);
        let (above, up) = previous.split_at(head.min(previous.len()));
        Self {
            prefix,
            above,
            now: rest.as_chunks::<32>().0,
            left: row[head - N..].as_chunks::<32>().0,
            up: up.as_chunks::<32>().0,
            diagonal: previous
                .get(head - N..)
                .unwrap_or_default()
                .as_chunks::<32>()
                .0,
        }
    }

    fn costs(&self) -> [u64; 5] {
        #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
        if self.now.len() >= 3 && is_x86_feature_detected!("avx2") {
            // SAFETY: runtime dispatch checks the feature before entry.
            return unsafe { lanes::score(self) };
        }
        let mut costs = [0u64; 5];
        for (i, chunk) in self.now.iter().enumerate() {
            // Each partial sum is at most 32 * 255. A fixed trip count
            // allows vectorization without relying on a CPU extension.
            let mut partial = [0u16; 5];
            let left = &self.left[i];
            let up = &self.up[i];
            let corner = &self.diagonal[i];
            for j in 0..32 {
                let errors = distances(chunk[j], left[j], up[j], corner[j]);
                for (cost, diff) in partial.iter_mut().zip(errors) {
                    *cost += u16::from(diff);
                }
            }
            for (cost, extra) in costs.iter_mut().zip(partial) {
                *cost += u64::from(extra);
            }
        }
        costs
    }

    fn emit<const N: usize, const KIND: u8>(&self, out: &mut [u8]) {
        let (start, rest) = out.split_at_mut(self.prefix.len());
        visit_color::<N>(self.prefix, self.above, |i, value, left, up, diagonal| {
            start[i] = value.wrapping_sub(prediction(KIND, left, up, diagonal));
        });
        #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
        if self.now.len() >= 3 && is_x86_feature_detected!("avx2") {
            // SAFETY: runtime dispatch checks the feature before entry.
            return unsafe { lanes::emit::<KIND>(self, rest) };
        }
        for (i, dst) in rest.as_chunks_mut::<32>().0.iter_mut().enumerate() {
            let left = &self.left[i];
            let up = &self.up[i];
            let corner = &self.diagonal[i];
            let src = &self.now[i];
            for j in 0..32 {
                dst[j] = src[j].wrapping_sub(prediction(KIND, left[j], up[j], corner[j]));
            }
        }
    }
}

#[inline]
fn distances(v: u8, left: u8, up: u8, corner: u8) -> [u8; 5] {
    [
        v,
        v.abs_diff(left),
        v.abs_diff(up),
        v.abs_diff(average(left, up)),
        v.abs_diff(paeth(left, up, corner)),
    ]
}

fn color_line<const N: usize>(row: &[u8], previous: &[u8], line: &mut [u8]) {
    let blocks = ColorRow::split::<N>(row, previous);
    let mut costs = blocks.costs();
    visit_color::<N>(
        blocks.prefix,
        blocks.above,
        |_, value, left, up, diagonal| {
            for (cost, diff) in costs.iter_mut().zip(distances(value, left, up, diagonal)) {
                *cost += u64::from(diff);
            }
        },
    );
    line[0] = minimum_cost(costs);
    emit_line::<N>(row, &blocks, line);
}

// Page storage decides the filter using its own sample phase. Apply that
// decision without scoring the row again, preserving the chosen filter byte.
pub(crate) fn filter_rgb_row(
    row: &[crate::rgba::Rgb],
    previous: &[crate::rgba::Rgb],
    line: &mut [u8],
) {
    let bytes = row.as_flattened();
    let blocks = ColorRow::split::<3>(bytes, previous.as_flattened());
    emit_line::<3>(bytes, &blocks, line);
}

fn emit_line<const N: usize>(row: &[u8], blocks: &ColorRow<'_>, line: &mut [u8]) {
    let kind = line[0];
    let data = &mut line[1..];
    match kind {
        1 => blocks.emit::<N, 1>(data),
        2 => blocks.emit::<N, 2>(data),
        3 => blocks.emit::<N, 3>(data),
        4 => blocks.emit::<N, 4>(data),
        _ => data.copy_from_slice(row),
    }
}

/// Write PNG scanlines for straight 8-bit RGB or RGBA without premultiplication,
/// quantization or zeroing color channels under transparent pixels.
fn filter_color<const N: usize>(rgba: &[u8], width: usize, output: &mut [u8]) -> bool {
    let Some(stride) = width.checked_mul(N) else {
        return false;
    };
    filter_rows(rgba, stride, output, color_line::<N>)
}

pub fn filter_rgba(rgba: &[u8], width: usize, output: &mut [u8]) -> bool {
    filter_color::<4>(rgba, width, output)
}

pub fn rgb_scanlines(width: usize, rgb: &[u8], out: &mut [u8]) -> Option<usize> {
    filter_color::<3>(rgb, width, out).then_some(1)
}
/// Decode all five grayscale predictors before reducing the samples to the
/// app's 0 / 1 representation. Non-binary legacy grayscale is valid too.
pub fn unfilter_mask(rows: &[u8], width: usize, out: &mut [u8]) -> bool {
    if !valid(out.len(), width, rows.len()) || rows.chunks_exact(width + 1).any(|line| line[0] > 4)
    {
        return false;
    }
    for (y, line) in rows.chunks_exact(width + 1).enumerate() {
        let (above, rest) = out.split_at_mut(y * width);
        let row = &mut rest[..width];
        let at = above.len().saturating_sub(width);
        let previous = &mut above[at..];
        restore::<1, 1>(line[0], &line[1..], previous, row);
        // Only the next row needs the exact preceding grayscale values.
        // Map the previous row to binary while it is still in cache.
        normalize(previous);
    }
    let start = out.len() - width;
    normalize(&mut out[start..]);
    true
}

fn normalize(row: &mut [u8]) {
    for v in row {
        *v = u8::from(*v != 0);
    }
}

// Decode the straight pixel values before any colour conversion or alpha
// premultiplication. Predictions for RGB reference only the three source
// channels, even when the output's preceding row already contains alpha.
#[inline]
fn unfilter_line<const CHANNELS: usize, const DEST: usize, const KIND: u8>(
    source: &[u8],
    previous: &[u8],
    output: &mut [u8],
) {
    let mut left = [0u8; 4];
    let mut diagonal = [0u8; 4];
    let mut above = previous.as_chunks::<DEST>().0.iter();
    for (sample, pixel) in source
        .as_chunks::<CHANNELS>()
        .0
        .iter()
        .zip(output.as_chunks_mut::<DEST>().0.iter_mut())
    {
        let prior = above.next().copied().unwrap_or([0; DEST]);
        for c in 0..CHANNELS.min(DEST) {
            let up = prior[c];
            left[c] = sample[c].wrapping_add(prediction(KIND, left[c], up, diagonal[c]));
            pixel[c] = left[c];
            diagonal[c] = up;
        }
        if CHANNELS == 1 && DEST >= 3 {
            pixel[1] = pixel[0];
            pixel[2] = pixel[0];
        }
        if DEST == 4 && CHANNELS != 4 {
            pixel[3] = 255;
        }
    }
}

// A zero residual reproduces the row above if left == diagonal.
// A nonzero run restores the dependency chain before the next check.
fn sparse_paeth(source: &[u8], previous: &[u8], output: &mut [u8]) {
    let (mut left, mut diagonal) = (0u8, 0u8);
    for ((chunk, prior), dst) in source
        .chunks(16)
        .zip(previous.chunks(16))
        .zip(output.chunks_mut(16))
    {
        if left == diagonal && chunk == [0u8; 16] {
            dst.copy_from_slice(prior);
            diagonal = prior[15];
            left = diagonal;
        } else {
            for ((&v, &above), pixel) in chunk.iter().zip(prior).zip(dst) {
                left = v.wrapping_add(paeth(left, above, diagonal));
                *pixel = left;
                diagonal = above;
            }
        }
    }
}

// The caller validates lengths and filter tags. A previous row is empty,
// zero-initialized, or decoded at this same depth (gray expanded to RGB).
pub(crate) fn restore<const CHANNELS: usize, const DEST: usize>(
    kind: u8,
    source: &[u8],
    previous: &[u8],
    row: &mut [u8],
) {
    // An absent scanline is zero. Up reduces to None, Paeth to Sub.
    let kind = match (kind, previous.is_empty()) {
        (2, true) => 0,
        (4, true) => 1,
        _ => kind,
    };
    #[cfg(target_arch = "x86_64")]
    if CHANNELS == 1
        && source.len() >= 32
        && kind <= 2
        && (kind == 1 || DEST > 1)
        && is_x86_feature_detected!("ssse3")
    {
        // SAFETY: SSSE3 was checked. Each call supplies full rows and the
        // Up path is used only with an already expanded grayscale row.
        unsafe {
            match kind {
                1 => predict::expand_gray::<DEST, true, false>(source, previous, row),
                2 => predict::expand_gray::<DEST, false, true>(source, previous, row),
                _ => predict::expand_gray::<DEST, false, false>(source, previous, row),
            }
        }
        return;
    }
    #[cfg(target_arch = "x86_64")]
    if matches!(CHANNELS, 3 | 4)
        && matches!(DEST, 3 | 4)
        && source.len() >= 32 * CHANNELS
        && (kind == 1 || (kind == 2 && CHANNELS != DEST))
        && is_x86_feature_detected!("ssse3")
    {
        // SAFETY: The SSSE3 check precedes entry. The Up predictor is
        // selected only with a complete previous row.
        unsafe {
            if kind == 1 {
                predict::color::<CHANNELS, DEST, false>(source, previous, row);
            } else {
                predict::color::<CHANNELS, DEST, true>(source, previous, row);
            }
        }
        return;
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    if matches!(CHANNELS, 3 | 4)
        && matches!(DEST, 3 | 4)
        && previous.len() == row.len()
        && row.len() >= 128
        && matches!(kind, 3 | 4)
        && is_x86_feature_detected!("avx2")
    {
        // SAFETY: The processor supports AVX2, and the previous row is complete.
        return unsafe { lanes::restore::<CHANNELS, DEST>(kind, source, previous, row) };
    }
    match kind {
        0 if CHANNELS == DEST => row.copy_from_slice(source),
        0 if CHANNELS == 3 && DEST == 4 => crate::packed_rgb::expand::<false>(
            source.as_chunks::<3>().0,
            row.as_chunks_mut::<4>().0,
        ),
        1 => unfilter_line::<CHANNELS, DEST, 1>(source, previous, row),
        // The Up predictor has no horizontal dependency. Work over
        // contiguous samples so LLVM can vectorize the common PNG rows.
        2 if CHANNELS == DEST && previous.len() == source.len() => {
            for ((dst, &residual), &above) in row.iter_mut().zip(source).zip(previous) {
                *dst = residual.wrapping_add(above);
            }
        }
        2 if CHANNELS == DEST => row.copy_from_slice(source),
        2 => unfilter_line::<CHANNELS, DEST, 2>(source, previous, row),
        3 => unfilter_line::<CHANNELS, DEST, 3>(source, previous, row),
        4 if CHANNELS == 1 && DEST == 1 => sparse_paeth(source, previous, row),
        4 => unfilter_line::<CHANNELS, DEST, 4>(source, previous, row),
        _ => unfilter_line::<CHANNELS, DEST, 0>(source, previous, row),
    }
}

fn unfilter_rows<const CHANNELS: usize, const DEST: usize>(
    rows: &[u8],
    width: usize,
    out: &mut [u8],
) -> bool {
    let Some(stride) = width.checked_mul(DEST) else {
        return false;
    };
    if stride == 0 || out.is_empty() || !out.len().is_multiple_of(stride) {
        return false;
    }
    let Some(scan) = width.checked_mul(CHANNELS).and_then(|n| n.checked_add(1)) else {
        return false;
    };
    if scan.checked_mul(out.len() / stride) != Some(rows.len())
        || rows.chunks_exact(scan).any(|line| line[0] > 4)
    {
        return false;
    }
    for (y, line) in rows.chunks_exact(scan).enumerate() {
        let (above, rest) = out.split_at_mut(y * stride);
        let row = &mut rest[..stride];
        let previous = &above[above.len().saturating_sub(stride)..];
        let source = &line[1..];
        restore::<CHANNELS, DEST>(line[0], source, previous, row);
    }
    true
}

pub fn gray_rgba(width: usize, rows: &[u8], out: &mut [u8]) -> Option<usize> {
    unfilter_rows::<1, 4>(rows, width, out).then_some(1)
}

pub fn unfilter_rgb(rows: &[u8], width: usize, out: &mut [u8]) -> bool {
    unfilter_rows::<3, 4>(rows, width, out)
}

pub fn unfilter_rgba(rows: &[u8], width: usize, out: &mut [u8]) -> bool {
    unfilter_rows::<4, 4>(rows, width, out)
}

// The model consumes three interleaved channels. An alpha predictor is
// independent from the RGB predictors, so the alpha lane can be omitted
// even for Paeth. Transparent RGB must not be premultiplied or replaced.
pub fn tensor_rgb(width: usize, rows: &[u8], format: &[u8], out: &mut [u8]) -> Option<usize> {
    let ok = match format {
        [1] => unfilter_rows::<1, 3>(rows, width, out),
        [3] => unfilter_rows::<3, 3>(rows, width, out),
        [4] => unfilter_rows::<4, 3>(rows, width, out),
        _ => return None,
    };
    ok.then_some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_all_rgb_and_rgba_filters_without_changing_hidden_colors() {
        for channels in [3, 4] {
            let mut image = vec![0u8; 5 * 17 * 4];
            let mut rows = Vec::new();
            for y in 0..5 {
                rows.push(y as u8);
                for x in 0..17 {
                    let i = (y * 17 + x) * 4;
                    for c in 0..channels {
                        let at = i + c;
                        let left = if x == 0 { 0 } else { image[at - 4] };
                        let up = if y == 0 { 0 } else { image[at - 68] };
                        let diagonal = if x == 0 || y == 0 { 0 } else { image[at - 72] };
                        image[at] = if c == 3 && x % 2 == 0 {
                            0
                        } else {
                            (at * 73 + 197) as u8
                        };
                        rows.push(image[at].wrapping_sub(prediction(y as u8, left, up, diagonal)));
                    }
                    if channels == 3 {
                        image[i + 3] = 255;
                    }
                }
            }
            let decode = if channels == 3 {
                unfilter_rgb
            } else {
                unfilter_rgba
            };
            let mut output = vec![22u8; image.len()];
            assert!(!decode(&rows, 0, &mut output));
            assert!(!decode(&rows, usize::MAX, &mut output));
            assert!(!decode(&rows, 17, &mut output[1..]));
            assert!(!decode(&rows[1..], 17, &mut output));
            let last = 4 * (channels * 17 + 1);
            rows[last] = 5;
            assert!(!decode(&rows, 17, &mut output));
            assert!(output.iter().all(|&v| v == 22));
            rows[last] = 4;
            assert!(decode(&rows, 17, &mut output));
            assert_eq!(output, image);
        }
    }

    #[test]
    fn writes_straight_rgba_as_pngjs_including_all_filters_and_alpha_zero() {
        let source = [
            70, 112, 249, 0, 178, 35, 224, 43, 227, 98, 159, 255, 70, 4, 17, 151, 45, 216, 138, 53,
            83, 99, 24, 125, 222, 227, 131, 22, 63, 123, 176, 176, 170, 159, 32, 210, 31, 49, 184,
            92, 53, 240, 29, 7, 20, 19, 48, 94, 96, 71, 144, 0, 254, 101, 27, 35, 230, 128, 229,
            165,
        ];
        // pngjs 8-bit RGBA filter-pack output, including the row tags.
        let expected = [
            1, 70, 112, 249, 0, 108, 179, 231, 43, 49, 63, 191, 212, 3, 35, 204, 149, 151, 177,
            197, 18, 212, 203, 198, 132, 227, 2, 152, 223, 114, 127, 18, 163, 38, 123, 87, 60, 8,
            85, 0, 31, 49, 184, 92, 53, 240, 29, 7, 20, 19, 48, 94, 4, 65, 22, 216, 164, 158, 117,
            254, 35, 232, 109, 181, 71,
        ];
        let mut output = [99; 65];
        assert!(filter_rgba(&source, 3, &mut output));
        assert_eq!(output, expected);
    }

    #[test]
    fn resolves_rgba_ties_in_filter_order_and_rejects_truncated_rows() {
        let rgba = [7, 19, 11, 4, 7, 19, 11, 4, 0, 0, 0, 0];
        let mut out = [88; 15];
        assert!(!filter_rgba(&rgba, 0, &mut out));
        assert!(!filter_rgba(&rgba, usize::MAX, &mut out));
        assert!(!filter_rgba(&rgba, 2, &mut out));
        assert!(!filter_rgba(&rgba[..11], 1, &mut out));
        assert!(!filter_rgba(&rgba, 1, &mut out[..14]));
        assert_eq!(out, [88; 15]);
        assert!(filter_rgba(&rgba, 1, &mut out));
        assert_eq!(out, [0, 7, 19, 11, 4, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    }

    #[test]
    fn exhausts_two_binary_rows_with_odd_width_and_ties() {
        let mut input = [0u8; 14];
        let mut filtered = [0u8; 16];
        let mut out = [0u8; 14];
        for pattern in 0..(1 << 14) {
            for (i, v) in input.iter_mut().enumerate() {
                *v = if pattern & (1 << i) == 0 {
                    0
                } else {
                    [1, 127, 255][i % 3]
                };
            }
            assert!(filter_mask(&input, 7, &mut filtered));
            for i in 0..2 {
                let samples = &input[i * 7..][..7];
                let above = &input[..i * 7];
                let cost = |kind: u8| -> usize {
                    samples
                        .iter()
                        .enumerate()
                        .map(|(x, &n)| {
                            let up = bit(*above.get(x).unwrap_or(&0));
                            let left = if x == 0 { 0 } else { bit(samples[x - 1]) };
                            let diagonal = if x == 0 {
                                0
                            } else {
                                bit(*above.get(x - 1).unwrap_or(&0))
                            };
                            usize::from(bit(n).abs_diff(prediction(kind, left, up, diagonal)))
                        })
                        .sum()
                };
                assert_eq!(filtered[8 * i], (0..=4).min_by_key(|&k| cost(k)).unwrap());
            }
            assert!(unfilter_mask(&filtered, 7, &mut out));
            assert_eq!(out, input.map(|v| u8::from(v != 0)));
        }
    }

    #[test]
    fn binary_predictors_match_scalar_costs_at_word_and_accumulator_edges() {
        let mut state = 54u32;
        for width in [
            1, 7, 8, 9, 15, 24, 31, 215, 2039, 2040, 2041, 2048, 4097, 65535,
        ] {
            let count = width * 17;
            let mut samples = vec![0u8; count];
            let mut output = vec![42u8; count + 17];
            for (i, v) in samples.iter_mut().enumerate() {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                *v = match i / width {
                    0 => 1,
                    1 => 255,
                    2 => 0,
                    3 => ((i % 2) * 128) as u8,
                    4 => u8::from(i % 8 == 7),
                    _ if state >> 30 == 1 || state >> 30 == 2 => state as u8,
                    _ => 0,
                };
            }
            assert!(filter_mask(&samples, width, &mut output));
            let mut restored = vec![0; count];
            assert!(unfilter_mask(&output, width, &mut restored));
            for (y, row) in output.chunks_exact(width + 1).enumerate() {
                let mut costs = [0u64; 5];
                for x in 0..width {
                    let i = y * width + x;
                    assert_eq!(restored[i], u8::from(samples[i] != 0));
                    let left = if x == 0 { 0 } else { bit(samples[i - 1]) };
                    let up = if y == 0 { 0 } else { bit(samples[i - width]) };
                    let diag = if y == 0 || x == 0 {
                        0
                    } else {
                        bit(samples[i - width - 1])
                    };
                    for (filter, sum) in costs.iter_mut().enumerate() {
                        *sum += u64::from(bit(samples[i]).abs_diff(prediction(
                            filter as u8,
                            left,
                            up,
                            diag,
                        )));
                    }
                }
                assert_eq!(row[0], minimum_cost(costs), "width {width}, row {y}");
            }
        }
    }

    #[test]
    fn accepts_non_binary_grayscale_and_checks_shape_before_writing() {
        let mut out = [9u8; 6];
        let rows = [0, 0, 1, 200, 2, 1, 255, 56];
        assert!(!unfilter_mask(&rows, 0, &mut out));
        assert!(!unfilter_mask(&rows, usize::MAX, &mut out));
        assert!(!unfilter_mask(&rows, 2, &mut out));
        assert!(!unfilter_mask(&[0, 1, 2, 3, 5, 1, 2, 3], 3, &mut out));
        assert!(!filter_mask(&[1, 0, 0, 1], 4, &mut out));
        assert_eq!(out, [9; 6]);
        assert!(unfilter_mask(&rows, 3, &mut out));
        assert_eq!(out, [0, 1, 1, 1, 0, 0]);
    }
}
