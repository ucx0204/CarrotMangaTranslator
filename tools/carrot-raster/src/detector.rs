//! Stream an image into Koharu's planar RGB input. Interpolate pixel
//! centres on enlargement, integrate covered area on reduction and keep
//! the white padding on the right and bottom of the canvas.
use std::ops::Range;

const MEAN: [f64; 3] = [0.485, 0.456, 0.406];
const STD: [f64; 3] = [0.229, 0.224, 0.225];
const fn normalization() -> [[f32; 256]; 3] {
    let mut output = [[0.; 256]; 3];
    let mut c = 0;
    while c < 3 {
        let mut v = 0;
        while v < 256 {
            output[c][v] = ((v as f64 / 255. - MEAN[c]) / STD[c]) as f32;
            v += 1;
        }
        c += 1;
    }
    output
}
const NORMALIZED: [[f32; 256]; 3] = normalization();

// Horizontal neighbours may be sampled repeatedly. Load their exact byte
// values as doubles without an integer conversion for each weighted tap.
const SAMPLES: [f64; 256] = {
    let mut values = [0.; 256];
    let mut i = 0;
    while i < values.len() {
        values[i] = i as f64;
        i += 1;
    }
    values
};

#[derive(Clone, Copy)]
struct Filter {
    first: usize,
    start: f64,
    end: f64,
    scale: f64,
}

impl Filter {
    fn new(input: usize, output: usize, i: usize) -> Self {
        let scale = input as f64 / output as f64;
        if scale <= 1. {
            let point = ((i as f64 + 0.5) * scale - 0.5).clamp(0., (input - 1) as f64);
            let first = point.floor() as usize;
            let fraction = point - first as f64;
            Self {
                first,
                start: fraction,
                end: if fraction == 0. { 1. } else { 2. },
                scale,
            }
        } else {
            let start = i as f64 * scale;
            let end = (input as f64).min((i + 1) as f64 * scale);
            Self {
                first: start.floor() as usize,
                start,
                end,
                scale,
            }
        }
    }
    fn indices(self) -> Range<usize> {
        let end = if self.scale <= 1. {
            self.first + self.end as usize
        } else {
            self.end.ceil() as usize
        };
        self.first..end
    }
    fn weight(self, i: usize) -> f64 {
        if self.scale <= 1. {
            if i == self.first {
                1. - self.start
            } else {
                self.start
            }
        } else {
            (self.end.min((i + 1) as f64) - self.start.max(i as f64)) / self.scale
        }
    }
}

struct Pair {
    left: usize,
    weight: f64,
}

enum Columns {
    Interpolate(Vec<Pair>),
    Integrate {
        source: Vec<usize>,
        offsets: Vec<usize>,
        weights: Vec<f64>,
    },
}

#[inline]
fn integrated_pixel<const C: usize>(src: &[[u8; 4]], weights: &[f64]) -> [f32; C] {
    let mut result = [0.; C];
    for (&weight, pixel) in weights.iter().zip(src) {
        for c in 0..C {
            result[c] += weight * SAMPLES[usize::from(pixel[2 - c])];
        }
    }
    result.map(|v| v as f32)
}

impl Columns {
    fn new(width: usize, scaled: usize) -> Self {
        if width > 1 && scaled >= width {
            let pairs = (0..scaled)
                .map(|x| {
                    let filter = Filter::new(width, scaled, x);
                    if filter.first == width - 1 {
                        // Repeat the right boundary with weight 1 on the
                        // last pixel, keeping both source indices in range.
                        Pair {
                            left: width - 2,
                            weight: 1.,
                        }
                    } else {
                        Pair {
                            left: filter.first,
                            weight: filter.start,
                        }
                    }
                })
                .collect();
            return Self::Interpolate(pairs);
        }
        let mut weights = Vec::with_capacity(width + 2 * scaled);
        let mut source = Vec::with_capacity(scaled);
        let mut offsets = Vec::with_capacity(scaled + 1);
        offsets.push(0);
        for x in 0..scaled {
            let filter = Filter::new(width, scaled, x);
            source.push(filter.first);
            weights.extend(filter.indices().map(|i| filter.weight(i)));
            offsets.push(weights.len());
        }
        Self::Integrate {
            source,
            offsets,
            weights,
        }
    }

