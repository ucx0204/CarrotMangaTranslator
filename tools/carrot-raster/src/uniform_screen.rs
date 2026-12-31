//! Match opposite print banks around a masked screen. Each candidate is
//! described once by its three-pixel-wide profile on both ends of a line.
//! The portable scan picks the first donor on ties, including flat lines.
use crate::{dialogue::opaque_gray, pattern::Frame};
const BANK: usize = 24;
const TILE: usize = 8;
const _: () = assert!((BANK * 6).is_multiple_of(16));

type Profile = [[u8; 6]; BANK];
fn profile(x: usize, span: usize, at: &impl Fn(usize, usize) -> u8) -> Profile {
    std::array::from_fn(|j| {
        let near = BANK - 1 - j;
        let far = BANK + span + j;
        [
            at(x - 1, near),
            at(x - 1, far),
            at(x, near),
            at(x, far),
            at(x + 1, near),
            at(x + 1, far),
        ]
    })
}
struct Bank {
    first: usize,
    samples: Vec<Profile>,
}
impl Bank {
    fn measure(start: usize, span: usize, at: &impl Fn(usize, usize) -> u8) -> Self {
        let first = start + 1;
        let samples = (first..start + BANK - 1)
            .map(|x| profile(x, span, at))
            .collect();
        Self { first, samples }
    }
    fn closest(&self, line: &Profile) -> usize {
        let mut best = u32::MAX;
        let mut index = 0;
        // The sum is nondecreasing. Checking the cutoff every 16 bytes
        // preserves the first winner, including equal scores.
        let a = line.as_flattened().as_chunks::<16>().0;
        for (i, donor) in self.samples.iter().enumerate() {
            let mut error = 0u32;
            let b = donor.as_flattened().as_chunks::<16>().0;
            for (p, q) in a.iter().zip(b) {
                error += p
                    .iter()
                    .zip(q)
                    .map(|(&x, &y)| u32::from(x.abs_diff(y)))
                    .sum::<u32>();
                if error >= best {
                    break;
                }
            }
            if error < best {
                best = error;
                index = i;
                if best == 0 {
                    break;
                }
            }
        }
        self.first + index
    }
}
fn offsets(count: usize, span: usize, at: impl Fn(usize, usize) -> u8) -> Vec<[usize; 2]> {
    let near = Bank::measure(0, span, &at);
    let far = Bank::measure(count + BANK, span, &at);
    (BANK..BANK + count)
        .map(|x| {
            let line = profile(x, span, &at);
            [near.closest(&line), far.closest(&line)]
        })
        .collect()
}

struct Screen<'a> {
    frame: Frame<'a>,
    columns: Vec<[usize; 2]>,
    rows: Vec<[usize; 2]>,
}
impl<'a> Screen<'a> {
    fn read(frame: Frame<'a>) -> Option<Self> {
        let at = |x, y| frame.pixel(x, y)[0];
        let (mut lo, mut hi) = (255, 0);
        for y in BANK - TILE..BANK {
            for x in BANK - TILE..BANK {
                let v = at(x, y);
                lo = lo.min(v);
                hi = hi.max(v);
            }
        }
        if hi - lo < 45 || !frame.lines().all(opaque_gray) {
            return None;
        }
        let (w, h) = (frame.w - 2 * BANK, frame.h - 2 * BANK);
        Some(Self {
            frame,
            columns: offsets(w, h, at),
            rows: offsets(h, w, |y, x| at(x, y)),
        })
    }

    fn sample(&self, x: usize, y: usize) -> [u8; 4] {
        let [left, right] = self.columns[x];
        let [top, bottom] = self.rows[y];
        [
            self.frame.pixel(left, BANK + y)[0],
            self.frame.pixel(right, BANK + y)[0],
            self.frame.pixel(BANK + x, top)[0],
            self.frame.pixel(BANK + x, bottom)[0],
        ]
    }

    fn predict(&self, output: &mut [u8]) -> bool {
        let w = self.columns.len();
        let h = self.rows.len();
        let mut perimeter = Residuals::default();
        let (mut low, mut high) = (u32::MAX, 0);
        // The last tile overlaps its predecessor on a partial row or column.
        // Count that overlap in the perimeter error just as in the host.
        for ty in (0..h).step_by(TILE) {
            for tx in (0..w).step_by(TILE) {
                let mut tile = Tile::default();
                let y0 = ty.min(h - TILE);
                let x0 = tx.min(w - TILE);
                for y in y0..y0 + TILE {
                    for x in x0..x0 + TILE {
                        let value = tile.add(self.sample(x, y));
                        output[y * w + x] = value;
                        if x.min(y) < 4 || x + 4 >= w || y + 4 >= h {
                            perimeter.add(value.abs_diff(self.frame.pixel(x + BANK, y + BANK)[0]));
                        }
                    }
                }
                low = low.min(tile.sum);
                high = high.max(tile.sum);
                if high - low > 22 * 64 || !tile.consistent() {
                    return false;
                }
            }
        }
        perimeter.matches()
    }
}

#[derive(Default)]
struct Residuals {
    tested: u32,
    total: u32,
    outliers: u32,
}
impl Residuals {
    fn add(&mut self, error: u8) {
        self.tested += 1;
        self.total += u32::from(error);
        self.outliers += u32::from(error > 40);
    }
    fn matches(self) -> bool {
        self.total <= 12 * self.tested && f64::from(self.outliers) <= 0.012 * f64::from(self.tested)
    }
}
#[derive(Default)]
struct Tile {
    sum: u32,
    squares: u32,
    disagreement: u32,
}
impl Tile {
    fn add(&mut self, mut samples: [u8; 4]) -> u8 {
        samples.sort_unstable();
        let value = (u32::from(samples[1]) + u32::from(samples[2])).div_ceil(2);
        self.sum += value;
        self.squares += value * value;
        for sample in samples {
            self.disagreement += value.abs_diff(u32::from(sample));
        }
        value as u8
    }
    fn consistent(self) -> bool {
        self.disagreement <= 18 * 256 && self.squares * 64 >= 144 * 64 * 64 + self.sum * self.sum
    }
}
pub fn predict(pitch: usize, src: &[u8], size: &[u32], out: &mut [u8]) -> Option<usize> {
    let &[w, h] = size else { return None };
    let (w, h) = (w as usize, h as usize);
    if w.min(h) < 20 || w.max(h) > 65535 || w * h > 640000 || w * h != out.len() {
        return None;
    }
    let cols = w + 2 * BANK;
    let frame = Frame::view(src, pitch, cols, cols * (h + 2 * BANK))?;
    Some(usize::from(
        Screen::read(frame).is_some_and(|s| s.predict(out)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn donor_scores_include_the_last_profile_byte_and_preserve_the_first_tie() {
        let mut bank = Bank {
            first: 9,
            samples: vec![[[0; 6]; BANK]; 3],
        };
        bank.samples[0][BANK - 1][5] = 3;
        bank.samples[1][1][4] = 1;
        bank.samples[2][0][3] = 1;
        assert_eq!(bank.closest(&[[0; 6]; BANK]), 10);
    }
    #[test]
    fn uniform_grey_and_truncated_border_have_distinct_status() {
        let src = vec![255; 68 * 68 * 4];
        let mut out = [19; 400];
        assert_eq!(predict(68, &src, &[20, 20], &mut out), Some(0));
        assert_eq!(predict(68, &src[4..], &[20, 20], &mut out), None);
        assert_eq!(out, [19; 400]);
    }
}
