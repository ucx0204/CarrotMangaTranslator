//! Compact correspondence between the guide and a reweighted letter.
//! Store run boundaries and their final component IDs, for ink and
//! paper together. Very fragmented masks keep the dense scan path.
use super::{Counter, OUTSIDE, UNSET, root};

struct Run {
    end: u32,
    group: u32,
}

struct Group {
    ink: bool,
    area: u32,
}

pub(crate) struct Contour {
    runs: Vec<Run>,
    groups: Vec<Group>,
}

impl Contour {
    pub(crate) fn read(mask: &[u8], width: usize, min: usize) -> Option<Self> {
        Self::scan::<false>(mask, width, min)
    }

    fn scan<const DIAGONAL: bool>(mask: &[u8], width: usize, min: usize) -> Option<Self> {
        let mut scan = Counter::new(min as u32);
        // Keep even two maps much smaller than pixel-level component
        // labels. Every row contributes at least one run.
        if width < 24 {
            return None;
        }
        let budget = mask.len() / 24;
        let mut runs = Vec::new();
        for (y, row) in mask.chunks_exact(width).enumerate() {
            scan.read::<DIAGONAL>(row);
            if runs.len() + scan.current.len() > budget {
                return None;
            }
            runs.extend(scan.current.iter().map(|s| Run {
                end: (y * width + s.end) as u32,
                group: s.label as u32,
            }));
            // Retain the union tree until the last row. A narrow bridge
            // near the bottom can still join two distant strokes.
            std::mem::swap(&mut scan.above, &mut scan.current);
            scan.current.clear();
        }
        for span in &scan.above {
            let id = root(&mut scan.labels, span.label);
            scan.labels[id].area = OUTSIDE;
        }
        let mut groups = Vec::new();
        for (i, label) in scan.labels.iter_mut().enumerate() {
            if label.parent == i && (scan.minimum..OUTSIDE).contains(&label.area) {
                label.mapped = groups.len();
                groups.push(Group {
                    ink: label.ink,
                    area: label.area,
                });
            }
        }
        for span in &mut runs {
            let id = root(&mut scan.labels, span.group as usize);
            span.group = scan.labels[id].mapped as u32;
        }
        Some(Self { runs, groups })
    }

    /// Remove isolated specks from a zero-bordered stroke core. The
    /// complete run labels let us apply the size threshold after finding
    /// the largest stroke, without scanning the components a second time.
    pub(crate) fn retain_strokes(
        core: &mut [u8],
        width: usize,
        minimum: impl FnOnce(usize) -> usize,
        mut visit: impl FnMut(std::ops::Range<usize>),
    ) -> Option<()> {
        let map = Self::scan::<true>(core, width, 1)?;
        let largest = map
            .groups
            .iter()
            .filter(|g| g.ink)
            .map(|g| g.area)
            .max()
            .unwrap_or(0);
        let keep = minimum(largest as usize) as u32;
        let mut start = 0;
        for span in map.runs {
            let end = span.end as usize;
            if let Some(group) = map.groups.get(span.group as usize)
                && group.ink
                && group.area >= keep
            {
                visit(start..end);
            } else if core[start] != 0 {
                core[start..end].fill(0);
            }
            start = end;
        }
        Some(())
    }

    /// Paint only closed white regions. Exterior paper has no group.
    pub(crate) fn fill_counters(&self, target: &mut [u8], value: u8) {
        let mut start = 0;
        for span in &self.runs {
            let end = span.end as usize;
            if let Some(group) = self.groups.get(span.group as usize)
                && !group.ink
            {
                target[start..end].fill(value);
            }
            start = end;
        }
    }

    pub(crate) fn paired(&self, other: &Self) -> bool {
        let n = self.groups.len();
        if n != other.groups.len() {
            return false;
        }
        if n == 0 {
            return true;
        }
        let mut pairs = vec![(UNSET, 0u32); n];
        let mut index = 0;
        let mut start = 0;
        for row in &other.runs {
            while start < row.end {
                let src = &self.runs[index];
                let end = row.end.min(src.end);
                let a = src.group as usize;
                let b = row.group as usize;
                if a < n && b < n && self.groups[a].ink == other.groups[b].ink {
                    let (id, hits) = &mut pairs[b];
                    if *id != UNSET && *id != a {
                        return false;
                    }
                    *id = a;
                    *hits += end - start;
                }
                start = end;
                if end == src.end {
                    index += 1;
                }
            }
        }
        let mut seen = vec![false; n];
        for (group, (id, hits)) in other.groups.iter().zip(pairs) {
            if id == UNSET
                || seen[id]
                || f64::from(hits) < f64::from(group.area.max(self.groups[id].area)) * 0.28
            {
                return false;
            }
            seen[id] = true;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sound_contour::{Labels, Topology};

    const W: usize = 257;
    const H: usize = 72;

    fn shape(shift: usize, stroke: usize, bridge: bool) -> Vec<u8> {
        let mut mask = vec![0; W * H];
        for (y, row) in mask.as_chunks_mut::<W>().0.iter_mut().enumerate() {
            for x in [20 + shift, 104] {
                if (8..64).contains(&y) {
                    if y < 8 + stroke || y >= 64 - stroke {
                        row[x..x + 42].fill(128);
                    } else {
                        row[x..x + stroke].fill(240);
                        row[x + 42 - stroke..x + 42].fill(254);
                    }
                }
            }
            // An open stripe along the bottom must never become a counter.
            if y >= 45 {
                row[168..175].fill(255);
            }
        }
        if bridge {
            mask[66 * W + 27..66 * W + 131].fill(222);
            for y in 63..66 {
                for x in [29 + shift, 128] {
                    mask[y * W + x] = 222;
                }
            }
        }
        mask
    }

    #[test]
    fn compact_ids_preserve_two_way_overlap_and_closed_counters() {
        let a = shape(0, 7, false);
        let check = Topology::new(&a, W, 14.).unwrap();
        assert!(check.contour.is_some());
        for shift in [0, 4, 8, 15, 28] {
            for stroke in [2, 7, 18, 21] {
                for bridge in [true, false] {
                    let b = shape(shift, stroke, bridge);
                    assert!(Contour::read(&b, W, check.min).is_some());
                    let dense = [false, true].into_iter().all(|ink| {
                        Labels::new(&a, W, ink, check.min)
                            .unwrap()
                            .paired(&b, W, ink, check.min)
                            .unwrap()
                    });
                    assert_eq!(check.intact(&b), Some(dense));
                }
            }
        }
        let noise: Vec<u8> = (0..a.len())
            .map(|i| if i % 2 == 0 { 255 } else { 0 })
            .collect();
        assert!(Contour::read(&noise, W, check.min).is_none());
        assert_eq!(check.intact(&noise), Some(false));
        assert_eq!(check.intact(&noise[..30]), None);
    }
}
