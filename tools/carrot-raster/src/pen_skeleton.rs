//! Trace the ends of cropped ink contours without altering the source
//! mask. Zhang–Suen phases operate on snapshots. A boundary pixel removed
//! in one phase can only influence the next phase.
use crate::ocr::shape;

const TRAIL: usize = 28;
const STEPS: [(i32, i32); 8] = [
    (0, -1),
    (1, -1),
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
];

const fn table() -> [u8; 256] {
    let mut keep = [0; 256];
    let mut i = 0;
    while i < 256 {
        let a = i as u8;
        let count = a.count_ones();
        let runs = (a & !a.rotate_left(1)).count_ones();
        if count >= 2 && count <= 6 && runs == 1 {
            if a & 0x15 != 0x15 && a & 0x54 != 0x54 {
                keep[i] |= 1;
            }
            if a & 0x45 != 0x45 && a & 0x51 != 0x51 {
                keep[i] |= 2;
            }
        }
        i += 1;
    }
    keep
}
const REMOVE: [u8; 256] = table();

/// The centre of every tested neighbourhood is away from all four edges.
fn ring(pixels: &[u8], width: usize, i: usize) -> u8 {
    let a = i - width;
    let b = i + width;
    pixels[a]
        | (pixels[a + 1] << 1)
        | (pixels[i + 1] << 2)
        | (pixels[b + 1] << 3)
        | (pixels[b] << 4)
        | (pixels[b - 1] << 5)
        | (pixels[i - 1] << 6)
        | (pixels[a - 1] << 7)
}

pub(crate) struct Skeleton {
    width: usize,
    pixels: Vec<u8>,
    active: Vec<u32>,
}

impl Skeleton {
    /// Bound work on pathological solid panels. An unfinished skeleton
    /// is never used for rejection: the caller can run the full inspector.
    pub(crate) fn thin(width: usize, mut pixels: Vec<u8>) -> Option<Self> {
        let height = shape(pixels.len(), width)?;
        if width < 3 || height < 3 || pixels.len() > 1_000_000 {
            return None;
        }
        pixels[..width].fill(0);
        pixels[(height - 1) * width..].fill(0);
        let mut active = Vec::new();
        active.try_reserve_exact(pixels.len().min(65536)).ok()?;
        for (y, row) in pixels.chunks_exact_mut(width).enumerate() {
            row[0] = 0;
            row[width - 1] = 0;
            for (x, bit) in row.iter_mut().enumerate() {
                if *bit != 0 {
                    *bit = 1;
                    active.push((y * width + x) as u32);
                }
            }
        }
        let mut budget = 6_000_000_usize;
        let mut drops = Vec::new();
        loop {
            let before = active.len();
            for flag in [1, 2] {
                budget = budget.checked_sub(active.len())?;
                drops.clear();
                active.retain(|&i| {
                    let remove = REMOVE[ring(&pixels, width, i as usize) as usize] & flag != 0;
                    if remove {
                        drops.push(i);
                    }
                    !remove
                });
                for &i in &drops {
                    pixels[i as usize] = 0;
                }
            }
            if active.len() == before {
                break;
            }
        }
        Some(Self {
            width,
            pixels,
            active,
        })
    }

    pub(crate) fn ends(&self) -> impl Iterator<Item = usize> + '_ {
        self.active
            .iter()
            .map(|&i| i as usize)
            .filter(|&i| ring(&self.pixels, self.width, i).count_ones() == 1)
    }

    /// Follow the strongest forward branch. At equal angles use the
    /// clockwise scan order starting at north, as in the reference tracer.
    fn step(&self, trail: &[usize], previous: Option<(i32, i32)>) -> Option<(usize, (i32, i32))> {
        let pos = *trail.last()?;
        let mut best = None;
        let mut count = 0;
        let mut score = i32::MIN;
        let mut available = ring(&self.pixels, self.width, pos);
        while available != 0 {
            let next = available.trailing_zeros() as usize;
            available &= available - 1;
            let (dx, dy) = STEPS[next];
            let at = (pos as i32 + dy * self.width as i32 + dx) as usize;
            if trail.contains(&at) {
                continue;
            }
            count += 1;
            let dot = previous.map_or(0, |(x, y)| x * dx + y * dy);
            if dot > score {
                best = Some((at, (dx, dy)));
                score = dot;
            }
        }
        if count > 1 && score <= 0 { None } else { best }
    }

    pub(crate) fn follow<'a>(&self, start: usize, indices: &'a mut [usize; TRAIL]) -> &'a [usize] {
        indices[0] = start;
        let mut last = None;
        for len in 1..TRAIL {
            let Some((next, step)) = self.step(&indices[..len], last) else {
                return &indices[..len];
            };
            indices[len] = next;
            last = Some(step);
        }
        indices
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_sides_of_a_stroke_have_opposite_order_and_no_backtrack() {
        let mut ink = vec![0; 51 * 21];
        for y in 8..12 {
            ink[y * 51 + 4..y * 51 + 46].fill(255);
        }
        let s = Skeleton::thin(51, ink).unwrap();
        let ends = s.ends().collect::<Vec<_>>();
        assert_eq!(ends.len(), 2);
        for (i, seed) in ends.into_iter().enumerate() {
            let mut trail = [0; TRAIL];
            let line = s.follow(seed, &mut trail);
            assert_eq!(line.len(), 28);
            assert!(line.windows(2).all(|v| v[i] + 1 == v[1 - i]));
        }
    }
    #[test]
    fn closes_no_gap_at_the_crop_boundary() {
        let mut src = vec![0; 15 * 15];
        for y in 0..15 {
            src[y * 15 + 2] = 1;
        }
        let s = Skeleton::thin(15, src).unwrap();
        assert_eq!(s.ends().collect::<Vec<_>>(), [17, 197]);
        assert_eq!(s.follow(17, &mut [0; 28]).len(), 13);
    }
}
