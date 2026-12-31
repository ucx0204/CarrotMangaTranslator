//! Common intervals in the bands of the typesetter. A span must be open
//! across every scan line, including the two ends of a curved balloon.
//! Consume the mask directly instead of constructing and intersecting a
//! list of runs for each line. Ties go to the first (leftmost/topmost) run.

use crate::ocr::shape;

#[derive(Clone, Copy, Default)]
struct Opening {
    best: usize,
    end: usize,
    current: usize,
}
impl Opening {
    fn extend(&mut self, end: usize, len: usize) {
        self.current += len;
        if self.current > self.best {
            self.best = self.current;
            self.end = end;
        }
    }
    fn accept(&mut self, index: usize, available: bool) {
        if available {
            self.extend(index + 1, 1);
        } else {
            self.current = 0;
        }
    }
    fn write(self, pair: &mut [u32]) {
        pair[0] = (self.end - self.best) as u32;
        pair[1] = self.end as u32;
    }
}

// The high bit marks every nonzero byte. Masking the high bits before
// addition makes each lane independent even when the mask contains 255.
fn occupied(row: &[u8], x: usize) -> u64 {
    const LOW: u64 = 0x7f7f_7f7f_7f7f_7f7f;
    let bytes = u64::from_le_bytes(row[x..x + 8].try_into().unwrap());
    (((bytes & LOW) + LOW) | bytes) & !LOW
}

fn horizontal(rows: &[u8], width: usize) -> Opening {
    let mut result = Opening::default();
    let mut x = 0;
    while x + 8 <= width {
        let mut bits = occupied(rows, x);
        if bits != 0 {
            for row in rows[width..].chunks_exact(width) {
                bits &= occupied(row, x);
            }
        }
        match bits {
            0 => result.current = 0,
            0x8080_8080_8080_8080 => result.extend(x + 8, 8),
            _ => {
                for i in 0..8 {
                    result.accept(x + i, bits & 0x80 != 0);
                    bits >>= 8;
                }
            }
        }
        x += 8;
    }
    for pos in x..width {
        result.accept(pos, rows.chunks_exact(width).all(|row| row[pos] != 0));
    }
    result
}

const MAX_BANDS: usize = 96;

/// Vertical layout is common for Japanese lettering. Visit the columns
/// together to keep long thin masks sequential and avoid a transposed page.
fn vertical(input: &[u8], width: usize, step: usize, output: &mut [u32]) {
    let mut openings = [Opening::default(); MAX_BANDS];
    for (y, row) in input.chunks_exact(width).enumerate() {
        for (current, band) in openings.iter_mut().zip(row.chunks(step)) {
            current.accept(y, !band.contains(&0));
        }
    }
    for (slot, span) in output.as_chunks_mut::<2>().0.iter_mut().zip(openings) {
        span.write(slot);
    }
}

/// The caller supplies the band pitch, and retains ownership of
/// page-space normalization, padding and region selection.
pub fn bands(width: usize, mask: &[u8], plan: &[u32], out: &mut [u32]) -> Option<usize> {
    let height = shape(mask.len(), width)?;
    let &[vertical_text, pitch] = plan else {
        return None;
    };
    let step = pitch as usize;
    let length = match vertical_text {
        0 => height,
        1 => width,
        _ => return None,
    };
    if step == 0 || step > length {
        return None;
    }
    let count = length.div_ceil(step);
    if count > MAX_BANDS || out.len() != count * 2 {
        return None;
    }
    if vertical_text == 1 {
        vertical(mask, width, step, out);
    } else {
        for (chunk, pair) in mask
            .chunks(step * width)
            .zip(out.as_chunks_mut::<2>().0.iter_mut())
        {
            horizontal(chunk, width).write(pair);
        }
    }
    Some(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn includes_partial_last_band_and_preserves_first_tie() {
        let mut plane = vec![0; 19 * 3];
        for row in plane.as_chunks_mut::<19>().0.iter_mut() {
            row[0..8].fill(255);
            row[9..17].fill(1);
        }
        plane[19 + 16] = 0;
        plane[38 + 8] = 128;
        let mut out = [0; 4];
        assert_eq!(bands(19, &plane, &[0, 2], &mut out), Some(2));
        assert_eq!(out, [0, 8, 0, 17]);
        assert_eq!(bands(19, &plane, &[0, 0], &mut out), None);
        assert_eq!(bands(19, &plane, &[0, 1], &mut out), None);
    }

    #[test]
    fn byte_occupancy_agrees_for_all_values_and_unaligned_tails() {
        for x in 1..55 {
            let mut plane = vec![0; x * 13];
            for (i, v) in plane.iter_mut().enumerate() {
                *v = if i % 31 == 3 { 0 } else { (i * 221) as u8 };
            }
            for pitch in 1..=13 {
                let mut out = vec![999; 13_usize.div_ceil(pitch) * 2];
                let mut transposed = vec![0; plane.len()];
                for (i, &v) in plane.iter().enumerate() {
                    transposed[(i % x) * 13 + i / x] = v;
                }
                let mut inverted = out.clone();
                assert!(bands(x, &plane, &[0, pitch as u32], &mut out).is_some());
                assert!(bands(13, &transposed, &[1, pitch as u32], &mut inverted).is_some());
                assert_eq!(out, inverted);
            }
        }
    }
}
