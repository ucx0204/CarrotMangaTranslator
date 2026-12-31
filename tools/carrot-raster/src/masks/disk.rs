//! Exact disk dilation on rolling strips. The halo at each side keeps
//! adjacent strips independent. No full-image scratch or heap allocation
//! is needed even for nonbinary masks.

const LARGEST: usize = 19;

#[inline]
fn pack(pixels: &[u8; 8]) -> u64 {
    let marked = crate::components::marked_bytes(*pixels);
    // Move the eight flags to consecutive bits of the most significant
    // byte. Products of the other bit pairs land outside that byte.
    (marked >> 7).wrapping_mul(0x0102_0408_1020_4080) >> 56
}

#[inline]
fn unpack(bits: u64) -> [u8; 8] {
    // Copies nine bits apart put one flag in the high bit of each byte.
    let flags = (bits & 255).wrapping_mul(0x8040_2010_0804_0201);
    ((flags >> 7) & 0x0101_0101_0101_0101).to_be_bytes()
}

#[inline]
fn read(row: &[u8], x: usize, pad: usize) -> u64 {
    let start = x.saturating_sub(pad);
    let end = row.len().min(x + 64 - pad);
    let (groups, tail) = row[start..end].as_chunks::<8>();
    let mut bits = 0;
    for (i, group) in groups.iter().enumerate() {
        bits |= pack(group) << (8 * i);
    }
    if !tail.is_empty() {
        let mut last = [0; 8];
        last[..tail.len()].copy_from_slice(tail);
        bits |= pack(&last) << (8 * groups.len());
    }
    if x == 0 { bits << pad } else { bits }
}

fn write(row: &mut [u8], mut bits: u64) {
    let (groups, tail) = row.as_chunks_mut::<8>();
    for group in groups {
        *group = unpack(bits);
        bits >>= 8;
    }
    if !tail.is_empty() {
        tail.copy_from_slice(&unpack(bits)[..tail.len()]);
    }
}

#[inline]
fn grow(row: u64) -> u64 {
    row | (row << 1) | (row >> 1)
}

const fn profile(radius: usize) -> [usize; LARGEST + 1] {
    let mut reach = [0; LARGEST + 1];
    let mut row = 0;
    while row <= radius {
        reach[row] = (radius * radius - row * row).isqrt();
        row += 1;
    }
    reach
}

fn sweep<const R: usize>(mask: &[u8], width: usize, out: &mut [u8]) {
    let reach = const { profile(R) };
    // Multiples of four leave whole groups of eight for output.
    let pad = R.next_multiple_of(4);
    let span = 64 - 2 * pad;
    let count = 2 * R + 1;
    for x in (0..width).step_by(span) {
        let end = width.min(x + span);
        let mut source = mask.chunks_exact(width);
        let mut next = || source.next().map_or(0, |row| read(row, x, pad));
        // Mirror the short ring so a pair of rows never wraps. Missing
        // neighbours above or below the image contribute zero.
        let mut history = [0; 4 * LARGEST + 2];
        let mut first = 0;
        for i in R + 1..count {
            history[i] = next();
            history[i + count] = history[i];
        }
        for target in out.chunks_exact_mut(width) {
            history[first] = next();
            history[first + count] = history[first];
            first += 1;
            if first == count {
                first = 0;
            }
            let rows = &history[first..first + count];
            let mut disk = rows[R];
            let mut pair = |dy: usize| {
                // A row added here takes exactly floor(sqrt(R² - dy²))
                // horizontal steps before the completed word is emitted.
                for _ in reach[dy]..reach[dy - 1] {
                    disk = grow(disk);
                }
                disk |= rows[R - dy] | rows[R + dy];
            };
            // Keep both short passes small enough for constant folding.
            for dy in 1..=R / 2 {
                pair(dy);
            }
            for dy in R / 2 + 1..=R {
                pair(dy);
            }
            write(&mut target[x..end], disk >> pad);
        }
    }
}