    // Narrow horizontal sums before applying vertical weights, matching
    // the intermediate Float32Array. For a neutral stripe C = 1, else 3.
    #[inline(always)]
    fn sample<const C: usize>(&self, src: &[[u8; 4]], row: &mut [[f32; C]]) {
        match self {
            Self::Interpolate(pairs) => {
                for (dst, &Pair { left, weight }) in row.iter_mut().zip(pairs) {
                    let pair = &src[left..][..2];
                    *dst = std::array::from_fn(|c| {
                        ((1. - weight) * SAMPLES[usize::from(pair[0][2 - c])]
                            + weight * SAMPLES[usize::from(pair[1][2 - c])])
                            as f32
                    });
                }
            }
            Self::Integrate {
                source,
                offsets,
                weights,
            } => {
                for ((dst, &first), bounds) in row.iter_mut().zip(source).zip(offsets.windows(2)) {
                    let weights = &weights[bounds[0]..bounds[1]];
                    let pixels = &src[first..];
                    // Small reductions mostly straddle two or three pixels.
                    // Show both lengths to the compiler without changing tap order.
                    *dst = match weights {
                        [_, _] => integrated_pixel(&pixels[..2], weights),
                        [_, _, _] => integrated_pixel(&pixels[..3], weights),
                        _ => integrated_pixel(pixels, weights),
                    };
                }
            }
        }
    }
}

// All contributions are nonnegative and sum to at most 255 (up to
// floating point error). At 2^52 the spacing between adjacent doubles
// is one. Addition performs the ties-to-even rounding in that interval.
fn level(value: f64) -> f64 {
    const UNIT: f64 = (1_u64 << 52) as f64;
    (value + UNIT) - UNIT
}

// Keep vertical rounding and normalization together so adjacent columns
// can be vectorized. Check the affine form against the original Float32
// table at every quantized input, including both ends of every rounding tie.
fn rgb<const C: usize>(value: [f64; C]) -> [f32; 3] {
    std::array::from_fn(|c| {
        let v = level(value[if C == 1 { 0 } else { c }]);
        (v * (1. / (255. * STD[c])) - MEAN[c] / STD[c]) as f32
    })
}

#[derive(Clone, Copy)]
pub struct DetectorSize {
    pub width: usize,
    pub height: usize,
    pub stride: usize,
    pub lines: usize,
    pub scaled_width: usize,
    pub scaled_height: usize,
}

impl DetectorSize {
    pub(crate) fn read(plan: &[u32]) -> Option<Self> {
        let &[width, height, stride, lines, scaled_width, scaled_height] = plan else {
            return None;
        };
        Some(Self {
            width: width as usize,
            height: height as usize,
            stride: stride as usize,
            lines: lines as usize,
            scaled_width: scaled_width as usize,
            scaled_height: scaled_height as usize,
        })
    }

    fn valid(self, input: usize, output: usize, rows: &Range<usize>) -> bool {
        [
            self.width,
            self.height,
            self.lines,
            self.stride,
            self.scaled_width,
            self.scaled_height,
        ]
        .iter()
        .all(|v| (1..=65535).contains(v))
            && self.scaled_height <= self.lines
            && self.scaled_width <= self.stride
            && rows.start < rows.end
            && rows.end <= self.lines
            && self.width * self.height <= 120_000_000
            && self.stride * self.lines <= 120_000_000
            && input == self.width * self.height * 4
            && output == 3 * self.stride * self.lines
    }

    #[inline(always)]
    fn write(self, output: &mut [f32], y: usize, row: impl Iterator<Item = [f32; 3]>) {
        let plane = self.stride * self.lines;
        let (r, tail) = output.split_at_mut(plane);
        let (g, b) = tail.split_at_mut(plane);
        let [red, green, blue] = [r, g, b].map(|part| &mut part[y * self.stride..][..self.stride]);
        for (((r, g), b), [rv, gv, bv]) in red.iter_mut().zip(&mut *green).zip(&mut *blue).zip(row)
        {
            *r = rv;
            *g = gv;
            *b = bv;
        }
        for (line, table) in [red, green, blue].into_iter().zip(&NORMALIZED) {
            line[self.scaled_width..].fill(table[255]);
        }
    }

    fn resize<const C: usize>(self, src: &[[u8; 4]], rows: Range<usize>, output: &mut [f32]) {
        #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
        if is_x86_feature_detected!("avx2") {
            // SAFETY: only call the wide implementation on a supporting CPU.
            return unsafe { self.resize_wide::<C>(src, rows, output) };
        }
        self.resize_rows::<C>(src, rows, output);
    }

    // Inline the same filters and normalization into both targets. The
    // compiler can process more columns together without changing precision.
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    #[target_feature(enable = "avx2")]
    fn resize_wide<const C: usize>(self, src: &[[u8; 4]], rows: Range<usize>, output: &mut [f32]) {
        self.resize_rows::<C>(src, rows, output);
    }

