//! Full-buffer and windowed change evidence share an RGB(A) sum. This
//! threshold differs from the binary page-difference mask (max channel).
use crate::pattern::Frame;
#[derive(Default)]
struct Counts {
    masked: usize,
    changed: usize,
    sum: u64,
}
impl Counts {
    fn row<const CHANNELS: usize>(&mut self, mask: &[u8], first: &[[u8; 4]], last: &[[u8; 4]]) {
        for ((&bit, a), b) in mask.iter().zip(first).zip(last) {
            if bit == 0 {
                continue;
            }
            let mut delta = 0u16;
            for c in 0..CHANNELS {
                delta += u16::from(a[c].abs_diff(b[c]));
            }
            self.masked += 1;
            self.changed += usize::from(delta >= 8);
            self.sum += u64::from(delta);
        }
    }
}

pub fn measure(
    pitch: usize,
    first: &[u8],
    last: &[u8],
    mask: &[u8],
    params: &[u32],
    out: &mut [f64],
) -> Option<usize> {
    // With a generated tile the original is strided page memory, the
    // result is contiguous. The two-word full/full layout stays unchanged.
    let (width, alpha, dst_pitch) = match *params {
        [w, alpha @ 0..=1] => (w as usize, alpha, pitch),
        [w, alpha @ 0..=1, 1] => (w as usize, alpha, w as usize),
        _ => return None,
    };
    if out.len() != 3 || mask.len() > u32::MAX as usize {
        return None;
    }
    let a = Frame::view(first, pitch, width, mask.len())?;
    let b = Frame::view(last, dst_pitch, width, mask.len())?;
    let mut counts = Counts::default();
    for ((before, after), bits) in a.lines().zip(b.lines()).zip(mask.chunks_exact(width)) {
        if alpha == 0 {
            counts.row::<3>(bits, before, after)
        } else {
            counts.row::<4>(bits, before, after)
        }
    }
    out.copy_from_slice(&[
        counts.masked as f64,
        counts.changed as f64,
        counts.sum as f64,
    ]);
    Some(1)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn page_and_tight_candidate_have_distinct_strides() {
        let mut original = [0u8; 40];
        original[12..28].fill(180);
        let mut tile = [0u8; 24];
        tile[19] = 8;
        tile[20] = 7;
        let mut out = [0.; 3];
        let mask = [1, 1, 1, 1, 1, 1];
        assert_eq!(
            measure(7, &original, &tile, &mask, &[3, 1, 1], &mut out),
            Some(1)
        );
        assert_eq!(out, [6., 1., 15.]);
        assert_eq!(
            measure(7, &original, &tile, &mask, &[3, 0, 1], &mut out),
            Some(1)
        );
        assert_eq!(out, [6., 0., 7.]);
        assert_eq!(measure(7, &original, &tile, &mask, &[3, 1], &mut out), None);
    }
    #[test]
    fn ignores_padding_and_counts_eight_inclusively() {
        let mut out = [0.; 3];
        let first = [0; 20];
        let mut last = first;
        last[0..4].copy_from_slice(&[3, 3, 1, 1]);
        last[4..8].fill(100);
        last[8..16].fill(200);
        last[16..20].copy_from_slice(&[3, 2, 3, 0]);
        for alpha in [0, 1] {
            assert_eq!(
                measure(3, &first, &last, &[1, 0, 0, 255], &[2, alpha], &mut out),
                Some(1)
            );
            assert_eq!(out, [2., 1. + f64::from(alpha), 15. + f64::from(alpha)]);
        }
    }
}
