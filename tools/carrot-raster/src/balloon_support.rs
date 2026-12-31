//! Prove that independently detected text in a shared balloon is surrounded
//! by the same paper, without borrowing an adjacent block's strokes.
use crate::{
    components::{Neighbors, plane, scan},
    dilate_disk,
    flow::Size,
    masks::distances,
    stroke::{frames, ink_pixels, threshold},
    windows::Rect,
};

fn active_mask(frame: Rect, boxes: &[u32]) -> Option<Vec<u8>> {
    if boxes.is_empty() || !boxes.len().is_multiple_of(4) || boxes.len() > 128 {
        return None;
    }
    let mut mask = plane(frame.pixels()?)?;
    for words in boxes.as_chunks::<4>().0 {
        let Some(area) = frame.intersection(Rect::read(words)?) else {
            continue;
        };
        for y in area.rows() {
            mask[frame.row(y, area)].fill(1);
        }
    }
    Some(mask)
}

fn support(
    size: Size,
    tone: &[u8],
    active: &[u8],
    detected: &[u8],
    out: &mut [u8],
) -> Option<bool> {
    let mut dark = threshold(tone, 211)?;
    let reach = distances(detected, size.w)?;
    let mut ink = plane(size.len())?;
    let mut count = 0;
    let mut rejected = false;
    let scan_result = scan(&mut dark, size.w, Neighbors::Eight, 1, |p, runs| {
        if !p.interior(size.w, size.h) || !ink_pixels(runs).any(|i| active[i] != 0) {
            return Some(());
        }
        let mut closest = f32::INFINITY;
        for i in ink_pixels(runs) {
            if active[i] == 0 || reach[i] > 10. {
                rejected = true;
                return None;
            }
            closest = closest.min(reach[i]);
            ink[i] = 1;
        }
        if p.width().max(p.height()) > 48 || closest > if p.area < 32 { 5. } else { 2.5 } {
            rejected = true;
            return None;
        }
        count += usize::from(p.area >= 12);
        Some(())
    });
    // A failed allocation is recoverable by the host. An unsupported glyph
    // is a negative decision and must not be re-tested against weaker rules.
    if rejected {
        return Some(false);
    }
    scan_result?;
    if count < 8 {
        return Some(false);
    }
    dilate_disk(&ink, size.w, 5, out).then_some(true)
}

pub fn joint(
    width: usize,
    tone: &[u8],
    detected: &[u8],
    plan: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let size = Size::from_plane(tone.len(), width)?;
    let (frame, joint) = frames(width, tone.len(), plan.get(..8)?)?;
    if out.len() != tone.len() || detected.len() != tone.len() {
        return None;
    }
    let active = active_mask(frame, &plan[8..])?;
    if !support(size, tone, &active, detected, out)? {
        return Some(0);
    }
    let (mut bank, mut white) = (0usize, 0usize);
    for i in 0..tone.len() {
        if active[i] != 0 && out[i] == 0 {
            bank += 1;
            white += usize::from(tone[i] >= 246);
        }
    }
    Some(usize::from(
        bank as f64 >= 0.32 * joint.w as f64 * joint.h as f64
            && white as f64 >= 0.965 * bank as f64,
    ))
}

pub fn tips(
    width: usize,
    tone: &[u8],
    selected: &[u8],
    plan: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let size = Size::from_plane(tone.len(), width)?;
    let (frame, peer) = frames(width, tone.len(), plan)?;
    if out.len() != tone.len() || selected.len() != tone.len() {
        return None;
    }
    let mut dark = threshold(tone, 180)?;
    out.fill(0);
    scan(&mut dark, width, Neighbors::Eight, 12, |p, runs| {
        if !p.interior(width, size.h) || p.width().max(p.height()) > 55 {
            return Some(());
        }
        let (mut owned, mut overlap) = (0usize, 0usize);
        for i in ink_pixels(runs) {
            owned += usize::from(selected[i] != 0);
            overlap += usize::from(peer.contains(frame.x + i % width, frame.y + i / width, 0));
        }
        if overlap != 0
            && overlap as f64 <= 0.12 * p.area as f64
            && owned as f64 >= 0.88 * p.area as f64
        {
            for run in runs {
                out[run.range()].fill(1);
            }
        }
        Some(())
    })?;
    Some(1)
}
