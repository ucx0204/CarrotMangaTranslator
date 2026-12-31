//! PNG scanlines for grayscale masks and straight RGBA. Compression and container
//! handling stay with the host. No allocator, file access or image runtime.

#[inline]
fn bit(value: u8) -> u8 {
    0u8.wrapping_sub(u8::from(value != 0))
}

#[inline]
fn average(a: u8, b: u8) -> u8 {
    ((u16::from(a) + u16::from(b)) >> 1) as u8
}

// PNG Paeth predictor. Ties prefer the left pixel, then the pixel above.
#[inline]
pub(crate) fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let pa = b.abs_diff(c);
    let pb = a.abs_diff(c);
    let pc = (i16::from(a) + i16::from(b) - 2 * i16::from(c)).unsigned_abs();
    let nearest = if pa <= pb { a } else { b };
    if pc < u16::from(pa.min(pb)) {
        c
    } else {
        nearest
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

// Match the existing writer's minimum absolute residual *before* wrapping,
// and its filter order on ties. Evaluate all five filters in one traversal.
fn choose(row: &[u8], previous: &[u8]) -> u8 {
    let mut costs = [0u64; 5];
    let mut left = 0;
    let mut diagonal = 0;
    for (x, &sample) in row.iter().enumerate() {
        let gray = bit(sample);
        let up = bit(previous.get(x).copied().unwrap_or(0));
        // When the three predictors are binary, Paeth selects their
        // shared value if a == b, or the one different from c otherwise.
        let predicted = (left & up) | ((left | up) & !diagonal);
        costs[0] += u64::from(gray);
        costs[1] += u64::from(gray.abs_diff(left));
        costs[2] += u64::from(gray.abs_diff(up));
        costs[3] += u64::from(gray.abs_diff(average(left, up)));
        costs[4] += u64::from(gray.abs_diff(predicted));
        left = gray;
        diagonal = up;
    }
    minimum_cost(costs)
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
    filter_rows(mask, width, output, |row, previous, line| {
        let kind = choose(row, previous);
        line[0] = kind;
        let (mut left, mut diagonal) = (0, 0);
        for (x, &sample) in row.iter().enumerate() {
            let up = bit(previous.get(x).copied().unwrap_or(0));
            let gray = bit(sample);
            line[x + 1] = gray.wrapping_sub(prediction(kind, left, up, diagonal));
            left = gray;
            diagonal = up;
        }
    })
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

fn color_filter<const N: usize>(row: &[u8], previous: &[u8]) -> u8 {
    let mut costs = [0u64; 5];
    visit_color::<N>(row, previous, |_, value, left, up, diagonal| {
        costs[0] += u64::from(value);
        costs[1] += u64::from(value.abs_diff(left));
        costs[2] += u64::from(value.abs_diff(up));
        costs[3] += u64::from(value.abs_diff(average(left, up)));
        costs[4] += u64::from(value.abs_diff(paeth(left, up, diagonal)));
    });
    minimum_cost(costs)
}

fn encode_color<const N: usize, const KIND: u8>(row: &[u8], previous: &[u8], filtered: &mut [u8]) {
    visit_color::<N>(row, previous, |i, value, left, up, diagonal| {
        filtered[i] = value.wrapping_sub(prediction(KIND, left, up, diagonal));
    });
}

/// Write PNG scanlines for straight 8-bit RGB or RGBA without premultiplication,
/// quantization or zeroing color channels under transparent pixels.
fn filter_color<const N: usize>(rgba: &[u8], width: usize, output: &mut [u8]) -> bool {
    let Some(stride) = width.checked_mul(N) else {
        return false;
    };
    filter_rows(rgba, stride, output, |row, previous, line| {
        let kind = color_filter::<N>(row, previous);
        line[0] = kind;
        let data = &mut line[1..];
        match kind {
            1 => encode_color::<N, 1>(row, previous, data),
            2 => encode_color::<N, 2>(row, previous, data),
            3 => encode_color::<N, 3>(row, previous, data),
            4 => encode_color::<N, 4>(row, previous, data),
            _ => data.copy_from_slice(row),
        }
    })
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
        let previous = &above[above.len().saturating_sub(width)..];
        if line[0] == 0 {
            row.copy_from_slice(&line[1..]);
            continue;
        }
        let (mut left, mut diagonal) = (0, 0);
        for (x, dst) in row.iter_mut().enumerate() {
            let up = previous.get(x).copied().unwrap_or(0);
            left = line[x + 1].wrapping_add(prediction(line[0], left, up, diagonal));
            *dst = left;
            diagonal = up;
        }
    }
    for v in out {
        *v = u8::from(*v != 0);
    }
    true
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
    for (x, (sample, pixel)) in source
        .as_chunks::<CHANNELS>()
        .0
        .iter()
        .zip(output.as_chunks_mut::<DEST>().0.iter_mut())
        .enumerate()
    {
        for c in 0..CHANNELS.min(DEST) {
            let up = previous.get(DEST * x + c).copied().unwrap_or(0);
            left[c] = sample[c].wrapping_add(prediction(KIND, left[c], up, diagonal[c]));
            pixel[c] = left[c];
            diagonal[c] = up;
        }
        if CHANNELS == 1 {
            pixel[1] = pixel[0];
            pixel[2] = pixel[0];
        }
        if DEST == 4 && CHANNELS != 4 {
            pixel[3] = 255;
        }
    }
}

// The row lengths and the filter byte are validated once by the caller.
pub(crate) fn restore<const CHANNELS: usize, const DEST: usize>(
    kind: u8,
    source: &[u8],
    previous: &[u8],
    row: &mut [u8],
) {
    match kind {
        0 if CHANNELS == DEST => row.copy_from_slice(source),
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
