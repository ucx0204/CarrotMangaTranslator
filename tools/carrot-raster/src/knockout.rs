//! White backing behind dark print. The lower median on each chamfer
//! ring rejects nearby page highlights without sorting every sampled pixel.
use crate::{Component, Neighbors, Rect, components::scan, masks::DistanceWindow};

#[derive(Default)]
pub(crate) struct Bands {
    rings: [Vec<f32>; 12],
}

impl Bands {
    pub(crate) fn width<T: Copy + Into<f32>>(
        &mut self,
        tone: &[T],
        dist: &DistanceWindow,
        stride: usize,
        r: Rect,
    ) -> Option<usize> {
        for ring in &mut self.rings {
            ring.clear();
        }
        for y in r.rows() {
            let start = y * stride + r.x;
            for (i, &distance) in (start..).zip(dist.row(y, r.x, r.w)) {
                // Positive half ties belong to the next ring. Subtract
                // 0.5 before truncation to get the zero-based ring index.
                if (0.5..12.5).contains(&distance) {
                    let ring = (f64::from(distance) - 0.5) as usize;
                    self.rings[ring].push(tone[i].into());
                }
            }
        }
        if self.rings.iter().any(|r| r.len() < 5) {
            return None;
        }
        backing(|i| {
            let samples = &mut self.rings[i];
            let median = (samples.len() - 1) / 2;
            f64::from(*samples.select_nth_unstable_by(median, f32::total_cmp).1)
        })
    }
}

// Read the outer rings first. A textured or very pale background needs
// no inner medians. Keep the radial ordering separate from each sort.
fn backing(mut level: impl FnMut(usize) -> f64) -> Option<usize> {
    let outer = [8, 9, 10, 11].map(&mut level);
    let mut far = outer;
    far.sort_unstable_by(f64::total_cmp);
    let base = (far[1] + far[2]) * 0.5;
    if !(150.0..=246.).contains(&base) || far[3] - far[0] > 11. {
        return None;
    }
    let inner = [0, 1, 2].map(&mut level);
    let mut shoulder = inner;
    shoulder.sort_unstable_by(f64::total_cmp);
    if shoulder[1] < base + 4.0_f64.max(0.42 * (255. - base))
        || shoulder[2] < 242.0_f64.max(base + 8.)
    {
        return None;
    }
    let cutoff = base + 0.23 * (255. - base);
    let mut previous = inner[2];
    for (i, next) in (3..8).map(level).chain([outer[0], outer[1]]).enumerate() {
        if previous <= cutoff && next <= cutoff + 3. {
            return Some(i + 3);
        }
        previous = next;
    }
    None
}

pub(crate) fn pale_rings(
    width: usize,
    tone: &[f32],
    ink: &[u8],
    parts: impl ExactSizeIterator<Item = Component>,
    out: &mut [u8],
) -> Option<bool> {
    const MARGIN: usize = 13;
    let dist = DistanceWindow::around(ink, width, MARGIN)?;
    let mut bands = Bands::default();
    let height = ink.len() / width;
    let mut radii = Vec::new();
    let required = 2.max((0.6 * parts.len() as f64).ceil() as usize);
    let mut allowed_misses = parts.len().saturating_sub(required);
    for part in parts {
        if let Some(r) = bands.width(tone, &dist, width, part.padded(width, height, MARGIN)) {
            radii.push(r);
        } else if allowed_misses == 0 {
            return Some(false);
        } else {
            allowed_misses -= 1;
        }
    }
    if radii.len() < required {
        return Some(false);
    }
    radii.sort_unstable();
    let quarter = (radii.len() - 1) / 4;
    if radii[radii.len() - 1 - quarter] - radii[quarter] > 3 {
        return Some(false);
    }
    let reach = 10.0_f64.min(radii[(0.83 * (radii.len() - 1) as f64) as usize] as f64 + 1.4);
    out.fill(0);
    let r = dist.bounds;
    for y in r.rows() {
        for (i, &distance) in (y * width + r.x..).zip(dist.row(y, r.x, r.w)) {
            out[i] = u8::from(ink[i] != 0 || (f64::from(distance) <= reach && tone[i] >= 145.));
        }
    }
    Some(true)
}

