//! Group a page of already measured detector masks. The retained data is
//! bit-packed and independent of the model's large Float32 logit planes.
//! No detector or mask pointer survives either synchronous stage.
mod dialogue;
mod effects;
mod page;
mod rectify;
mod tails;

use dialogue::dialogue;
use effects::effects;
use page::{Kind, Page, proposals};
use rectify::{Region, rectify};

fn publish(region: &Region<'_>, out: &mut [f64], cursor: &mut usize) -> Option<()> {
    let end = *cursor + 6 + region.members.len();
    let row = out.get_mut(*cursor..end)?;
    row[..4].copy_from_slice(&region.bounds.0);
    row[4] = region.confidence;
    row[5] = region.members.len() as f64;
    for (id, member) in row[6..].iter_mut().zip(&region.members) {
        *id = member.id as f64;
    }
    *cursor = end;
    Some(())
}

/// The host supplies detector metadata in input order and the policy for
/// the current geometry version. Emit only diagnostics and reading boxes
/// with their original detector slots. Ordering and rounding stay in JS.
pub fn reading_regions(
    width: usize,
    packed: &[u8],
    rows: &[f64],
    plan: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let page = Page::read(width, plan)?;
    let items = proposals(page, packed, rows)?;
    let mut text = Vec::new();
    let mut bubbles = Vec::new();
    let mut panels = Vec::new();
    let mut sounds = Vec::new();
    for item in items {
        if item.kind == Kind::Sound || item.drawing {
            sounds.push(item);
        }
        match item.kind {
            Kind::Text if !item.drawing => text.push(item),
            Kind::Bubble => bubbles.push(item),
            Kind::Panel => panels.push(item),
            _ => {}
        }
    }
    let mut dialogue = dialogue(page, &text, &bubbles, &panels)?;
    let (mut effects, rejected) = effects(page, sounds, &dialogue.text, &panels);
    let a = rectify(page, &mut dialogue.regions, true)?;
    let b = rectify(page, &mut effects, false)?;
    let header = [
        dialogue.regions.len() as f64,
        effects.len() as f64,
        a.merges as f64,
        a.cuts as f64,
        a.skips as f64,
        dialogue.rejected as f64,
        b.merges as f64,
        b.cuts as f64,
        rejected as f64,
    ];
    out.get_mut(..header.len())?.copy_from_slice(&header);
    let mut cursor = header.len();
    for region in dialogue.regions.iter().chain(&effects) {
        publish(region, out, &mut cursor)?;
    }
    Some(cursor)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROW: [f64; 17] = [
        0., 1., 0.9, 0., 0., 8., 1., 9., 2., 1., 1., 8., 1., 9., 2., 8., 1.,
    ];
    const MASK: [u8; 6] = [0, 0, 0, 1, 0, 0];

    fn plan() -> [f64; 45] {
        let mut p = [1.; 45];
        p[0..3].copy_from_slice(&[3., 9., 3.]);
        p
    }

    #[test]
    fn preserves_partial_bytes_and_rejects_incomplete_frames() {
        let mut out = [0.; 16];
        let p = plan();
        assert_eq!(reading_regions(9, &MASK, &ROW, &p, &mut out), Some(16));
        assert_eq!(&out[..2], &[0., 1.]);
        assert_eq!(&out[9..], &[5., 0., 9., 3., 0.9, 1., 0.]);
        for word in 0..p.len() {
            assert_eq!(reading_regions(9, &MASK, &ROW, &p[..word], &mut out), None);
        }
        for word in 1..ROW.len() {
            assert_eq!(reading_regions(9, &MASK, &ROW[..word], &p, &mut out), None);
        }
        for word in 0..out.len() {
            assert_eq!(reading_regions(9, &MASK, &ROW, &p, &mut out[..word]), None);
        }
        assert_eq!(reading_regions(9, &MASK[..5], &ROW, &p, &mut out), None);
        assert_eq!(reading_regions(usize::MAX, &MASK, &ROW, &p, &mut out), None);
    }

    #[test]
    fn rejects_invalid_indices_coordinates_counts_and_moments() {
        let mut out = [0.; 16];
        for (i, v) in [
            (0, 1.),
            (0, 0.5),
            (1, 99.),
            (2, f64::NAN),
            (3, -1.),
            (4, 3.),
            (9, 0.),
            (9, 2.),
            (10, 5.),
            (11, -1.),
            (12, 1.5),
            (13, 10.),
            (14, 4.),
            (15, 9.),
            (16, -1.),
        ] {
            let mut row = ROW;
            row[i] = v;
            assert_eq!(reading_regions(9, &MASK, &row, &plan(), &mut out), None);
        }
        let rows = [ROW, ROW].concat();
        let packed = [MASK, MASK].concat();
        assert_eq!(reading_regions(9, &packed, &rows, &plan(), &mut out), None);
    }
}
