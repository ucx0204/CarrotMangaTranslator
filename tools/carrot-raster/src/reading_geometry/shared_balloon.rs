//! One Koharu instance can be claimed by several OCR blocks. Reuse the
//! projection, erasure guard and connected-component traversal. Prompt
//! coverage, region order and final ownership remain specific to each block.
//! Only tight, clipped row intervals are retained by the host.
use crate::{
    InstanceGrid, Rect,
    components::{Neighbors, plane, scan},
    layout_regions::{LIMIT, Region, consider, coverage, prepare},
    ownership::claim_runs,
};

// Each block reports coverage and region count, then up to four records:
// page x, page y, width, height, active area and number of [start,end) runs.
const RECORD: usize = 6;
const REPORT: usize = 2 + LIMIT * RECORD;

struct Request<'a> {
    prompts: &'a [[f64; 4]],
    plan: Vec<f64>,
    coverage: Option<f64>,
    selected: Vec<Region>,
}

fn requests<'a>(frames: &[u32], mut data: &'a [f64]) -> Option<Vec<Request<'a>>> {
    let (members, tail) = frames.as_chunks::<2>();
    if !(2..=6).contains(&members.len()) || !tail.is_empty() {
        return None;
    }
    let mut group = Vec::with_capacity(members.len());
    for &[points, words] in members {
        if !(1..=128).contains(&points) || !(23..=1024).contains(&words) {
            return None;
        }
        let (boxes, rest) = data.split_at_checked(4 * points as usize)?;
        let (plan, next) = rest.split_at_checked(words as usize)?;
        if plan[3] != 1. || !boxes.iter().chain(plan).all(|v| v.is_finite()) {
            return None;
        }
        group.push(Request {
            prompts: boxes.as_chunks::<4>().0,
            plan: plan.to_vec(),
            coverage: None,
            selected: Vec::with_capacity(LIMIT),
        });
        data = next;
    }
    data.is_empty().then_some(group)
}

struct Output<'a> {
    pairs: &'a mut [[u32; 2]],
    used: usize,
}

struct Shared<'a> {
    crop: Rect,
    offset: [usize; 2],
    claims: &'a [u8],
    raster: Vec<u8>,
}

impl Shared<'_> {
    fn select(
        &mut self,
        logits: &[f32],
        detector: InstanceGrid,
        erase: bool,
        group: &mut [Request<'_>],
    ) -> Option<()> {
        let minimum = prepare(
            &mut self.raster,
            logits,
            self.crop,
            detector,
            erase,
            |raw| {
                for req in &mut *group {
                    req.coverage = coverage(self.crop, req.prompts, raw);
                }
                group.iter().any(|r| r.coverage.is_some())
            },
        )?;
        if minimum == 0 {
            return Some(());
        }
        scan(
            &mut self.raster,
            self.crop.w,
            Neighbors::Four,
            minimum,
            |part, runs| {
                // A highly fragmented region could otherwise multiply its
                // entire queue for every claim. Use the single-block path then.
                if runs.len() > 32_768 {
                    return None;
                }
                for req in &mut *group {
                    if req.coverage.is_some() {
                        consider(&mut req.selected, part, runs, self.crop, req.prompts)?;
                    }
                }
                Some(())
            },
        )?;
        Some(())
    }

    fn publish(
        &mut self,
        req: &mut Request<'_>,
        runs: &mut Output<'_>,
        report: &mut [f64; REPORT],
    ) -> Option<()> {
        let Some(fraction) = req.coverage else {
            return Some(());
        };
        report[0] = fraction;
        let mut used = 0;
        let mut total = 0;
        for region in &mut req.selected {
            let shape = region.part.rect();
            let n = shape.pixels()?;
            total += n;
            // Keep the original fallback for deeply nested components.
            if total > self.raster.len() {
                return None;
            }
            let x = self.crop.x + shape.x;
            let y = self.crop.y + shape.y;
            req.plan[..2].copy_from_slice(&[x as f64, y as f64]);
            let Some(claim_runs::Clipped {
                bounds,
                area,
                count,
            }) = claim_runs::clip(
                self.crop.w,
                shape,
                &mut region.spans,
                self.offset,
                &req.plan,
                self.claims,
                &mut runs.pairs[runs.used..],
            )?
            else {
                continue;
            };
            runs.used += count;
            let index = 2 + RECORD * used;
            report[index..index + RECORD].copy_from_slice(&[
                (x + bounds.x) as f64,
                (y + bounds.y) as f64,
                bounds.w as f64,
                bounds.h as f64,
                area as f64,
                count as f64,
            ]);
            used += 1;
        }
        report[1] = used as f64;
        Some(())
    }
}

