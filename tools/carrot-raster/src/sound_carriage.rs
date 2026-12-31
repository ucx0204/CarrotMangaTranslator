//! Move only alpha. Apply the same clearance over contiguous strokes and
//! let the baseline reset at whitespace, separately in both directions.
use crate::rgba::{Image, Pixel};

struct Scan {
    width: usize,
    vertical: bool,
    length: usize,
    count: usize,
    span: f64,
}
impl Scan {
    fn index(&self, i: usize, j: usize) -> usize {
        if self.vertical {
            i * self.width + j
        } else {
            j * self.width + i
        }
    }
    fn track(&self, pixels: &[Pixel], lanes: &[[f64; 2]]) -> Vec<[f64; 2]> {
        let mut track = Vec::with_capacity(self.length);
        let mut marked = Vec::with_capacity(self.length);
        for i in 0..self.length {
            track.push(lanes[i * lanes.len() / self.length]);
            let has_ink = (0..self.count).any(|j| pixels[self.index(i, j)][3] > 72);
            marked.push(has_ink);
        }
        let limit = 0.38 * self.span / self.count as f64;
        let mut follow = |i: usize, before: usize| {
            if !marked[i] || !marked[before] {
                return;
            }
            let [l, r] = track[before];
            track[i][1] = track[i][1].min(r + limit);
            track[i][0] = track[i][0].max(l - limit);
        };
        for i in 1..self.length {
            follow(i, i - 1)
        }
        for i in (1..self.length).rev() {
            follow(i - 1, i)
        }
        track
    }

    fn apply(&self, pixels: &mut [Pixel], track: &[[f64; 2]]) {
        let mut row = vec![0u8; self.count];
        for (i, &[left, right]) in track.iter().enumerate() {
            if right - left < self.span * 0.29 || (left == 0. && right == self.span) {
                continue;
            }
            for (j, alpha) in row.iter_mut().enumerate() {
                *alpha = pixels[self.index(i, j)][3];
            }
            let factor = self.span / (right - left);
            let shift = left * self.count as f64 / self.span;
            let value = |a: isize| f64::from(row.get(a as usize).copied().unwrap_or_default());
            for x in 0..self.count {
                let at = (x as f64 + 0.5 - shift) * factor - 0.5;
                let a = at.floor();
                let j = a as isize;
                let alpha = value(j) * (1. - at + a) + value(j.saturating_add(1)) * (at - a);
                pixels[self.index(i, x)][3] = alpha.round() as u8;
            }
        }
    }
}

pub fn move_alpha(w: usize, params: &[f64], edges: &[f64], layer: &mut [u8]) -> Option<usize> {
    let &[vertical, span] = params else {
        return None;
    };
    let (lanes, tail) = edges.as_chunks::<2>();
    if lanes.is_empty()
        || lanes.len() > 65535
        || !tail.is_empty()
        || !(1.0..=65535.).contains(&span)
        || !edges.iter().all(|x| x.is_finite() && x.abs() <= 131070.)
    {
        return None;
    }
    let vertical = vertical != 0.;
    let input = Image::new(w, layer)?;
    let (count, length) = if vertical {
        (w, input.height)
    } else {
        (input.height, w)
    };
    let axis = Scan {
        width: w,
        vertical,
        length,
        count,
        span,
    };
    let track = axis.track(input.pixels, lanes);
    axis.apply(layer.as_chunks_mut::<4>().0, &track);
    Some(1)
}
