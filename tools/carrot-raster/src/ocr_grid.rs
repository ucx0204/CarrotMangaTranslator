//! Statistics and local comparisons on an instance-mask grid. A page may
//! have dozens of instances. Work per pair is bounded by their common rows.
use crate::{
    Rect,
    ocr::{Projection, shape},
};

impl Projection {
    /// Keep the threshold pass branchless. Most 16-pixel tiles of a text
    /// instance are empty and must not update either projection.
    pub(crate) fn threshold(width: usize, logits: &[f32], mask: &mut [u8]) -> Option<Self> {
        let height = shape(logits.len(), width)?;
        if mask.len() != logits.len() {
            return None;
        }
        let mut counts = Self::new(width, height);
        for (src, (row, total)) in logits
            .chunks_exact(width)
            .zip(mask.chunks_exact_mut(width).zip(&mut counts.rows))
        {
            for (&value, bit) in src.iter().zip(row.iter_mut()) {
                *bit = u8::from(value > 0.);
            }
            let (groups, rest) = row.as_chunks::<16>();
            for (group, cols) in groups.iter().zip(counts.columns.as_chunks_mut::<16>().0) {
                if *group == [0; 16] {
                    continue;
                }
                let mut n = 0usize;
                for (&bit, col) in group.iter().zip(cols) {
                    *col += bit as usize;
                    n += bit as usize;
                }
                *total += n;
            }
            for (&v, col) in rest.iter().zip(&mut counts.columns[width - rest.len()..]) {
                *col += v as usize;
                *total += v as usize;
            }
            counts.size += *total;
        }
        Some(counts)
    }

    pub(crate) fn moments(&self) -> [f64; 2] {
        fn first_moment(histogram: &[usize]) -> f64 {
            histogram
                .iter()
                .enumerate()
                .map(|(i, &v)| i as u64 * v as u64)
                .sum::<u64>() as f64
        }
        [first_moment(&self.columns), first_moment(&self.rows)]
    }
}

/// Panels, balloons and effects need no quantile pruning. Publish exact
/// grid moments alongside bounds without running mask_profile a second time.
pub fn detection_moments(
    width: usize,
    logits: &[f32],
    mask: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    if stats.len() != 7 {
        return None;
    }
    let measured = Projection::threshold(width, logits, mask)?;
    let Some(bounds) = measured.bounds(0.) else {
        return Some(0);
    };
    let [x, y] = measured.moments();
    stats.copy_from_slice(&[
        measured.size as f64,
        bounds.x as f64,
        bounds.y as f64,
        (bounds.x + bounds.w) as f64,
        (bounds.y + bounds.h) as f64,
        x,
        y,
    ]);
    Some(1)
}

fn region(width: usize, len: usize, words: &[u32]) -> Option<Rect> {
    let height = shape(len, width)?;
    let bounds = Rect::read(words)?;
    (words.len() == 4 && bounds.inside(width, height)).then_some(bounds)
}

pub fn region_overlap(width: usize, a: &[u8], b: &[u8], words: &[u32]) -> Option<usize> {
    let common = region(width, a.len(), words)?;
    if a.len() != b.len() {
        return None;
    }
    let mut count = 0;
    for y in common.rows() {
        let start = y * width + common.x;
        let span = start..start + common.w;
        count += a[span.clone()]
            .iter()
            .zip(&b[span])
            .map(|(&left, &right)| usize::from((left != 0) & (right != 0)))
            .sum::<usize>();
    }
    Some(count)
}

/// The two children can overlap. Count that part only once when deciding
/// whether the pair explains enough of the parent.
pub fn child_coverage(
    width: usize,
    subject: &[u8],
    a: &[u8],
    b: &[u8],
    words: &[u32],
    counts: &mut [u32],
) -> Option<usize> {
    let bounds = region(width, subject.len(), words)?;
    if subject.len() != a.len() || a.len() != b.len() || counts.len() != 3 {
        return None;
    }
    let (mut left, mut right, mut covered) = (0, 0, 0);
    for y in bounds.rows() {
        let start = y * width + bounds.x;
        let span = start..start + bounds.w;
        let parent = &subject[span.clone()];
        let l = &a[span.clone()];
        let r = &b[span];
        for ((&bit, &x), &y) in parent.iter().zip(l).zip(r) {
            let keep = bit != 0;
            left += u32::from(keep & (x != 0));
            right += u32::from(keep & (y != 0));
            covered += u32::from(keep & ((x | y) != 0));
        }
    }
    counts.copy_from_slice(&[left, right, covered]);
    Some(1)
}
