//! Lossless cache of one detector grid. A logit is its original 32 bits,
//! including signed zero and NaN payloads. Subtract the word one row up,
//! modulo 2^32, and zigzag the signed difference. Adjacent rows usually
//! share sign and exponent, so most groups need 16 to 24 bits per word.
//!
//! Store the first row plus the short remainder literally, followed by
//! one width byte per group and the concatenated group bodies. No heap
//! workspace or persistent state is shared between calls.
const GROUP: usize = 16;

fn shape(width: usize, len: usize) -> Option<(usize, usize)> {
    if width < GROUP || !len.is_multiple_of(width) || len / width < 2 {
        return None;
    }
    let groups = (len - width) / GROUP;
    Some((len - groups * GROUP, groups))
}

#[inline]
fn differences(row: &[u32; GROUP], above: &[u32; GROUP]) -> ([u32; GROUP], u8) {
    let mut used = 0;
    let words = std::array::from_fn(|i| {
        let delta = row[i].wrapping_sub(above[i]);
        let word = (delta << 1) ^ ((delta as i32 >> 31) as u32);
        used |= word;
        word
    });
    let bits = match 32 - used.leading_zeros() {
        0 => 0,
        1..=16 => 16,
        17..=18 => 18,
        19..=20 => 20,
        21..=22 => 22,
        23..=24 => 24,
        _ => 32,
    };
    (words, bits)
}

fn pairs(
    width: usize,
    input: &[u32],
    first: usize,
) -> impl Iterator<Item = (&[u32; GROUP], &[u32; GROUP])> {
    input[first..]
        .as_chunks::<GROUP>()
        .0
        .iter()
        .zip(input[first - width..].as_chunks::<GROUP>().0)
}

/// Size the destination up front to avoid another full raw cache buffer
/// and a final copy of each packed page into its LRU allocation.
pub fn encoded_bytes(width: usize, input: &[u32]) -> Option<usize> {
    let (first, groups) = shape(width, input.len())?;
    let mut bytes = first * 4 + groups;
    for (row, above) in pairs(width, input, first) {
        bytes += usize::from(differences(row, above).1) * 2;
    }
    Some(bytes)
}

fn literals(src: &[u32], dest: &mut [u8]) {
    for (v, bytes) in src.iter().zip(dest.as_chunks_mut::<4>().0) {
        *bytes = v.to_le_bytes();
    }
}

fn restore(src: &[u8], dest: &mut [u32]) {
    for (bytes, v) in src.as_chunks::<4>().0.iter().zip(dest) {
        *v = u32::from_le_bytes(*bytes);
    }
}

// Each nonliteral group keeps 16 low bits per word, then the remaining
// HIGH bits packed in four parallel lanes. Each lane holds four samples
// and therefore takes HIGH/2 bytes. Complete groups need no padding.
#[inline(always)]
fn pack<const HIGH: usize>(words: &[u32; GROUP], dest: &mut [u8]) -> Option<()> {
    let (low, rest) = dest.split_first_chunk_mut::<32>()?;
    let mut lanes = [0u32; 4];
    let pairs = low.as_chunks_mut::<2>().0;
    for i in 0..GROUP {
        pairs[i] = (words[i] as u16).to_le_bytes();
        if HIGH != 0 {
            lanes[i % 4] |= (words[i] >> 16) << (HIGH * (i / 4));
        }
    }
    for (j, chunk) in rest.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        *chunk = lanes.map(|v| (v >> (j * 8)) as u8);
    }
    Some(())
}

pub fn encode(width: usize, input: &[u32], dest: &mut [u8]) -> Option<usize> {
    let (first, groups) = shape(width, input.len())?;
    let (prefix, rest) = dest.split_at_mut_checked(first * 4)?;
    literals(&input[..first], prefix);
    let (tags, mut out) = rest.split_at_mut_checked(groups)?;
    for ((row, above), tag) in pairs(width, input, first).zip(tags) {
        let (words, bits) = differences(row, above);
        *tag = bits;
        let (block, next) = out.split_at_mut_checked(usize::from(bits) * 2)?;
        match bits {
            0 => (),
            16 => pack::<0>(&words, block)?,
            18 => pack::<2>(&words, block)?,
            20 => pack::<4>(&words, block)?,
            22 => pack::<6>(&words, block)?,
            24 => pack::<8>(&words, block)?,
            _ => literals(row, block),
        }
        out = next;
    }
    out.is_empty().then_some(dest.len())
}

