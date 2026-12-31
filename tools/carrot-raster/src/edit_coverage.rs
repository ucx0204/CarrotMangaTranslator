//! Ownership tests shared by the local edit engines. A comparison here is
//! byte-exact, including alpha. The persisted difference-mask tolerance is
//! deliberately not used for these in-progress composition decisions.
use crate::rgba::Pixel;

pub(crate) fn checked_pixels(width: usize, bytes: &[u8], count: usize) -> Option<&[Pixel]> {
    if width == 0
        || count == 0
        || !count.is_multiple_of(width)
        || count.checked_mul(4)? != bytes.len()
    {
        return None;
    }
    Some(bytes.as_chunks::<4>().0)
}

/// Add every change to the running ink mask. Values already set by earlier
/// stages include antialiased edges and must not be normalized.
pub fn record(width: usize, before: &[u8], after: &[u8], mask: &mut [u8]) -> Option<usize> {
    let a = checked_pixels(width, before, mask.len())?;
    let b = checked_pixels(width, after, mask.len())?;
    let (aa, at) = a.as_chunks::<16>();
    let (bb, bt) = b.as_chunks::<16>();
    let (oo, tail) = mask.as_chunks_mut::<16>();
    for ((x, y), dst) in aa.iter().zip(bb).zip(oo) {
        if x == y {
            continue;
        }
        for i in 0..16 {
            if dst[i] == 0 {
                dst[i] = u8::from(x[i] != y[i]);
            }
        }
    }
    for ((x, y), v) in at.iter().zip(bt).zip(tail) {
        if *v == 0 && x != y {
            *v = 1;
        }
    }
    Some(1)
}

/// A verification view sees the original pixels outside the writable
/// part of this crop. The wider model output remains available for context.
pub fn protect(width: usize, before: &[u8], owner: &[u8], candidate: &mut [u8]) -> Option<usize> {
    let src = checked_pixels(width, before, owner.len())?;
    if candidate.len() != before.len() {
        return None;
    }
    let dst = candidate.as_chunks_mut::<4>().0;
    for ((a, b), &keep) in src.iter().zip(dst).zip(owner) {
        if keep == 0 {
            *b = *a;
        }
    }
    Some(1)
}

pub fn restrict(width: usize, condition: &[u8], allowed: &[u8], owner: &mut [u8]) -> Option<usize> {
    if width == 0
        || owner.is_empty()
        || !owner.len().is_multiple_of(width)
        || condition.len() != owner.len()
        || allowed.len() != owner.len()
    {
        return None;
    }
    let mut wider = false;
    for ((&ink, &permission), v) in condition.iter().zip(allowed).zip(owner) {
        if permission == 0 {
            *v = 0;
        }
        wider |= ink == 0 && *v != 0;
    }
    Some(usize::from(wider))
}

pub fn outside(width: usize, condition: &[u8], owner: &[u8]) -> Option<usize> {
    if width == 0
        || owner.is_empty()
        || !owner.len().is_multiple_of(width)
        || condition.len() != owner.len()
    {
        return None;
    }
    Some(usize::from(
        owner
            .iter()
            .zip(condition)
            .any(|(&v, &ink)| v != 0 && ink == 0),
    ))
}

pub fn unchanged(
    width: usize,
    before: &[u8],
    after: &[u8],
    stencil: &[u8],
    strokes: &[u8],
    active: &mut [u8],
) -> Option<usize> {
    let src = checked_pixels(width, before, stencil.len())?;
    let dst = checked_pixels(width, after, stencil.len())?;
    if strokes.len() != stencil.len() || active.len() != stencil.len() {
        return None;
    }
    let (mut exposed, mut owned) = (0usize, 0usize);
    for (i, (&v, out)) in stencil.iter().zip(active).enumerate() {
        *out = v;
        if v != 0 {
            owned += 1;
            if strokes[i] == 0 && src[i] == dst[i] {
                *out = 0;
                exposed += 1;
            }
        }
    }
    Some(usize::from(
        exposed >= 24 && (exposed as f64) >= 0.1 * owned as f64,
    ))
}

// Work only on the wider scratch estimate. It is discarded when the paper
// under a printed outline diverges from the original beyond the tolerance.
pub fn narrow(
    width: usize,
    before: &[u8],
    owner: &[u8],
    stencil: &[u8],
    scratch: &mut [u8],
) -> Option<usize> {
    let src = checked_pixels(width, before, owner.len())?;
    if owner.len() != stencil.len() || scratch.len() != before.len() {
        return None;
    }
    let dst = scratch.as_chunks_mut::<4>().0;
    for (i, (&covered, &ink)) in owner.iter().zip(stencil).enumerate() {
        if covered == 0 || ink != 0 {
            continue;
        }
        if (0..3).any(|ch| src[i][ch].abs_diff(dst[i][ch]) > 12) {
            return Some(0);
        }
        dst[i] = src[i];
    }
    Some(1)
}
