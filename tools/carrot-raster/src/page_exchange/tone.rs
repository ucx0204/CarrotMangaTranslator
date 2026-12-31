//! Repair colour calibration uses only preserved surroundings. Source and
//! generated samples have the same stride and are never modified in place.
use crate::rgba::{Histogram, Image, Pixel, order_index};

const CHANNELS: usize = 3;
const BANDS: usize = 3;
const RECORD: usize = 3;
const RATE: usize = 12000;

struct Band {
    values: Histogram,
    deltas: Histogram,
    count: u32,
}
impl Band {
    fn new() -> Self {
        Self {
            values: [0; 256],
            deltas: [0; 256],
            count: 0,
        }
    }
    fn add(&mut self, original: u8, generated: u8) {
        let delta = i16::from(original) - i16::from(generated);
        if delta.unsigned_abs() > 24 {
            return;
        }
        self.values[usize::from(generated)] += 1;
        self.deltas[(24 + delta) as usize] += 1;
        self.count += 1;
    }
    fn knot(&self) -> Option<[u32; RECORD]> {
        if self.count < 24 {
            return None;
        }
        let middle = (self.count / 2) as usize;
        let value = order_index(&self.values, middle);
        if value == 0 || value == 255 {
            return None;
        }
        let delta = i16::from(order_index(&self.deltas, middle)) - 24;
        let corrected = (i16::from(value) + delta).clamp(0, 255);
        Some([u32::from(value), corrected as u32, self.count])
    }
}

fn curve(
    original: &[Pixel],
    generated: &[Pixel],
    excluded: &[u8],
    channel: usize,
    records: &mut [u32],
) -> [u8; 256] {
    let mut bands: [_; BANDS] = std::array::from_fn(|_| Band::new());
    for i in (0..excluded.len()).step_by(excluded.len().div_ceil(RATE)) {
        if excluded[i] != 0 {
            continue;
        }
        let v = generated[i][channel];
        bands[(usize::from(v) / 85).min(BANDS - 1)].add(original[i][channel], v);
    }
    let mut table = [0u8; 256];
    let mut x = 0;
    let mut y = 0.;
    let mut slots = records.as_chunks_mut::<RECORD>().0.iter_mut();
    for knot in bands.iter().filter_map(Band::knot).chain([[255, 255, 0]]) {
        let [value, corrected, samples] = knot;
        if samples != 0
            && let Some(slot) = slots.next()
        {
            slot.copy_from_slice(&knot);
        }
        let end = value as usize;
        let goal = f64::from(corrected);
        for (i, v) in table[x + 1..=end].iter_mut().enumerate() {
            // Retain the host's division before multiplication, including
            // exact half levels. Reordering the two can change rounding.
            let fraction = (i + 1) as f64 / (end - x) as f64;
            *v = (y + (goal - y) * fraction).round() as u8;
        }
        x = end;
        y = goal;
    }
    table
}

pub fn repair_tone(
    width: usize,
    original: &[u8],
    generated: &[u8],
    excluded: &[u8],
    output: &mut [u8],
    records: &mut [u32],
) -> Option<usize> {
    let image = Image::new(width, original)?;
    let n = image.pixels.len();
    if n > 4_000_000
        || generated.len() != original.len()
        || output.len() != generated.len()
        || excluded.len() != n
        || records.len() != CHANNELS * BANDS * RECORD
    {
        return None;
    }
    let pixels = generated.as_chunks::<4>().0;
    records.fill(0);
    let mut maps = [[0u8; 256]; CHANNELS];
    for (channel, slot) in records
        .as_chunks_mut::<{ BANDS * RECORD }>()
        .0
        .iter_mut()
        .enumerate()
    {
        maps[channel] = curve(image.pixels, pixels, excluded, channel, slot);
    }
    for (&[r, g, b, a], dest) in pixels.iter().zip(output.as_chunks_mut::<4>().0) {
        *dest = [
            maps[0][usize::from(r)],
            maps[1][usize::from(g)],
            maps[2][usize::from(b)],
            a,
        ];
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_knot_needs_twenty_four_preserved_samples_not_just_a_full_band() {
        let original = [85, 145, 166, 255].repeat(25);
        let generated = [80, 150, 190, 43].repeat(25);
        let mut dst = [7; 100];
        let mut records = [11; 27];
        let mut excluded = [0; 25];
        excluded[..2].fill(1);
        assert_eq!(
            repair_tone(5, &original, &generated, &excluded, &mut dst, &mut records),
            Some(1)
        );
        assert_eq!(dst.as_slice(), generated);
        assert_eq!(records, [0; 27]);
        excluded[1] = 0;
        assert_eq!(
            repair_tone(5, &original, &generated, &excluded, &mut dst, &mut records),
            Some(1)
        );
        assert_eq!(dst.as_slice(), [85, 145, 166, 43].repeat(25));
        assert_eq!(&records[..3], &[80, 85, 24]);
        assert_eq!(&records[9..12], &[150, 145, 24]);
        assert_eq!(&records[18..21], &[190, 166, 24]);
    }
}
