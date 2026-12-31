//! Intersect four-connected balloon runs directly with detector ownership.
//! The output offsets are relative to the final, tightly bounded mask.
use super::{OwnershipPolicy, VoteRow, wins};
use crate::{Component, Rect, components::Run};
use std::ops::Range;

pub(crate) struct Clipped {
    pub bounds: Rect,
    pub area: usize,
    pub count: usize,
}

struct Writer<'a> {
    width: usize,
    pairs: &'a mut [[u32; 2]],
    used: usize,
    covered: Component,
}

impl Writer<'_> {
    fn append(&mut self, y: usize, range: Range<usize>) -> Option<()> {
        let part = &mut self.covered;
        part.left = part.left.min(range.start);
        part.right = part.right.max(range.end);
        part.top = part.top.min(y);
        part.bottom = y + 1;
        part.area += range.len();

        // A kept interval can cross the boundary between a reachable cell
        // and a geometric fallback. Never join the end of a row to the next.
        let from = (y * self.width + range.start) as u32;
        let to = (y * self.width + range.end) as u32;
        if range.start != 0 && self.used != 0 && self.pairs[self.used - 1][1] == from {
            self.pairs[self.used - 1][1] = to;
        } else {
            *self.pairs.get_mut(self.used)? = [from, to];
            self.used += 1;
        }
        Some(())
    }

    fn finish(self) -> Option<Clipped> {
        if self.used == 0 {
            return None;
        }
        let bounds = self.covered.rect();
        for pair in &mut self.pairs[..self.used] {
            let len = pair[1] - pair[0];
            let start = pair[0] as usize;
            let local =
                ((start / self.width - bounds.y) * bounds.w + start % self.width - bounds.x) as u32;
            *pair = [local, local + len];
        }
        Some(Clipped {
            bounds,
            area: self.covered.area,
            count: self.used,
        })
    }
}

pub(crate) fn clip(
    stride: usize,
    shape: Rect,
    runs: &mut [Run],
    offset: [usize; 2],
    plan: &[f64],
    claims: &[u8],
    output: &mut [[u32; 2]],
) -> Option<Option<Clipped>> {
    let policy = OwnershipPolicy::read(plan, offset, &[], &[], Some(claims))?;
    if policy.overlap.is_some() || shape.w > 65535 || shape.pixels()? > 4_000_000 {
        return None;
    }
    let field = policy.field?;
    let [x0, y0] = policy.origin;
    let mut writer = Writer {
        width: shape.w,
        pairs: output,
        used: 0,
        covered: Component {
            left: shape.w,
            top: shape.h,
            ..Component::default()
        },
    };
    let mut votes = VoteRow::new(field.scale, x0, shape.w);
    // The connected-component queue contains maximal disjoint runs, but
    // discovery order need not be raster order. Sort before tightening.
    runs.sort_unstable_by_key(|r| r.range().start);
    for run in runs {
        let range = run.range();
        let y = range.start / stride - shape.y;
        let v = y0 + y as f64 + 0.5;
        let row = votes.row(&field, v, policy.gap);
        let mut x = range.start % stride - shape.x;
        let stop = x + range.len();
        let first = row.partition_point(|s| usize::from(s.end) <= x);
        for span in &row[first..] {
            let end = usize::from(span.end).min(stop);
            match span.keep {
                Some(true) => writer.append(y, x..end)?,
                Some(false) => {}
                None => {
                    for i in x..end {
                        if wins(&policy.competitors, x0 + i as f64 + 0.5, v)? {
                            writer.append(y, i..i + 1)?;
                        }
                    }
                }
            }
            if end == stop {
                break;
            }
            x = end;
        }
    }
    Some(writer.finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::{Neighbors, scan};

    #[test]
    fn intervals_match_the_scalar_vote_across_holes_and_unreachable_edges() {
        let stride = 177;
        let mut mask = vec![0; stride * 135];
        for y in 4..129 {
            for x in 7..166 {
                if (x + 2 * y) % 47 != 21 || !(17..110).contains(&y) {
                    mask[y * stride + x] = 1;
                }
            }
        }
        let mut selected = None;
        scan(&mut mask, stride, Neighbors::Four, 1, |part, runs| {
            assert!(selected.is_none());
            selected = Some((part.rect(), runs.to_vec()));
            Some(())
        })
        .unwrap();
        let (shape, mut spans) = selected.unwrap();
        let offset = [14, 7];
        let mut cells: Vec<_> = (0..43 * 37)
            .map(|i| [0, 1, 17, 34, 255, 17, 2, 255][(i * 7 + i / 43) % 8])
            .collect();
        for gap in [0., 3.] {
            let plan = [
                37.125, 48.75, gap, 1., 1., 0.78, 0.55, 1.8, 1.5, 43., 37., 0.27, 0.31, 18.25, 0.,
                60., 83., 31., 44., 149., 122., 15., 69.,
            ];
            let policy = OwnershipPolicy::read(&plan, offset, &[], &[], Some(&cells)).unwrap();
            let field = policy.field.unwrap();
            let mut expected = shape.raster(&spans, stride).unwrap();
            for (i, v) in expected.iter_mut().enumerate() {
                let x = plan[0] + (i % shape.w) as f64 + 0.5;
                let y = plan[1] + (i / shape.w) as f64 + 0.5;
                let keep = field
                    .owns(x, y, gap)
                    .unwrap_or_else(|| wins(&policy.competitors, x, y).unwrap());
                *v &= u8::from(keep);
            }
            let mut pairs = vec![[0; 2]; expected.len()];
            let result = clip(stride, shape, &mut spans, offset, &plan, &cells, &mut pairs)
                .unwrap()
                .unwrap();
            let tight = result.bounds;
            assert_eq!(result.area, expected.iter().filter(|&&b| b != 0).count());
            assert_eq!(
                tight,
                crate::mask_bounds(
                    &expected,
                    shape.w,
                    Rect {
                        x: 0,
                        y: 0,
                        ..shape
                    }
                )
                .unwrap()
                .unwrap()
            );
            let mut actual = vec![0; expected.len()];
            let mut prev = 0;
            for &[start, end] in &pairs[..result.count] {
                let (from, to) = (start as usize, end as usize);
                assert!(from < to && from / tight.w == (to - 1) / tight.w);
                assert!(prev < from || prev == from && from.is_multiple_of(tight.w));
                let at = tight.index(from, shape.w);
                actual[at..at + to - from].fill(1);
                prev = to;
            }
            assert_eq!(actual, expected);
            let short = &mut pairs[..result.count - 1];
            assert!(clip(stride, shape, &mut spans, offset, &plan, &cells, short).is_none());
            cells[0] = 3;
            assert!(clip(stride, shape, &mut spans, offset, &plan, &cells, &mut pairs).is_none());
            cells[0] = 0;
        }
    }
}
