//! White-on-colour captions and dark layered titles. Quantize hue on
//! a circular wheel, reserving separate bins for white and neutral print.
use crate::{
    Neighbors, Rect,
    components::{plane, scan},
    masks::distances,
    pattern::rows,
    stroke::{frames, ink_pixels},
};

const WHITE: usize = 24;
const PLAIN: usize = 25;
type Histogram = [usize; 26];

fn pigment(b: u8, g: u8, r: u8) -> usize {
    let high = b.max(g).max(r);
    let low = b.min(g).min(r);
    let span = high - low;
    if span < 34 {
        return if low > 219 { WHITE } else { PLAIN };
    }
    hue_index(b, g, r, 4)
}

/// Non-grey BGRA hues, rounded as in the JS palette routines (including negative ties).
pub(crate) fn hue_index(b: u8, g: u8, r: u8, steps: i32) -> usize {
    let high = b.max(g).max(r);
    let span = high - b.min(g).min(r);
    let ratio = |a: u8, b: u8| (f64::from(a) - f64::from(b)) / f64::from(span);
    let turn = if high == r {
        ratio(g, b)
    } else if high == g {
        2. + ratio(b, r)
    } else {
        4. + ratio(r, g)
    };
    // Ties in Math.round go toward positive infinity, including reds just
    // below the zero angle. A direct f64::round would turn -0.5 into -1.
    let value = f64::from(steps) * turn;
    let floor = value.floor();
    (floor as i32 + i32::from(value - floor >= 0.5) + 6 * steps) as usize % (6 * steps) as usize
}
fn tally(hist: &Histogram, c: usize) -> usize {
    if c >= WHITE {
        return hist[c];
    }
    hist[(c + 23) % 24] + hist[c] + hist[(c + 1) % 24]
}

fn near(got: usize, want: usize, steps: usize) -> bool {
    if want == WHITE {
        return got == WHITE;
    }
    let diff = got.abs_diff(want);
    got < WHITE && diff.min(24 - diff) <= steps
}

#[derive(Default)]
struct Banks {
    count: [usize; 4],
    hues: [Histogram; 4],
}
#[derive(Clone, Copy)]
struct PrintPair {
    core: usize,
    ring: usize,
}
impl Banks {
    fn add(&mut self, zone: usize, c: usize) {
        self.hues[zone][c] += 1;
        self.count[zone] += 1;
    }
    fn classify(&self) -> Option<PrintPair> {
        if self.count.iter().any(|&n| n < 48) {
            return None;
        }
        let f = |bank: usize, c: usize| tally(&self.hues[bank], c) as f64 / self.count[bank] as f64;
        for c in 0..24 {
            if f(0, WHITE) > 0.23
                && f(1, c) > 0.64
                && f(1, c) - f(3, c) > 0.46
                && f(2, c) - f(3, c) > 0.13
            {
                return Some(PrintPair {
                    core: WHITE,
                    ring: c,
                });
            }
            if f(0, c) > 0.68
                && f(0, c) - f(3, c) > 0.46
                && f(1, WHITE) > 0.61
                && f(1, WHITE) - f(3, WHITE) > 0.35
            {
                return Some(PrintPair {
                    core: c,
                    ring: WHITE,
                });
            }
        }
        None
    }
}

fn zone(d: f32) -> Option<usize> {
    if d == 0. {
        Some(0)
    } else if d < 6. {
        Some(1)
    } else if d < 14. {
        Some(2)
    } else if (23.0..38.).contains(&d) {
        Some(3)
    } else {
        None
    }
}

pub fn halo(
    width: usize,
    page: &[u8],
    ink: &[u8],
    config: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let &[stride] = config else {
        return None;
    };
    let n = ink.len();
    let (_, pitch) = rows(page, stride as usize, width, n)?;
    if n > 4_000_000 || out.len() != n {
        return None;
    }
    let dist = distances(ink, width)?;
    let mut banks: [Banks; 4] = std::array::from_fn(|_| Banks::default());
    for (y, row) in page.chunks(pitch).enumerate() {
        for (x, &[b, g, r, _]) in row[..width * 4].as_chunks::<4>().0.iter().enumerate() {
            let c = pigment(b, g, r);
            let i = y * width + x;
            out[i] = c as u8;
            if let Some(k) = zone(dist[i]) {
                banks[0].add(k, c);
                banks[1 + 3 * x / width].add(k, c);
            }
        }
    }
    let Some(pair) = banks[0].classify() else {
        return Some(0);
    };
    let matches = banks[1..]
        .iter()
        .filter_map(Banks::classify)
        .filter(|b| near(b.core, pair.core, 1) && near(b.ring, pair.ring, 1))
        .count();
    if matches < 2 {
        return Some(0);
    }
    for (i, c) in out.iter_mut().enumerate() {
        *c = u8::from(ink[i] != 0 || (dist[i] <= 28. && near(*c as usize, pair.ring, 1)));
    }
    drop(dist);
    let d = distances(out, width)?;
    for (bit, d) in out.iter_mut().zip(d) {
        *bit = u8::from(d <= 4.5);
    }
    Some(1)
}

struct Title {
    width: usize,
    height: usize,
    pale: Vec<u8>,
    colour: Vec<u8>,
    white_distance: Vec<f32>,
}