#[inline(always)]
fn unpack<const HIGH: usize>(
    src: &[u8],
    above: &[u32; GROUP],
    row: &mut [u32; GROUP],
) -> Option<()> {
    let (low, rest) = src.split_first_chunk::<32>()?;
    let mut lanes = [0u32; 4];
    for (j, chunk) in rest.as_chunks::<4>().0.iter().enumerate() {
        for i in 0..4 {
            lanes[i] |= u32::from(chunk[i]) << (j * 8);
        }
    }
    let pairs = low.as_chunks::<2>().0;
    for i in 0..GROUP {
        let upper = (lanes[i % 4] >> (HIGH * (i / 4))) & ((1 << HIGH) - 1);
        let word = u32::from(u16::from_le_bytes(pairs[i])) | (upper << 16);
        let delta = (word >> 1) ^ 0u32.wrapping_sub(word & 1);
        row[i] = above[i].wrapping_add(delta);
    }
    Some(())
}

pub fn decode(width: usize, input: &[u8], dest: &mut [u32]) -> Option<usize> {
    let (first, groups) = shape(width, dest.len())?;
    let (prefix, rest) = input.split_at_checked(first * 4)?;
    restore(prefix, &mut dest[..first]);
    let (tags, mut data) = rest.split_at_checked(groups)?;
    let mut offset = first;
    for &bits in tags {
        let (block, next) = data.split_at_checked(usize::from(bits) * 2)?;
        // A group can straddle a row boundary. Width >= GROUP guarantees
        // all predictor words were already decoded and are disjoint.
        let (before, after) = dest.split_at_mut(offset);
        let above = before[offset - width..].first_chunk::<GROUP>()?;
        let row = after.first_chunk_mut::<GROUP>()?;
        match bits {
            0 => *row = *above,
            16 => unpack::<0>(block, above, row)?,
            18 => unpack::<2>(block, above, row)?,
            20 => unpack::<4>(block, above, row)?,
            22 => unpack::<6>(block, above, row)?,
            24 => unpack::<8>(block, above, row)?,
            32 => restore(block, row),
            _ => return None,
        }
        offset += GROUP;
        data = next;
    }
    data.is_empty().then_some(offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(width: usize, values: &[u32]) -> Vec<u8> {
        let n = encoded_bytes(width, values).unwrap();
        let mut packed = vec![0x5a; n + 2];
        assert_eq!(encode(width, values, &mut packed[1..=n]), Some(n));
        assert_eq!((packed[0], packed[n + 1]), (0x5a, 0x5a));
        let mut dst = vec![0x1234; values.len()];
        assert_eq!(decode(width, &packed[1..=n], &mut dst), Some(values.len()));
        assert_eq!(dst, values);
        packed[1..=n].to_vec()
    }

    #[test]
    fn selects_every_width_and_keeps_wrapping_and_signed_differences() {
        let mut src = vec![0u32; GROUP];
        for step in [0, 1, 1 << 15, 1 << 17, 1 << 19, 1 << 21, 1 << 23] {
            for i in 0..GROUP {
                let prev = src[src.len() - GROUP];
                src.push(if i % 2 == 0 {
                    prev.wrapping_add(step)
                } else {
                    prev.wrapping_sub(step)
                });
            }
        }
        let bytes = round_trip(GROUP, &src);
        assert_eq!(&bytes[64..71], &[0, 16, 18, 20, 22, 24, 32]);
    }

    #[test]
    fn preserves_special_bits_across_row_and_group_boundaries() {
        for w in [16, 17, 29, 31, 32, 127, 338, 479, 480] {
            for h in [2, 3, 16, 23, 64] {
                let mut data = vec![0u32; w * h];
                data[..6].copy_from_slice(&[
                    0,
                    0x8000_0000,
                    0x7fc0_1234,
                    0xff80_0000,
                    0x7f80_0000,
                    1,
                ]);
                let mut state = 5u32;
                for i in w..data.len() {
                    state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    let step = state >> ((i / 31) % 25);
                    data[i] = data[i - w].wrapping_add(step);
                }
                round_trip(w, &data);
            }
        }
    }

    #[test]
    fn rejects_invalid_shapes_partial_groups_unknown_codes_and_trailing_bytes() {
        let data: Vec<_> = (0..16 * 3).collect();
        let mut bytes = round_trip(16, &data);
        let mut dst = vec![0; data.len()];
        for w in [0, 1, 15, 23, 48, usize::MAX] {
            assert_eq!(encoded_bytes(w, &data), None);
            assert_eq!(encode(w, &data, &mut bytes), None);
            assert_eq!(decode(w, &bytes, &mut dst), None);
        }
        for end in 0..bytes.len() {
            assert_eq!(decode(16, &bytes[..end], &mut dst), None);
            assert_eq!(encode(16, &data, &mut vec![0; end]), None);
        }
        bytes.push(0);
        assert_eq!(decode(16, &bytes, &mut dst), None);
        assert_eq!(encode(16, &data, &mut bytes), None);
        bytes.pop();
        bytes[64] = 15;
        assert_eq!(decode(16, &bytes, &mut dst), None);
    }
}