pub fn crossing(
    width: usize,
    gray: &[u8],
    edge: &[u8],
    words: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let frame = Rect::read(words)?;
    if frame.w != width
        || frame.pixels()? != gray.len()
        || gray.len() > 120_000
        || edge.len() != gray.len()
        || out.len() != gray.len()
        || !words.len().is_multiple_of(4)
    {
        return None;
    }
    let peers = words[4..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|r| Rect::read(r))
        .collect::<Option<Vec<_>>>()?;
    let mut face: Vec<_> = gray
        .iter()
        .zip(edge)
        .map(|(&v, &owned)| u8::from(v < 130 && owned != 0))
        .collect();
    let mut pieces = Vec::new();
    out.copy_from_slice(&face);
    scan(out, width, Neighbors::Eight, 24, |part, _| {
        if pieces.len() <= 90 {
            pieces.push(part);
        }
        Some(())
    })?;
    if !(3..=90).contains(&pieces.len()) {
        return Some(0);
    }
    const MARGIN: usize = 14;
    let distance = DistanceWindow::around(&face, width, MARGIN)?;
    let mut rings = Bands::default();
    let mut bands = Vec::new();
    let (mut min, mut max) = (usize::MAX, 0);
    for part in pieces {
        let r = part.padded(width, frame.h, MARGIN);
        if let Some(radius) = rings.width(gray, &distance, width, r).filter(|&r| r > 4) {
            min = min.min(radius);
            max = max.max(radius);
            bands.push((part.padded(width, frame.h, radius), radius as f32));
        }
    }
    if bands.len() < 3 || max - min > 1 {
        return Some(0);
    }
    // Rasterize the peer union once: a halo on one word cannot cross
    // the bounding rectangle of any other reading on the page.
    face.fill(0);
    for peer in peers {
        let x0 = peer.x.saturating_sub(frame.x);
        let x1 = width.min((peer.x + peer.w).saturating_sub(frame.x));
        if x0 >= x1 {
            continue;
        }
        let y0 = peer.y.saturating_sub(frame.y);
        let y1 = frame.h.min((peer.y + peer.h).saturating_sub(frame.y));
        for y in y0..y1 {
            face[y * width + x0..y * width + x1].fill(1);
        }
    }
    out.copy_from_slice(edge);
    for (r, radius) in bands {
        for y in r.rows() {
            let start = y * width + r.x;
            for (i, &d) in (start..).zip(distance.row(y, r.x, r.w)) {
                if out[i] == 0 && gray[i] >= 220 && d <= radius && face[i] == 0 {
                    out[i] = 1;
                }
            }
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_positive_half_tie_and_its_neighbors_enter_the_same_ring_as_rounding() {
        let distances: Vec<_> = (0..=12)
            .flat_map(|r| {
                let tie = r as f32 + 0.5;
                [tie.next_down(), tie, tie.next_up()]
            })
            .collect();
        let frame = Rect {
            x: 0,
            y: 0,
            w: distances.len(),
            h: 1,
        };
        let mut bands = Bands::default();
        let field = DistanceWindow {
            bounds: frame,
            data: distances.clone(),
        };
        assert_eq!(bands.width(&distances, &field, frame.w, frame), None);
        for (index, samples) in bands.rings.iter().enumerate() {
            let expected: Vec<_> = distances
                .iter()
                .copied()
                .filter(|d| d.round() as usize == index + 1)
                .collect();
            assert_eq!(samples, &expected);
        }
    }

    #[test]
    fn first_and_last_cutoffs_keep_radial_order_and_the_lower_median() {
        let rect = Rect {
            x: 0,
            y: 0,
            w: 12,
            h: 6,
        };
        let distances: Vec<_> = (0..72).map(|i| (i % 12 + 1) as f32).collect();
        let mut bands = Bands::default();
        let distances = DistanceWindow {
            bounds: rect,
            data: distances,
        };
        for width in 2..=8 {
            let tone: Vec<_> = (0..72)
                .map(|i| {
                    if i % 12 < width || i >= 36 {
                        252u8
                    } else {
                        188
                    }
                })
                .collect();
            assert_eq!(bands.width(&tone, &distances, 12, rect), Some(width + 1));
        }
        let mut seen = Vec::new();
        assert_eq!(
            backing(|i| {
                seen.push(i);
                255.
            }),
            None
        );
        assert_eq!(seen, [8, 9, 10, 11]);
    }

    #[test]
    fn paper_must_be_stable_and_have_a_pale_shoulder() {
        let mut values = [188.; 12];
        assert_eq!(backing(|i| values[i]), None);
        values[..4].fill(252.);
        assert_eq!(backing(|i| values[i]), Some(5));
        values[11] = 200.;
        assert_eq!(backing(|i| values[i]), None);
    }
}