impl Title {
    fn from_scan(
        page: &[u8],
        pitch: usize,
        bounds: Rect,
        word: Rect,
        tones: &mut [u8],
    ) -> Option<Self> {
        let width = bounds.w;
        let mut pale = plane(tones.len())?;
        let mut colour = plane(tones.len())?;
        for (y, row) in page.chunks(pitch).enumerate() {
            for (x, &[b, g, r, _]) in row[..width * 4].as_chunks::<4>().0.iter().enumerate() {
                let high = b.max(g).max(r);
                let low = b.min(g).min(r);
                let i = y * width + x;
                pale[i] = u8::from(low > 230 && high - low < 30);
                let in_row = word.contains(bounds.x + x, bounds.y + y, 2);
                colour[i] = u8::from(in_row && high - low > 44);
                tones[i] = if in_row && high < 158 && high - low > 23 {
                    pigment(b, g, r) as u8
                } else {
                    PLAIN as u8
                };
            }
        }
        let white_distance = distances(&pale, width)?;
        Some(Self {
            width,
            height: bounds.h,
            pale,
            colour,
            white_distance,
        })
    }

    fn family(&self, tones: &mut [u8]) -> bool {
        let mut hist = [0; 26];
        let mut count = 0;
        for (i, &v) in tones.iter().enumerate() {
            if f64::from(self.white_distance[i]) <= 4.6 && v < 24 {
                hist[v as usize] += 1;
                count += 1;
            }
        }
        let mut peak = 0;
        for c in 1..24 {
            if hist[c] > hist[peak] {
                peak = c;
            }
        }
        if count < 85 || (tally(&hist, peak) as f64) < 0.67 * count as f64 {
            return false;
        }
        for v in tones {
            *v = u8::from(near(*v as usize, peak, 2));
        }
        true
    }

    fn shoulders(&self, work: &mut [u8], out: &mut [u8]) -> Option<bool> {
        let mut cells = 0u8;
        out.fill(0);
        scan(work, self.width, Neighbors::Eight, 6, |part, runs| {
            let (mut near, mut far) = (0, 0);
            for i in ink_pixels(runs) {
                near += usize::from(self.white_distance[i] <= 5.);
                far += usize::from(self.white_distance[i] <= 15.);
            }
            if near as f64 >= 0.33 * part.area as f64 && far as f64 >= 0.82 * part.area as f64 {
                for run in runs {
                    out[run.range()].fill(1);
                }
                cells |= 1 << (3 * (part.left + part.right) / self.width);
            }
            Some(())
        })?;
        if cells.count_ones() < 4 {
            return Some(false);
        }
        let d = distances(out, self.width)?;
        for (i, bit) in out.iter_mut().enumerate() {
            if d[i] < 27. && self.colour[i] != 0 && self.white_distance[i] < 8.5 {
                *bit = 1;
            }
        }
        Some(true)
    }

    fn opposite(&self, i: usize) -> bool {
        let w = self.width;
        let x = i % w;
        let y = i / w;
        let pair = |d| self.pale[i - d] != 0 && self.pale[i + d] != 0;
        for step in [3, 5, 8, 11, 14] {
            let across = x >= step && x + step < w;
            let down = y >= step && y + step < self.height;
            if (across && pair(step))
                || (down && pair(w * step))
                || (across && down && (pair((w + 1) * step) || pair((w - 1) * step)))
            {
                return true;
            }
        }
        false
    }
    fn terminals(&self, work: &mut [u8], out: &mut [u8]) -> Option<()> {
        let d = distances(out, self.width)?;
        for (i, p) in work.iter_mut().enumerate() {
            *p = u8::from(self.colour[i] != 0 && self.white_distance[i] < 8. && d[i] < 112.);
        }
        scan(work, self.width, Neighbors::Eight, 18, |part, runs| {
            let (mut attached, mut beyond, mut bordered) = (0, 0, 0);
            for i in ink_pixels(runs) {
                attached += usize::from(d[i] < 4.);
                beyond += usize::from(d[i] > 10.);
                bordered += usize::from(self.opposite(i));
            }
            if attached >= 5 && beyond >= 8 && bordered as f64 > 0.52 * part.area as f64 {
                for run in runs {
                    out[run.range()].fill(1);
                }
            }
            Some(())
        })
    }
}
pub fn title(stride: usize, page: &[u8], words: &[u32], out: &mut [u8]) -> Option<usize> {
    let width = *words.get(2)? as usize;
    let (bounds, word) = frames(width, out.len(), words)?;
    if bounds.x + width > stride || out.len() > 1_000_000 {
        return None;
    }
    let (_, pitch) = rows(page, stride, width, out.len())?;
    let mut work = plane(out.len())?;
    let title = Title::from_scan(page, pitch, bounds, word, &mut work)?;
    if !title.family(&mut work) || !title.shoulders(&mut work, out)? {
        return Some(0);
    }
    title.terminals(&mut work, out)?;
    let extended = distances(out, width)?;
    for (i, bit) in work.iter_mut().enumerate() {
        *bit = u8::from(out[i] != 0 || (extended[i] < 23. && title.pale[i] != 0));
    }
    drop(title);
    let paper = distances(&work, width)?;
    for (i, bit) in out.iter_mut().enumerate() {
        *bit = u8::from(extended[i] < 10. || (extended[i] < 37. && paper[i] < 8.));
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hue_wraps_across_red_and_rounds_negative_half_towards_zero() {
        assert_eq!(pigment(25, 0, 200), 0);
        assert_eq!(pigment(26, 0, 200), 23);
        assert!(near(23, 0, 1));
        assert!(!near(PLAIN, 1, 2));
        assert_eq!(pigment(220, 224, 223), WHITE);
    }
}
