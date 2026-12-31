//! One-shot source prediction for callers that do not need to retain or
//! compare the sampled boundary. Intermediate indices never leave the stage.
use crate::{components::plane, dilate_disk, rgba::Image, source_paper};

/// Reuse the sample slots for the accepted BGRA colours, ordered by the
/// selection's scanlines. A stale capacity hint falls back to separate passes.
pub fn source_candidate(width: usize, src: &[u8], mask: &[u8], out: &mut [u32]) -> Option<usize> {
    if Image::new(width, src)?.pixels.len() != mask.len() || out.is_empty() {
        return None;
    }
    let mut wide = plane(mask.len())?;
    dilate_disk(mask, width, 3, &mut wide).then_some(())?;
    let mut counts = [0; 2];
    if source_paper::collect(width, src, mask, &wide, out, &mut counts)? == 0 {
        return Some(0);
    }

    // Preserve the same scanline order and stride as sampleMaskedBoundary.
    // Only the sampled positions are needed once the collar is collected.
    let collar = &out[counts[1] as usize..];
    let mut probes = [0; 320];
    let step = collar.len().div_ceil(probes.len());
    let n = collar.len().div_ceil(step);
    for (dst, &id) in probes.iter_mut().zip(collar.iter().step_by(step)) {
        *dst = id;
    }
    let count = counts[0] as usize;
    let accepted = source_paper::restore_selection(
        width,
        src,
        mask,
        &wide,
        &probes[..n],
        None,
        &mut out[..count],
    )?;
    Some(if accepted == 1 { count } else { 0 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shared_buffer_returns_colours_in_selection_order() {
        let w = 87;
        let mut src = vec![[255; 4]; w * 83];
        let mut mask = vec![0; src.len()];
        let mut expected = Vec::new();
        for y in 0..83 {
            for x in 0..w {
                let i = y * w + x;
                let color = [(x + y) as u8, (x + 2 * y) as u8, (220 - x - y) as u8, 255];
                src[i] = color;
                if (15..65).contains(&y) && (12..69).contains(&x) && (x + y) % 5 != 0 {
                    mask[i] = 128;
                    src[i][..3].fill(4);
                    expected.push(u32::from_le_bytes(color));
                }
            }
        }
        let n = expected.len();
        let src = src.as_flattened();
        let mut out = vec![0; 2 * n - 1];
        assert_eq!(source_candidate(w, src, &mask, &mut out), Some(n));
        assert_eq!(&out[..n], &expected);
        assert_eq!(source_candidate(w, src, &mask, &mut out[..n]), None);
    }

    #[test]
    fn distinguish_invalid_frames_from_measured_refusals() {
        let src = vec![255; 4 * 257 * 257];
        let mask = vec![1; src.len() / 4];
        let mut out = vec![0; mask.len()];
        assert_eq!(source_candidate(257, &src, &mask, &mut out), Some(0));
        assert_eq!(
            source_candidate(257, &src, &mask[..mask.len() - 1], &mut out),
            None
        );
        assert_eq!(source_candidate(257, &src, &mask, &mut []), None);
        assert_eq!(source_candidate(0, &src, &mask, &mut out), None);
    }
}
