//! White backing behind dark print. The lower median on each chamfer
//! ring rejects nearby page highlights without sorting every sampled pixel.
use crate::{Component, Neighbors, Rect, components::scan, masks::distances};

#[derive(Default)]
pub(crate) struct Bands {
    rings: [Vec<f32>; 12],
}

impl Bands {
    pub(crate) fn width<T: Copy + Into<f32>>(
        &mut self,
        tone: &[T],
        dist: &[f32],
        stride: usize,
        r: Rect,
    ) -> Option<usize> {
        for ring in &mut self.rings {
            ring.clear();
        }
        for y in r.rows() {
            let start = y * stride + r.x;
            for i in start..start + r.w {
                let radius = dist[i].round() as usize;
                if (1..=12).contains(&radius) {
                    self.rings[radius - 1].push(tone[i].into());
                }
            }
        }
        let mut levels = [0.; 12];
        for (samples, level) in self.rings.iter_mut().zip(&mut levels) {
            if samples.len() < 5 {
                return None;
            }
            let median = (samples.len() - 1) / 2;
            *level = f64::from(*samples.select_nth_unstable_by(median, f32::total_cmp).1);
        }
        backing(&levels)
    }
}

fn backing(levels: &[f64; 12]) -> Option<usize> {
    let mut far = [levels[8], levels[9], levels[10], levels[11]];
    far.sort_unstable_by(f64::total_cmp);
    let base = (far[1] + far[2]) * 0.5;
    if !(150.0..=246.).contains(&base) || far[3] - far[0] > 11. {
        return None;
    }
    let mut shoulder = [levels[0], levels[1], levels[2]];
    shoulder.sort_unstable_by(f64::total_cmp);
    if shoulder[1] < base + 4.0_f64.max(0.42 * (255. - base))
        || shoulder[2] < 242.0_f64.max(base + 8.)
    {
        return None;
    }
    let cutoff = base + 0.23 * (255. - base);
    (2..=8)
        .find(|&i| levels[i] <= cutoff && levels[i + 1] <= cutoff + 3.)
        .map(|i| i + 1)
}

pub(crate) fn pale_rings(
    width: usize,
    tone: &[f32],
    ink: &[u8],
    parts: &[Component],
    out: &mut [u8],
) -> Option<bool> {
    let dist = distances(ink, width)?;
    let mut bands = Bands::default();
    let height = ink.len() / width;
    let mut radii = Vec::new();
    for part in parts {
        if let Some(r) = bands.width(tone, &dist, width, part.padded(width, height, 13)) {
            radii.push(r);
        }
    }
    if radii.len() < 2 || (radii.len() as f64) < (0.6 * parts.len() as f64).ceil() {
        return Some(false);
    }
    radii.sort_unstable();
    let quarter = (radii.len() - 1) / 4;
    if radii[radii.len() - 1 - quarter] - radii[quarter] > 3 {
        return Some(false);
    }
    let reach = 10.0_f64.min(radii[(0.83 * (radii.len() - 1) as f64) as usize] as f64 + 1.4);
    for (i, bit) in out.iter_mut().enumerate() {
        *bit = u8::from(ink[i] != 0 || (f64::from(dist[i]) <= reach && tone[i] >= 145.));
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
    let distance = distances(&face, width)?;
    let mut rings = Bands::default();
    let mut bands = Vec::new();
    let (mut min, mut max) = (usize::MAX, 0);
    for part in pieces {
        let r = part.padded(width, frame.h, 14);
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
            for i in start..start + r.w {
                if out[i] == 0 && gray[i] >= 220 && distance[i] <= radius && face[i] == 0 {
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
    fn paper_must_be_stable_and_have_a_pale_shoulder() {
        let mut values = [188.; 12];
        assert_eq!(backing(&values), None);
        values[..4].fill(252.);
        assert_eq!(backing(&values), Some(5));
        values[11] = 200.;
        assert_eq!(backing(&values), None);
    }
}
