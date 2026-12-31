//! Identify connected strokes that actually disappeared in the erased
//! reference. Preserve closed counters even when a background line crossed
//! the source lettering.
use crate::{
    letter_grid::interiors,
    rgba::{Image, Pair, Pixel, gray_block},
    stroke::enclosed,
};

/// Lightly tinted stock often differs by just a few levels. Compare R
/// and B against G in separate 16-bit lanes. Both biased differences
/// have bit 8 set exactly when the channel is within 20 of G, so the
/// two absolute differences cannot add up to more than 40.
pub(crate) fn near_gray(block: &[Pixel]) -> bool {
    if gray_block(block) {
        return true;
    }
    const BIT: u32 = 0x0100_0100;
    const BIAS: u32 = BIT + 20 * 0x0001_0001;
    let both = block.iter().fold(BIT, |valid, p| {
        let word = u32::from_le_bytes(*p);
        let rb = word & 0x00ff_00ff;
        let gg = ((word >> 8) & 255) * 0x0001_0001;
        valid & (rb + BIAS - gg) & (gg + BIAS - rb)
    });
    both == BIT
}

/// Preserve the exact partial mask on a colour veto. On neutral scans
/// the classification loop can run independently of the chroma check.
pub(crate) fn neutral_prefix(image: Image<'_>) -> usize {
    let mut valid = 0;
    for block in image.pixels.chunks(1024) {
        if !near_gray(block)
            && let Some(offset) = block.iter().position(|p| Pair::chroma(p) > 40)
        {
            return valid + offset;
        }
        valid += block.len();
    }
    valid
}

pub fn evidence(
    w: usize,
    src: &[u8],
    clean: &[u8],
    mask: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    if mask.len() != pair.art.pixels.len() || stats.len() != 3 {
        return None;
    }
    let valid = neutral_prefix(pair.art);
    let (mut ink, mut changed, mut reverse) = (0, 0, 0);
    for ((p, q), pixel) in pair.art.pixels[..valid]
        .iter()
        .zip(pair.paper)
        .zip(mask.iter_mut())
    {
        let v = p[1];
        *pixel = u8::from(v < 122) * 255;
        ink += u32::from(v < 122);
        changed += u32::from((v < 75) & (q[1].saturating_sub(v) > 50));
        reverse += u32::from((v > 193) & (v.saturating_sub(q[1]) > 50));
    }
    if valid != mask.len() {
        return Some(0);
    }
    stats.copy_from_slice(&[ink, changed, reverse]);
    Some(1)
}

pub fn select(
    w: usize,
    src: &[u8],
    clean: &[u8],
    mask: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    if mask.len() != pair.art.pixels.len() || stats.len() != 2 {
        return None;
    }
    let mut pending: Vec<_> = mask.iter().map(|&b| u8::from(b >= 128)).collect();
    let (selected, totals) = selected_strokes(&pair, &mut pending)?;
    mask.copy_from_slice(&selected);
    stats.copy_from_slice(&totals);
    Some(1)
}

/// Consume a private binary mask. Whole-pen estimates can supply their
/// thresholded mask directly instead of allocating an additional copy.
pub(crate) fn selected_strokes(pair: &Pair<'_>, pending: &mut [u8]) -> Option<(Vec<u8>, [u32; 2])> {
    let min = 16.max((pending.len() as f64 * 0.0006).ceil() as usize);
    let (mut covered, mut votes) = (0, 0);
    let mut selected = vec![0; pending.len()];
    interiors(pending, pair.art.width, min, |part, runs| {
        let mut removed = 0;
        for run in runs {
            let src = &pair.art.pixels[run.range()];
            let clean = &pair.paper[run.range()];
            removed += src
                .iter()
                .zip(clean)
                .filter(|(p, q)| q[1].saturating_sub(p[1]) > 42)
                .count();
        }
        if (removed as f64) < part.area as f64 * 0.31 {
            return;
        }
        covered += part.area;
        votes += removed;
        for run in runs {
            selected[run.range()].fill(255);
        }
    })?;
    Some((selected, [covered as u32, votes as u32]))
}

pub fn preserve(w: usize, src: &[u8], mask: &[u8], result: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if mask.len() != image.pixels.len() || result.len() != src.len() {
        return None;
    }
    let filled = enclosed(mask, w)?;
    for ((dest, pixel), on) in result
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(image.pixels)
        .zip(filled)
    {
        *dest = if on != 0 { *pixel } else { [255; 4] };
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tinted_paper_cannot_hide_a_colour_veto() {
        for g in 0..=255u8 {
            for c in 0..=255u8 {
                let close = c.abs_diff(g) <= 20;
                for p in [[c, g, g, 0], [g, g, c, 255], [c, g, c, g]] {
                    assert_eq!(near_gray(&[[2, 2, 2, 255], p, [250, 249, 248, 0]]), close);
                }
            }
        }
    }

    #[test]
    fn colour_veto_keeps_the_partial_mask_and_tally_untouched_after_the_first_tint() {
        let mut art = vec![[14, 14, 14, 255]; 3 * 1024];
        let mut mask = vec![61; art.len()];
        let mut stats = [15, 20, 25];
        for i in [0, 1, 1023, 1024, 1025, 3071] {
            mask.fill(61);
            art[i] = [44, 14, 25, 0];
            assert_eq!(
                evidence(
                    128,
                    art.as_flattened(),
                    art.as_flattened(),
                    &mut mask,
                    &mut stats
                ),
                Some(0)
            );
            assert!(mask[..i].iter().all(|&v| v == 255));
            assert!(mask[i..].iter().all(|&v| v == 61));
            assert_eq!(stats, [15, 20, 25]);
            // Exactly forty levels of chroma remains admissible.
            art[i] = [44, 14, 24, 0];
        }
        assert_eq!(
            evidence(
                128,
                art.as_flattened(),
                art.as_flattened(),
                &mut mask,
                &mut stats
            ),
            Some(1)
        );
        assert_eq!(stats, [3072, 0, 0]);
    }
}