    #[inline(always)]
    fn resize_rows<const C: usize>(self, src: &[[u8; 4]], rows: Range<usize>, output: &mut [f32]) {
        let columns = Columns::new(self.width, self.scaled_width);
        let source = |y: usize| &src[y * self.width..][..self.width];
        let vertical = |y| Filter::new(self.height, self.scaled_height, y);
        if self.height <= self.scaled_height {
            // Two adjacent enlarging samples can share both source rows.
            // Keep only those lines, and combine directly into the planes.
            let mut cache = [(); 2].map(|_| (usize::MAX, vec![[0.; C]; self.scaled_width]));
            for y in rows {
                let filter = vertical(y);
                if cache[1].0 == filter.first {
                    cache.swap(0, 1);
                }
                for (i, (tag, row)) in filter.indices().zip(&mut cache) {
                    if *tag != i {
                        columns.sample(source(i), row);
                        *tag = i;
                    }
                }
                let [(_, top), (_, bottom)] = &cache;
                let weight = filter.start;
                self.write(
                    output,
                    y,
                    top.iter().zip(bottom).map(|(a, b)| {
                        rgb::<C>(std::array::from_fn(|c| {
                            (1. - weight) * f64::from(a[c]) + weight * f64::from(b[c])
                        }))
                    }),
                );
            }
            return;
        }
        // On reduction only the last contributing row can overlap the next
        // destination. Stream even a very wide filter with bounded memory.
        let mut line = vec![[0f32; C]; self.scaled_width];
        let mut sums = vec![[0f64; C]; self.scaled_width];
        let mut cached = usize::MAX;
        for y in rows {
            let filter = vertical(y);
            // A reduction spans more than one source row. Start directly
            // with its first term, then normalize as we add the last term.
            let indices = filter.indices();
            debug_assert!(indices.len() >= 2);
            let last = indices.end - 1;
            for i in indices {
                if cached != i {
                    columns.sample(source(i), &mut line);
                    cached = i;
                }
                let weight = filter.weight(i);
                if i == filter.first {
                    for (sum, pixel) in sums.iter_mut().zip(&line) {
                        *sum = std::array::from_fn(|c| weight * f64::from(pixel[c]));
                    }
                } else if i == last {
                    self.write(
                        output,
                        y,
                        sums.iter().zip(&line).map(|(sum, pixel)| {
                            rgb::<C>(std::array::from_fn(|c| {
                                sum[c] + weight * f64::from(pixel[c])
                            }))
                        }),
                    );
                } else {
                    for (sum, pixel) in sums.iter_mut().zip(&line) {
                        for c in 0..C {
                            sum[c] += weight * f64::from(pixel[c]);
                        }
                    }
                }
            }
        }
    }
}

