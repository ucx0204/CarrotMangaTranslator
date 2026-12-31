//! Reversible byte-plane permutation for fixed-width, four-byte records.
//! Metadata and float payloads are raw bytes. No alignment or native-endian assumption.

pub fn reorder_byte_planes(input: &[u8], output: &mut [u8], inverse: bool) -> bool {
    if input.is_empty() || input.len() != output.len() || !input.len().is_multiple_of(4) {
        return false;
    }
    reorder_records(input, output, inverse);
    true
}

fn reorder_records(input: &[u8], output: &mut [u8], inverse: bool) {
    let n = input.len() / 4;
    if inverse {
        let (a, tail) = input.split_at(n);
        let (b, tail) = tail.split_at(n);
        let (c, d) = tail.split_at(n);
        for (i, pixel) in output.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            *pixel = [a[i], b[i], c[i], d[i]];
        }
    } else {
        let (a, tail) = output.split_at_mut(n);
        let (b, tail) = tail.split_at_mut(n);
        let (c, d) = tail.split_at_mut(n);
        for (i, pixel) in input.as_chunks::<4>().0.iter().enumerate() {
            a[i] = pixel[0];
            b[i] = pixel[1];
            c[i] = pixel[2];
            d[i] = pixel[3];
        }
    }
}

/// Each cache chunk is made of independent 32 KiB tiles. Validate all
/// spans before mutating the private serialization. The last one to three
/// metadata bytes are not part of a Float32 record and stay where they are.
pub fn cache_tiles(
    tile: usize,
    flags: &[u8],
    bytes: &mut [u8],
    scratch: &mut [u8],
) -> Option<usize> {
    let &[mode @ 0..=1] = flags else { return None };
    if tile != 32 * 1024 || scratch.len() < tile || bytes.len() > 2 * 1024 * 1024 || bytes.len() < 4
    {
        return None;
    }
    let records = bytes.len() & !3;
    for block in bytes[..records].chunks_mut(tile) {
        let buf = &mut scratch[..block.len()];
        reorder_records(block, buf, mode == 1);
        block.copy_from_slice(buf);
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_each_byte_position_across_odd_offsets_and_tile_edges() {
        for records in [1, 3, 255, 1024, 8191, 8192, 8193] {
            let n = records * 4;
            let raw: Vec<u8> = (0..n).map(|i| ((i * 37 + i / 11) % 251) as u8).collect();
            let mut temp = vec![211; n + 2];
            let mut result = vec![0; n];
            assert!(reorder_byte_planes(&raw, &mut temp[1..=n], false));
            for (i, &value) in raw.iter().enumerate() {
                assert_eq!(temp[1 + (i % 4) * records + i / 4], value);
            }
            assert!(reorder_byte_planes(&temp[1..=n], &mut result, true));
            assert_eq!(result, raw);
            assert_eq!((temp[0], temp[n + 1]), (211, 211));
        }
    }

    #[test]
    fn declines_partial_or_unequal_tiles_without_overwriting_output() {
        let mut out = [177; 8];
        for inverse in [false, true] {
            assert!(!reorder_byte_planes(&[], &mut out[..0], inverse));
            assert!(!reorder_byte_planes(&[1; 7], &mut out[..7], inverse));
            assert!(!reorder_byte_planes(&[1; 4], &mut out, inverse));
            assert_eq!(out, [177; 8]);
        }
    }
}
