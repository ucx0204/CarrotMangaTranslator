//! Printed character observations for completing clipped dialogue. Extract
//! connected ink and ownership together, before allocating any glyph crops.
use crate::{
    components::{Component, Neighbors, Records, Run, plane, scan},
    dilate_disk,
    pattern::{rounded_luma, rows},
};

fn dark_ink(page: &[u8], pitch: usize, width: usize, mask: &mut [u8]) {
    for (src, dst) in page.chunks(pitch).zip(mask.chunks_exact_mut(width)) {
        let (pixels, _) = src[..width * 4].as_chunks::<4>();
        for (p, value) in pixels.iter().zip(dst) {
            *value = u8::from(p[3] == 255 && rounded_luma(p) < 172);
        }
    }
}

fn printable(c: Component, width: usize, height: usize) -> bool {
    let w = c.width();
    let h = c.height();
    c.interior(width, height)
        && w.min(h) >= 7
        && w.max(h) <= 65
        // The portable filter multiplies by the width first. Do not round
        // the density cutoffs, even on components exactly at ten percent.
        && (c.area as f64) >= 0.1 * w as f64 * h as f64
        && (c.area as f64) <= 0.72 * w as f64 * h as f64
}

fn overlap(runs: &[Run], mask: &[u8]) -> u32 {
    runs.iter()
        .map(|run| {
            mask[run.range()]
                .iter()
                .map(|&v| u32::from(v != 0))
                .sum::<u32>()
        })
        .sum()
}

fn expanded(selection: &[u8], width: usize, radius: usize) -> Option<Vec<u8>> {
    let mut dest = plane(selection.len())?;
    dilate_disk(selection, width, radius, &mut dest).then_some(dest)
}

/// A page view starts at the first selected pixel and ends at the last.
/// Selection bytes are tightly packed. Records carry two extra fields,
/// direct support and support within the three-pixel antialias shoulder.
/// A search for page references uses no extra margin. A search for partial
/// characters also checks the halo around detector ink.
pub fn printed_glyphs(
    page: &[u8],
    stride: usize,
    width: usize,
    selection: &[u8],
    margin: usize,
    output: &mut [u32],
) -> Option<usize> {
    let (height, pitch) = rows(page, stride, width, selection.len())?;
    if selection.len() > 1_300_000 || margin > 64 {
        return None;
    }
    let mut ink = plane(selection.len())?;
    dark_ink(page, pitch, width, &mut ink);
    let mut shoulder = None;
    let mut halo = None;
    let mut records = Records::new(output);
    scan(&mut ink, width, Neighbors::Eight, 45, |c, runs| {
        if !printable(c, width, height) {
            return Some(());
        }
        let direct = overlap(runs, selection);
        // No halo is needed for a page reference, or when enough pixels
        // already touch the exact instance. Delay each dilation until used.
        if direct < 2 {
            if margin == 0 {
                return Some(());
            }
            if halo.is_none() {
                halo = Some(expanded(selection, width, margin)?);
            }
            if overlap(runs, halo.as_deref()?) < 2 {
                return Some(());
            }
        }
        let near = if direct as usize == c.area {
            direct
        } else {
            if shoulder.is_none() {
                shoulder = Some(expanded(selection, width, 3)?);
            }
            overlap(runs, shoulder.as_deref()?)
        };
        records.push(c, runs, &[direct, near])
    })?;
    Some(records.used)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strided_page_includes_only_opaque_selected_print() {
        let width = 42;
        let height = 16;
        let stride = 51;
        let mut src = vec![255; 4 * ((height - 1) * stride + width)];
        let mut selection = vec![0; width * height];
        for (x, tone, alpha) in [(2, 171, 255), (15, 172, 255), (28, 15, 254)] {
            for j in 0..10 {
                for i in 0..10 {
                    if i >= 2 && j >= 2 && i < 8 && j < 8 {
                        continue;
                    }
                    let k = 4 * ((3 + j) * stride + x + i);
                    src[k..k + 4].copy_from_slice(&[tone, tone, tone, alpha]);
                    selection[(3 + j) * width + x + i] = 9;
                }
            }
        }
        let mut words = [0; 128];
        let len = printed_glyphs(&src, stride, width, &selection, 0, &mut words).unwrap();
        assert_eq!(len, 40);
        assert_eq!(&words[..8], &[2, 3, 10, 10, 64, 16, 64, 64]);
        selection.fill(0);
        selection[7 * width + 14] = 255;
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 0, &mut words),
            Some(0)
        );
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 6, &mut words),
            Some(len)
        );
        assert_eq!(&words[6..8], &[0, 1]);
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 6, &mut words[..len - 1]),
            None
        );
        assert_eq!(
            printed_glyphs(&src[1..], stride, width, &selection, 0, &mut words),
            None
        );
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 65, &mut words),
            None
        );
    }

    #[test]
    fn rejects_edge_clipped_tiny_and_solid_fragments() {
        let c = Component {
            left: 1,
            top: 1,
            right: 11,
            bottom: 11,
            area: 60,
        };
        assert!(printable(c, 12, 12));
        assert!(!printable(c, 11, 12));
        assert!(!printable(Component { left: 0, ..c }, 12, 12));
        assert!(!printable(Component { area: 73, ..c }, 12, 12));
        assert!(!printable(Component { area: 9, ..c }, 12, 12));
        assert!(!printable(Component { right: 7, ..c }, 12, 12));
    }
}
