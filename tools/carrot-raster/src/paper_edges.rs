//! Decisions made after mask selection. No page writes occur until the
//! original stock and every changed pixel have been checked.
use crate::{
    Rect,
    dialogue::{packed::PackedRows, paper_color},
    white_paper::visit_fringe,
};

pub mod drawing;

/// A nonzero source stroke may never leave the approved selection.
/// Both masks may contain values other than one.
pub fn covered_ink(width: usize, ink: &[u8], approved: &[u8]) -> Option<usize> {
    if width == 0
        || ink.is_empty()
        || !ink.len().is_multiple_of(width)
        || approved.len() != ink.len()
    {
        return None;
    }
    let mut lost = false;
    for (&source, &keep) in ink.iter().zip(approved) {
        lost |= (source != 0) & (keep == 0);
    }
    Some(usize::from(!lost))
}

/// The first 14 words are the ABI 12 fringe layout. Remaining rectangles
/// are other readings in page coordinates and exclude individual writes.
pub fn white_edges(
    width: usize,
    original: &[u8],
    change: (&[u8], &[u8]),
    masks: (&[u8], &[u8]),
    plan: &[u32],
    result: &mut [u8],
) -> Option<usize> {
    const MIN: u32 = 18;
    let (layout, rest) = plan.split_at_checked(14)?;
    let word = Rect::read(layout)?;
    let (peers, extra) = rest.as_chunks::<4>();
    if !extra.is_empty() || peers.len() > 1024 {
        return None;
    }
    // Allocate only after the first real candidate. One bit per pixel
    // replaces the page-index array previously reserved for every word.
    let mut pending = None;
    let count = visit_fringe::<MIN>(
        width,
        (original, result),
        change,
        masks,
        layout,
        |_, x, y| {
            pending
                .get_or_insert_with(|| PackedRows::<0>::new(word.w, word.h))
                .mark(y - word.y, x - word.x, 1, |_, _| {});
        },
    )?;
    if count < MIN as usize || paper_color(original, width, word, 8) != Some([255; 3]) {
        return Some(0);
    }
    let height = result.len() / 4 / width;
    let peers = peers
        .iter()
        .map(|r| {
            let rect = Rect::read(r)?;
            rect.inside(width, height).then_some(rect)
        })
        .collect::<Option<Vec<_>>>()?;
    let selected = pending?;
    let pixels = result.as_chunks_mut::<4>().0;
    selected.visit(
        word,
        |y, col| selected.line(y)[col],
        |x, y| {
            if !peers.iter().any(|r| r.contains(x, y, 0)) {
                pixels[y * width + x] = [255; 4];
            }
        },
    );
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coverage_checks_every_lane_even_nonbinary_bits_at_the_tail() {
        let mut ink = [0u8; 171];
        let mut keep = [0u8; 171];
        for i in 0..ink.len() {
            ink[i] = (i + 1) as u8;
            assert_eq!(covered_ink(19, &ink, &keep), Some(0));
            keep[i] = 255;
            assert_eq!(covered_ink(19, &ink, &keep), Some(1));
        }
        assert_eq!(covered_ink(19, &ink, &keep[..170]), None);
        assert_eq!(covered_ink(20, &ink, &keep), None);
    }
}
