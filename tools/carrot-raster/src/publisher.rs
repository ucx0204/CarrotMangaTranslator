//! Join the long and short shoulder, shaded stock, and pen evidence for
//! publisher rows without crossing the native boundary per component.
use crate::{masks::distances, pen, press::Kernel, shoulders, stock};

pub(crate) struct Edge<'a> {
    pub width: usize,
    pub gray: &'a [u8],
    pub mask: &'a [u8],
    pub tone: Vec<f32>,
    pub inner: Vec<f32>,
    pub outer: Vec<f32>,
}
impl<'a> Edge<'a> {
    fn prepare(width: usize, gray: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        let paper: Vec<_> = mask.iter().map(|&v| 1 - v).collect();
        let inner = distances(&paper, width)?;
        let outer = distances(mask, width)?;
        let mut tone = vec![0.; gray.len()];
        let raw: Vec<_> = gray.iter().map(|&v| f32::from(v)).collect();
        Kernel::Glow.apply(width, &raw, &mut tone)?;
        Some(Self {
            width,
            gray,
            mask,
            tone,
            inner,
            outer,
        })
    }
    fn connected(&self, added: &[u8], i: usize) -> bool {
        let w = self.width;
        // The original check uses flattened offsets, including at row
        // boundaries. Missing samples there make the sum non-finite.
        i >= w
            && i + w < added.len()
            && added[i - 1] + added[i + 1] + added[i - w] + added[i + w] >= 2
    }
}

pub fn extend(
    width: usize,
    gray: &[u8],
    mask: &[u8],
    printed: &[f32],
    detected: &[f32],
    weights: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let n = mask.len();
    if width == 0
        || n == 0
        || n > 2_000_000
        || !n.is_multiple_of(width)
        || gray.len() != n
        || printed.len() != n
        || detected.len() != n
        || out.len() != n
        || weights.len() != 172
        || mask.iter().any(|&v| v > 1)
    {
        return None;
    }
    let edge = Edge::prepare(width, gray, mask)?;
    let added = shoulders::measure(&edge, printed, detected)?;
    let mut shaded = stock::shaded(&edge)?;
    pen::extend(&edge, weights, &mut shaded)?;
    if !shaded.contains(&1) && !added.contains(&1) {
        return Some(0);
    }
    for (i, bit) in out.iter_mut().enumerate() {
        let nearby = printed[i] < 16. || (gray[i] > 210 && detected[i] < 12.);
        *bit = u8::from(
            mask[i] != 0
                || shaded[i] != 0
                || (added[i] != 0 && nearby && edge.connected(&added, i)),
        );
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_inputs_and_nonbinary_masks_decline() {
        let mut dst = [90; 42];
        for mask in [&[1; 41][..], &[2; 42][..]] {
            assert_eq!(
                extend(
                    7, &[0; 42], mask, &[0.; 42], &[0.; 42], &[1.; 172], &mut dst
                ),
                None
            );
        }
        assert_eq!(dst, [90; 42]);
    }
}
