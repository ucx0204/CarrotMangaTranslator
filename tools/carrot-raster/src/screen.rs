//! Correlation of irregular samples from a printed screen. Keep the visit
//! order stable: equal scores are common on perfectly periodic paper.
use crate::ownership::length;

pub(crate) const MAX_OFFSET: i32 = 76;
pub(crate) const MIN_PAIRS: usize = 100;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Shift {
    pub dx: i32,
    pub dy: i32,
    pub cost: f64,
}

struct Point {
    i: i32,
    x: i32,
    contrast: f64,
}

pub(crate) struct Field<'a, T> {
    width: i32,
    levels: &'a [T],
    bank: &'a [u8],
    center: f64,
    points: Vec<Point>,
}

impl<'a, T: Copy + Into<f64>> Field<'a, T> {
    pub(crate) fn new(
        width: usize,
        levels: &'a [T],
        bank: &'a [u8],
        indices: &[u32],
        center: f64,
    ) -> Option<Self> {
        if !(1..=65535).contains(&width)
            || levels.len() != bank.len()
            || bank.len() > 64 << 20
            || !bank.len().is_multiple_of(width)
            || !center.is_finite()
            || indices.len() > 65535
        {
            return None;
        }
        let mut points = Vec::with_capacity(indices.len());
        for &idx in indices {
            let i = idx as usize;
            let contrast = (*levels.get(i)?).into() - center;
            if !contrast.is_finite() {
                return None;
            }
            points.push(Point {
                i: idx as i32,
                x: (i % width) as i32,
                contrast,
            });
        }
        Some(Self {
            width: width as i32,
            levels,
            bank,
            center,
            points,
        })
    }

    pub(crate) fn score(&self, dx: i32, dy: i32) -> f64 {
        let step = dy * self.width + dx;
        let (mut cross, mut left, mut right, mut count) = (0., 0., 0., 0);
        for p in &self.points {
            let j = (p.i + step) as usize;
            if (p.x + dx) as u32 >= self.width as u32 || j >= self.bank.len() || self.bank[j] == 0 {
                continue;
            }
            let a = p.contrast;
            let b = self.levels[j].into() - self.center;
            cross += a * b;
            left += a * a;
            right += b * b;
            count += 1;
        }
        if count < MIN_PAIRS {
            0.
        } else {
            cross / (left * right).max(1.).sqrt()
        }
    }

    fn shifts(&self) -> Vec<Shift> {
        self.shifts_if(|_| true)
    }

    pub(crate) fn shifts_if(&self, possible: impl Fn(i32) -> bool) -> Vec<Shift> {
        let mut result = Vec::new();
        if self.points.len() < MIN_PAIRS {
            return result;
        }
        let mut test = |dx, dy| {
            if !possible(dx) {
                return;
            }
            let distance = length(dx as f64, dy as f64);
            if distance < 4.5 {
                return;
            }
            let score = self.score(dx, dy);
            if score >= 0.76 {
                result.push(Shift {
                    dx,
                    dy,
                    cost: 7. * (1. - score) + 0.012 * distance,
                });
            }
        };
        for dy in -22..=22 {
            for dx in -22..=22 {
                test(dx, dy);
            }
        }
        for d in 23..=MAX_OFFSET {
            for step in [-d, d] {
                test(step, 0);
                test(0, step);
            }
        }
        result.sort_by(|a, b| a.cost.total_cmp(&b.cost));
        result.truncate(130);
        result
    }

    fn pitch(&self) -> usize {
        let (mut best, mut hit) = (0, 0.73);
        for p in 4..=16 {
            let power = self.score(p, 0).min(self.score(0, p));
            if power <= hit {
                continue;
            }
            let near = self
                .score(p - 1, 0)
                .max(self.score(p + 1, 0))
                .max(self.score(0, p - 1))
                .max(self.score(0, p + 1));
            if power - near >= 0.22 {
                best = p as usize;
                hit = power;
            }
        }
        best
    }
}

pub fn offsets<T: Copy + Into<f64>>(
    width: usize,
    levels: &[T],
    bank: &[u8],
    indices: &[u32],
    center: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let &[mean] = center else {
        return None;
    };
    let field = Field::new(width, levels, bank, indices, mean)?;
    let candidates = field.shifts();
    let target = out.get_mut(..3 * candidates.len())?;
    for (row, shift) in target.as_chunks_mut::<3>().0.iter_mut().zip(&candidates) {
        row.copy_from_slice(&[shift.dx as f64, shift.dy as f64, shift.cost]);
    }
    Some(candidates.len())
}

pub fn pitch(
    width: usize,
    levels: &[u8],
    bank: &[u8],
    indices: &[u32],
    center: &[f64],
) -> Option<usize> {
    let &[mean] = center else {
        return None;
    };
    Some(Field::new(width, levels, bank, indices, mean)?.pitch())
}

pub(crate) fn strongest(
    width: usize,
    levels: &[u8],
    bank: &[u8],
    indices: &[u32],
) -> Option<Shift> {
    Field::new(width, levels, bank, indices, 0.)?
        .shifts()
        .first()
        .copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visible_lattice_and_corrupt_samples() {
        let levels: Vec<_> = (0..128 * 128)
            .map(|i| {
                if i % 8 == 2 && i / 128 % 8 == 3 {
                    37u8
                } else {
                    237
                }
            })
            .collect();
        let indices: Vec<u32> = (0..128 * 128).step_by(7).collect();
        let bank = vec![1; levels.len()];
        assert_eq!(pitch(128, &levels, &bank, &indices, &[233.]), Some(8));
        let mut out = [-1.; 390];
        assert!(offsets(128, &levels, &bank, &indices, &[233.], &mut out).unwrap() >= 4);
        assert_eq!(&out[..2], &[0., -8.]);
        let old = out;
        assert_eq!(
            offsets(128, &levels, &bank, &[16384], &[0.], &mut out),
            None
        );
        assert_eq!(
            offsets(128, &levels, &bank, &indices, &[0.], &mut out[..2]),
            None
        );
        assert_eq!(pitch(128, &levels, &bank, &indices, &[f64::NAN]), None);
        assert_eq!(out, old);
    }
}