/// Blank rows and wide solid rectangles are cheaper as a few intervals.
/// Sample an odd stride to avoid repeatedly measuring the same column.
/// This estimate only chooses between two exact implementations.
fn fragmented(mask: &[u8]) -> bool {
    let groups = mask.as_chunks::<8>().0;
    let stride = (groups.len() / 96) | 1;
    let mut transitions = 0;
    for group in groups.iter().step_by(stride) {
        if *group != [0; 8] && pack(group) != 255 {
            transitions += 1;
            if transitions >= 4 {
                return true;
            }
        }
    }
    false
}

pub(super) fn paint(mask: &[u8], width: usize, radius: usize, out: &mut [u8]) -> bool {
    if !(3..=LARGEST).contains(&radius) || width < 32 || mask.len() / width < 8 || !fragmented(mask)
    {
        return false;
    }
    dispatch(mask, width, radius, out);
    true
}

fn dispatch(mask: &[u8], width: usize, radius: usize, out: &mut [u8]) {
    // Specialize only the common lettering footprints. Larger disks
    // retain more useful pixels per sweep as horizontal intervals.
    match radius {
        3 => sweep::<3>(mask, width, out),
        4 => sweep::<4>(mask, width, out),
        5 => sweep::<5>(mask, width, out),
        6 => sweep::<6>(mask, width, out),
        7 => sweep::<7>(mask, width, out),
        8 => sweep::<8>(mask, width, out),
        9 => sweep::<9>(mask, width, out),
        10 => sweep::<10>(mask, width, out),
        11 => sweep::<11>(mask, width, out),
        12 => sweep::<12>(mask, width, out),
        13 => sweep::<13>(mask, width, out),
        14 => sweep::<14>(mask, width, out),
        15 => sweep::<15>(mask, width, out),
        16 => sweep::<16>(mask, width, out),
        17 => sweep::<17>(mask, width, out),
        18 => sweep::<18>(mask, width, out),
        19 => sweep::<19>(mask, width, out),
        _ => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::masks::paint_reach;

    #[test]
    fn sparse_or_uniform_masks_keep_the_interval_path() {
        let mut input = vec![0; 221 * 105];
        let mut out = vec![7; input.len()];
        input[39] = 255;
        assert!(!paint(&input, 221, 14, &mut out));
        input.fill(1);
        assert!(!paint(&input, 221, 14, &mut out));
        assert!(out.iter().all(|&v| v == 7));
        for v in input.iter_mut().step_by(2) {
            *v = 0;
        }
        assert!(paint(&input, 221, 14, &mut out));
        assert!(out.iter().all(|&v| v == 1));
    }

    #[test]
    fn nonzero_samples_pack_to_independent_flags() {
        for byte in 0u64..=255 {
            let expected = std::array::from_fn(|j| ((byte >> j) & 1) as u8);
            assert_eq!(unpack(byte), expected);
            assert_eq!(pack(&expected), byte);
            assert_eq!(pack(&expected.map(|v| v * 255)), byte);
            for i in 0..8 {
                let mut pixels = [0; 8];
                pixels[i] = byte as u8;
                assert_eq!(pack(&pixels), u64::from(byte > 0) << i);
            }
        }
    }

    #[test]
    fn partial_strips_and_page_edges_match_scanline_sweeps() {
        for w in [1, 4, 7, 8, 17, 31, 51, 55, 56, 57, 60, 61, 112, 113, 391] {
            for h in [1, 2, 3, 5, 9, 41] {
                for step in [1, 5, 17, 103, w * h + 1] {
                    let mut input = vec![0; w * h];
                    for i in (0..w * h).step_by(step) {
                        input[i] = (i % 255 + 1) as u8;
                    }
                    input[w * h - 1] = 255;
                    let mut expected = vec![7; input.len()];
                    let mut out = expected.clone();
                    for radius in 3..=LARGEST {
                        let reach = profile(radius);
                        paint_reach(&input, w, &reach[..=radius], &mut expected);
                        out.fill(7);
                        dispatch(&input, w, radius, &mut out);
                        assert_eq!(out, expected, "{w}x{h}, step {step}, r={radius}");
                    }
                }
            }
        }
    }
}