/// Compute a caller-selected stripe without materializing an intermediate
/// resized image. The host may check cancellation between calls.
pub fn detector_input(
    page: &[u8],
    size: DetectorSize,
    rows: Range<usize>,
    output: &mut [f32],
) -> bool {
    if !size.valid(page.len(), output.len(), &rows) {
        return false;
    }
    let (source, _) = page.as_chunks::<4>();
    let plane = size.stride * size.lines;
    if rows.end > size.scaled_height {
        let start = rows.start.max(size.scaled_height) * size.stride;
        let end = rows.end * size.stride;
        for (c, table) in NORMALIZED.iter().enumerate() {
            output[c * plane + start..c * plane + end].fill(table[255]);
        }
    }
    if rows.start >= size.scaled_height {
        return true;
    }
    let rows = rows.start..rows.end.min(size.scaled_height);
    if size.width == size.scaled_width && size.height == size.scaled_height {
        for y in rows {
            let line = &source[y * size.width..][..size.width];
            size.write(
                output,
                y,
                line.iter().map(|&[b, g, r, _]| {
                    [
                        NORMALIZED[0][usize::from(r)],
                        NORMALIZED[1][usize::from(g)],
                        NORMALIZED[2][usize::from(b)],
                    ]
                }),
            );
        }
        return true;
    }
    let first = Filter::new(size.height, size.scaled_height, rows.start).first;
    let end = Filter::new(size.height, size.scaled_height, rows.end - 1)
        .indices()
        .end;
    let pixels = &source[first * size.width..end * size.width];
    if crate::model_frame::monochrome(pixels) {
        size.resize::<1>(source, rows, output);
    } else {
        size.resize::<3>(source, rows, output);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn size() -> DetectorSize {
        DetectorSize {
            width: 2,
            height: 2,
            stride: 4,
            lines: 4,
            scaled_width: 4,
            scaled_height: 4,
        }
    }

    #[test]
    fn every_quantization_boundary_and_adjacent_double_round_ties_to_even() {
        for i in 0..255 {
            let tie = f64::from(i) + 0.5;
            for value in [tie.next_down(), tie, tie.next_up()] {
                let rounded = value.round_ties_even();
                assert_eq!(level(value), rounded);
                let expected = NORMALIZED.map(|table| table[rounded as usize].to_bits());
                assert_eq!(rgb([value]).map(f32::to_bits), expected);
                assert_eq!(rgb([value; 3]).map(f32::to_bits), expected);
            }
        }
    }

    #[test]
    fn stripe_cache_matches_a_single_pixel_reference_for_mixed_scales() {
        for (width, height, scaled_width, scaled_height) in [
            (1, 1, 17, 19),
            (1, 13, 1, 19),
            (11, 17, 23, 4),
            (4, 3, 31, 29),
            (9, 23, 9, 23),
            (11, 17, 5, 33),
            (8, 8, 4, 4),
            (24, 33, 16, 22),
            (63, 96, 20, 21),
            (31, 34, 30, 33),
            (257, 263, 1, 2),
        ] {
            let stride = scaled_width + 3;
            let lines = scaled_height + 4;
            let plane = stride * lines;
            let size = DetectorSize {
                width,
                height,
                stride,
                lines,
                scaled_width,
                scaled_height,
            };
            let mut page = Vec::new();
            for i in 0..width * height {
                let v = (i * 109 + i / width * 83) as u8;
                page.extend_from_slice(&[v, v, v, i as u8]);
            }
            for colored in [false, true] {
                if colored {
                    let last = page.len() - 4;
                    page[last] ^= 255;
                }
                let mut out = vec![-1.; plane * 3];
                for row in (0..lines).step_by(3) {
                    assert!(detector_input(
                        &page,
                        size,
                        row..(row + 3).min(lines),
                        &mut out
                    ));
                }
                let mut portable = vec![0.; plane * 3];
                let pixels = page.as_chunks::<4>().0;
                if colored {
                    size.resize_rows::<3>(pixels, 0..scaled_height, &mut portable);
                } else {
                    size.resize_rows::<1>(pixels, 0..scaled_height, &mut portable);
                }
                for y in 0..scaled_height {
                    let fy = Filter::new(height, scaled_height, y);
                    for x in 0..scaled_width {
                        let fx = Filter::new(width, scaled_width, x);
                        for (c, levels) in NORMALIZED.iter().enumerate() {
                            let mut sum = 0.;
                            for sy in fy.indices() {
                                let mut line = 0.;
                                for sx in fx.indices() {
                                    let p = page[4 * (sy * width + sx) + 2 - c];
                                    line += fx.weight(sx) * f64::from(p);
                                }
                                sum += fy.weight(sy) * f64::from(line as f32);
                            }
                            let offset = c * plane + y * stride + x;
                            let expected = levels[sum.round_ties_even() as usize].to_bits();
                            assert_eq!(out[offset].to_bits(), expected);
                            assert_eq!(portable[offset].to_bits(), expected);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn centre_interpolation_ignores_alpha_and_keeps_white_padding() {
        let page = [
            0, 2, 255, 0, 10, 4, 255, 255, 100, 10, 255, 100, 30, 32, 23, 20,
        ];
        let mut out = [0.; 48];
        let dimensions = DetectorSize {
            scaled_height: 3,
            ..size()
        };
        assert!(detector_input(&page, dimensions, 0..4, &mut out));
        assert_eq!(out[0], NORMALIZED[0][255]);
        assert_eq!(out[16], NORMALIZED[1][2]);
        assert_eq!(out[32 + 1], NORMALIZED[2][2]);
        assert_eq!(out[32 + 2], NORMALIZED[2][8]);
        assert_eq!(out[32 + 4], NORMALIZED[2][50]);
        assert_eq!(out[47], NORMALIZED[2][255]);
    }

    #[test]
    fn downsampling_and_stripe_boundaries_are_identical() {
        let input: Vec<_> = (0..4 * 11 * 17).map(|i| (i * 37) as u8).collect();
        let dimensions = DetectorSize {
            width: 11,
            height: 17,
            scaled_width: 3,
            ..size()
        };
        let mut a = [1.; 48];
        let mut b = [0.; 48];
        assert!(detector_input(&input, dimensions, 0..4, &mut a));
        for y in 0..4 {
            assert!(detector_input(&input, dimensions, y..y + 1, &mut b));
        }
        assert_eq!(a, b);
        assert_eq!(a[3], NORMALIZED[0][255]);
        assert!(!detector_input(&input, dimensions, 0..5, &mut b));
        assert!(!detector_input(&input, dimensions, 0..4, &mut b[..47]));
        assert!(!detector_input(&input[1..], dimensions, 0..4, &mut b));
        assert_eq!(a, b);
    }
}
