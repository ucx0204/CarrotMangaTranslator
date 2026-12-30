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

struct Columns {
    source: Vec<usize>,
    offsets: Vec<usize>,
    weights: Vec<f64>,
}

impl Columns {
    fn new(width: usize, scaled: usize) -> Self {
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
        Self {
            source,
            offsets,
            weights,
        }
    }

    // A single source traversal produces all three channels. Narrow the
    // horizontal sums to f32 before applying the vertical weights, matching
    // the portable intermediate Float32Array exactly.
    fn sample(&self, src: &[[u8; 4]], horizontal: &mut [[f32; 3]]) {
        for (x, dst) in horizontal.iter_mut().enumerate() {
            let weights = &self.weights[self.offsets[x]..self.offsets[x + 1]];
            let first = self.source[x];
            let mut result = [0.; 3];
            for (&weight, pixel) in weights.iter().zip(&src[first..]) {
                result[0] += weight * f64::from(pixel[2]);
                result[1] += weight * f64::from(pixel[1]);
                result[2] += weight * f64::from(pixel[0]);
            }
            *dst = result.map(|v| v as f32);
        }
    }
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

    fn write(self, output: &mut [f32], y: usize, row: &[[f64; 3]]) {
        let plane = self.stride * self.lines;
        for (c, table) in NORMALIZED.iter().enumerate() {
            let start = c * plane + y * self.stride;
            let line = &mut output[start..start + self.stride];
            for (pixel, v) in line.iter_mut().zip(row) {
                *pixel = table[v[c].round_ties_even().clamp(0., 255.) as usize];
            }
            line[row.len()..].fill(table[255]);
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
    let columns = Columns::new(size.width, size.scaled_width);
    let mut horizontal = vec![[0f32; 3]; size.scaled_width];
    let mut sums = vec![[0f64; 3]; size.scaled_width];
    let mut cached = None;
    for y in rows.start..size.scaled_height.min(rows.end) {
        sums.fill([0.; 3]);
        let vertical = Filter::new(size.height, size.scaled_height, y);
        for i in vertical.indices() {
            if cached != Some(i) {
                columns.sample(&source[i * size.width..][..size.width], &mut horizontal);
                cached = Some(i);
            }
            let weight = vertical.weight(i);
            for (s, line) in sums.iter_mut().zip(&horizontal) {
                for c in 0..3 {
                    s[c] += weight * f64::from(line[c]);
                }
            }
        }
        size.write(output, y, &sums);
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