/// The first twelve words match the single-mask layout plan. The claim
/// grid offset follows, then pairs of prompt count and clip plan length.
/// A declined group is recomputed independently by the existing pipeline.
pub fn shared_balloon(
    width: usize,
    logits: &[f32],
    frame: &[u32],
    data: &[f64],
    claims: &[u8],
    pairs: &mut [u32],
    reports: &mut [f64],
) -> Option<usize> {
    let (layout, members) = frame.split_first_chunk::<14>()?;
    let crop = Rect::read(layout)?;
    let n = crop.pixels()?;
    if n > 4_000_000
        || width != crop.w
        || crop.w.min(crop.h) < 4
        || crop.h.max(crop.w) > 65_535
        || layout[11] > 1
        || layout[12].max(layout[13]) > 1_000_000
        || claims.is_empty()
        || claims.len() > 1_000_000
    {
        return None;
    }
    let detector = InstanceGrid::read(&layout[4..11])?;
    if detector.page_width.max(detector.page_height) > 65_535 {
        return None;
    }
    let mut group = requests(members, data)?;
    let (rows, tail) = reports.as_chunks_mut::<REPORT>();
    let (pairs, odd) = pairs.as_chunks_mut::<2>();
    if !tail.is_empty() || rows.len() != group.len() || !odd.is_empty() {
        return None;
    }
    let mut shared = Shared {
        crop,
        offset: [layout[12] as usize, layout[13] as usize],
        claims,
        raster: plane(n)?,
    };
    shared.select(logits, detector, layout[11] == 1, &mut group)?;
    let mut runs = Output { pairs, used: 0 };
    for (req, row) in group.iter_mut().zip(rows) {
        row.fill(0.);
        shared.publish(req, &mut runs, row)?;
    }
    Some(runs.used)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> ([u32; 18], Vec<f64>, Vec<u8>, Vec<f32>) {
        let frame = [
            0, 0, 96, 48, 96, 48, 96, 48, 0, 0, 48, 0, 0, 0, 1, 23, 1, 23,
        ];
        let mut data = Vec::new();
        let boxes = [[12., 16., 16., 12.], [66., 16., 16., 12.]];
        for i in 0..2 {
            data.extend(boxes[i]);
            data.extend([
                0., 0., 3., 1., 1., 0.78, 0.55, 1.8, 1.5, 96., 48., 1., 1., 0., i as f64,
            ]);
            data.extend(boxes[i]);
            data.extend(boxes[1 - i]);
        }
        let mut claims = vec![0; 96 * 48];
        let mut logits = vec![-1.; 96 * 48];
        for y in 4..44 {
            for x in 4..92 {
                let i = y * 96 + x;
                claims[i] = if x < 45 {
                    0x11
                } else if x >= 50 {
                    0x22
                } else {
                    0
                };
                if !(16..23).contains(&x) || !(12..18).contains(&y) {
                    logits[i] = 2.;
                }
            }
        }
        (frame, data, claims, logits)
    }

    #[test]
    fn reports_are_prompt_specific_and_runs_have_local_row_offsets() {
        let (mut frame, mut data, claims, logits) = input();
        let mut stats = [0.; 2 * REPORT];
        let mut runs = [0; 200];
        for erase in [0, 1] {
            frame[11] = erase;
            let count =
                shared_balloon(96, &logits, &frame, &data, &claims, &mut runs, &mut stats).unwrap();
            assert_eq!(stats[1], 1.);
            assert_eq!(stats[REPORT + 1], 1.);
            assert_eq!(stats[REPORT], 1.);
            assert_eq!(stats[0] < 1., erase == 0);
            let mut cursor = 0;
            for (i, row) in stats.as_chunks::<REPORT>().0.iter().enumerate() {
                let (w, h) = (row[4] as usize, row[5] as usize);
                assert_eq!(row[2], if i == 0 { 4. + f64::from(erase) } else { 50. });
                assert_eq!(row[3], 4. + f64::from(erase));
                let part = 2 * row[7] as usize;
                let mut pixels = vec![9; w * h];
                let area = crate::crops::runs(
                    w,
                    &runs[cursor..cursor + part],
                    &[0, 0, w as u32, h as u32],
                    &mut pixels,
                );
                assert_eq!(area, Some(row[6] as usize));
                assert_eq!(area, Some(pixels.iter().filter(|&&v| v == 1).count()));
                cursor += part;
            }
            assert_eq!(cursor, 2 * count);
        }
        data[0] = 130.;
        assert!(
            shared_balloon(96, &logits, &frame, &data, &claims, &mut runs, &mut stats).is_some()
        );
        assert_eq!(&stats[..REPORT], &[0.; REPORT]);
        assert_eq!(stats[REPORT + 1], 1.);
    }

    #[test]
    fn invalid_or_overflowing_requests_decline_the_entire_group() {
        let (frame, data, claims, logits) = input();
        let bad = |plan: &[u32], points: &[f64], width| {
            let mut out = vec![0; width];
            shared_balloon(
                96,
                &logits,
                plan,
                points,
                &claims,
                &mut out,
                &mut [0.; 2 * REPORT],
            )
        };
        assert_eq!(bad(&frame, &data, 2), None);
        assert_eq!(bad(&frame, &data, 239), None);
        assert_eq!(bad(&frame[..17], &data, 240), None);
        assert_eq!(bad(&frame, &data[1..], 240), None);
        for offset in [0, 2, 5, 11, 12, 13, 15, 16] {
            let mut invalid = frame;
            invalid[offset] = u32::MAX;
            assert_eq!(bad(&invalid, &data, 240), None);
        }
    }
}
