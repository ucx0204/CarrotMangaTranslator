//! Refine the Koharu instance in crop coordinates. Keep the temporary
//! threshold, hole fill and connected components off the JS heap, then
//! return the selected masks and prompt coverage in one call.
use crate::{
    InstanceGrid, Rect,
    balloon::{erode_in_place, fill_background},
    components::{Component, Neighbors, Run, plane, scan},
    erode_one,
    flood::prompt_coverage,
    ocr::shape,
    windows::threshold_instance,
};

mod connected;

pub(crate) struct Region {
    pub(crate) part: Component,
    prompted: bool,
    pub(crate) spans: Vec<Run>,
}

impl Region {
    /// Prompts are fractional. An edge touch without area cannot keep a
    /// disconnected island, even if outward pixel rounding covers it.
    fn overlaps(c: Component, crop: Rect, prompts: &[[f64; 4]]) -> bool {
        let x = (c.left + crop.x) as f64;
        let y = (c.top + crop.y) as f64;
        let right = (c.right + crop.x) as f64;
        let bottom = (c.bottom + crop.y) as f64;
        prompts.iter().any(|&[px, py, w, h]| {
            let dx = right.min(px + w) - x.max(px);
            let dy = bottom.min(py + h) - y.max(py);
            dx.max(0.) * dy.max(0.) > 0.
        })
    }

    fn copy_to(&self, stride: usize, out: &mut [u8], record: &mut [f64]) -> Option<usize> {
        let part = self.part;
        let width = part.width();
        let height = part.height();
        let bytes = width * height;
        let target = out.get_mut(..bytes)?;
        target.fill(0);
        part.rect().paint_runs(&self.spans, stride, target)?;
        record.copy_from_slice(&[
            part.left as f64,
            part.top as f64,
            width as f64,
            height as f64,
            part.area as f64,
        ]);
        Some(bytes)
    }
}

pub(crate) const LIMIT: usize = 4;

#[derive(Default)]
pub(crate) struct Prepared {
    minimum: usize,
    single: Option<(Component, Vec<Run>)>,
}

impl Prepared {
    pub(crate) fn visit(
        self,
        mask: &mut [u8],
        width: usize,
        mut visit: impl FnMut(Component, &[Run]) -> Option<()>,
    ) -> Option<()> {
        if self.minimum == 0 {
            return Some(());
        }
        let Some((part, runs)) = self.single else {
            return scan(mask, width, Neighbors::Four, self.minimum, visit);
        };
        // A successful scan consumes its raster. Keep even unused bytes
        // in the caller's packed output identical to the flood path.
        mask.fill(0);
        if part.area >= self.minimum {
            visit(part, &runs)?;
        }
        Some(())
    }
}

fn area(mask: &[u8]) -> usize {
    mask.iter().map(|&v| u32::from(v)).sum::<u32>() as usize
}

pub(crate) fn prepare(
    output: &mut [u8],
    logits: &[f32],
    crop: Rect,
    grid: InstanceGrid,
    erase: bool,
    accept: impl FnOnce(&[u8]) -> bool,
) -> Option<Prepared> {
    let width = crop.w;
    if !threshold_instance(logits, grid, crop, output)? {
        return Some(Prepared::default());
    }
    let mut filled = Vec::new();
    let mut single = None;
    let (raw, size) = if !erase {
        single = connected::single(output, width);
        let n = single
            .as_ref()
            .map_or_else(|| area(output), |(c, _)| c.area);
        (&*output, n)
    } else if let Some(n) = connected::fill_holes(output, width) {
        (&*output, n)
    } else {
        filled = plane(output.len())?;
        filled.copy_from_slice(output);
        fill_background(&mut filled, width, output).then_some(())?;
        (&filled[..], area(&filled))
    };
    if size < 24 || !accept(raw) {
        // No region was accepted. Leave the original projected plane
        // available to callers, including the unfilled holes.
        if erase {
            threshold_instance(logits, grid, crop, output)?;
        }
        return Some(Prepared::default());
    }
    if erase {
        if filled.is_empty() {
            erode_in_place(output, width).then_some(())?;
        } else {
            erode_one(&filled, width, output).then_some(())?;
        }
        single = connected::single(output, width);
    }
    // Minimum component area includes ink holes before the write guard.
    Some(Prepared {
        minimum: ((size as f64 * 0.0125) as usize).max(16),
        single,
    })
}

pub(crate) fn coverage(crop: Rect, prompts: &[[f64; 4]], raw: &[u8]) -> Option<f64> {
    let fraction = prompt_coverage(crop, prompts, raw);
    (fraction >= 0.12).then_some(fraction)
}

/// Stable descending area order. A new unprompted leader may replace
/// another, but an unprompted runner-up can never survive selection.
pub(crate) fn consider(
    chosen: &mut Vec<Region>,
    c: Component,
    runs: &[Run],
    crop: Rect,
    prompts: &[[f64; 4]],
) -> Option<()> {
    let at = chosen.partition_point(|other| other.part.area >= c.area);
    if at >= LIMIT {
        return Some(());
    }
    let prompted = Region::overlaps(c, crop, prompts);
    if at > 0 && !prompted {
        return Some(());
    }
    if at == 0 && chosen.first().is_some_and(|r| !r.prompted) {
        chosen.remove(0);
    }
    if chosen.len() == LIMIT {
        chosen.pop();
    }
    let mut spans = Vec::new();
    spans.try_reserve_exact(runs.len()).ok()?;
    spans.extend_from_slice(runs);
    chosen.insert(
        at,
        Region {
            part: c,
            prompted,
            spans,
        },
    );
    Some(())
}

fn select(
    mask: &mut [u8],
    crop: Rect,
    prompts: &[[f64; 4]],
    prepared: Prepared,
) -> Option<Vec<Region>> {
    let mut chosen = Vec::with_capacity(LIMIT);
    prepared.visit(mask, crop.w, |c, runs| {
        consider(&mut chosen, c, runs, crop, prompts)
    })?;
    Some(chosen)
}

pub fn refine(
    width: usize,
    logits: &[f32],
    plan: &[u32],
    prompt_boxes: &[f64],
    output: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    if plan.len() != 12 || stats.len() != 1 + LIMIT * 5 || plan[11] > 1 {
        return None;
    }
    let crop = Rect::read(plan)?;
    let height = shape(output.len(), width)?;
    if width != crop.w || height != crop.h || width < 4 || height < 4 {
        return None;
    }
    let (prompts, tail) = prompt_boxes.as_chunks::<4>();
    if !tail.is_empty() || prompts.len() > 128 || !prompt_boxes.iter().all(|x| x.is_finite()) {
        return None;
    }
    if prompts.is_empty() {
        return Some(0);
    }
    let grid = InstanceGrid::read(&plan[4..11])?;
    let erase = plan[11] == 1;
    let mut found = None;
    let prepared = prepare(output, logits, crop, grid, erase, |raw| {
        found = coverage(crop, prompts, raw);
        found.is_some()
    })?;
    let Some(coverage) = found else {
        return Some(0);
    };
    let regions = select(output, crop, prompts, prepared)?;
    stats[0] = coverage;
    let mut offset = 0;
    for (region, chunk) in regions
        .iter()
        .zip(stats[1..].as_chunks_mut::<5>().0.iter_mut())
    {
        // Nested boxes can need more storage than the crop. Let the
        // original region builder handle that rare case independently.
        offset += region.copy_to(width, &mut output[offset..], chunk)?;
    }
    Some(regions.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_an_unprompted_leader_without_losing_the_first_tie() {
        let crop = Rect {
            x: 40,
            y: 50,
            w: 61,
            h: 20,
        };
        let mut mask = vec![0; crop.w * crop.h];
        for (x, w) in [(1, 6), (11, 5), (21, 9), (31, 5), (41, 5), (51, 5)] {
            for y in 1..10 {
                mask[y * crop.w + x..y * crop.w + x + w].fill(1);
            }
        }
        let prompts = [[47., 51., 10., 4.], [70.5, 51., 30., 16.]];
        let prepared = Prepared {
            minimum: 16,
            single: None,
        };
        let regions = select(&mut mask, crop, &prompts, prepared).unwrap();
        assert_eq!(
            regions.iter().map(|r| r.part.left).collect::<Vec<_>>(),
            [21, 11, 31, 41]
        );
    }

    #[test]
    fn a_ring_that_cannot_pack_returns_no_partial_success() {
        let width = 25;
        let mut logits = vec![-1.; width * width];
        for (i, v) in logits.iter_mut().enumerate() {
            if i % width == 0
                || i % width == width - 1
                || i < width
                || i >= width * (width - 1)
                || (7..17).contains(&(i % width)) && (7..17).contains(&(i / width))
            {
                *v = 1.;
            }
        }
        let mut pixels = vec![31; logits.len()];
        let mut report = [0.; 21];
        let mut params = [0, 0, 25, 25, 25, 25, 25, 25, 0, 0, 25, 0];
        let prompts = [0., 0., 25., 25.];
        assert_eq!(
            refine(width, &logits, &params, &prompts, &mut pixels, &mut report),
            None
        );
        params[11] = 1;
        assert_eq!(
            refine(width, &logits, &params, &prompts, &mut pixels, &mut report),
            Some(1)
        );
        assert_eq!(report[0], 1.);
        assert_eq!(report[5], 441.);
    }

    #[test]
    fn a_rejected_prompt_restores_the_projection_before_hole_filling() {
        let mut raw = vec![1u8; 71 * 45];
        for y in 18..23 {
            raw[y * 71 + 8..y * 71 + 15].fill(0);
        }
        let logits = raw
            .iter()
            .map(|&v| 2. * f32::from(v) - 1.)
            .collect::<Vec<_>>();
        let plan = [0, 0, 71, 45, 71, 45, 71, 45, 0, 0, 45, 1];
        let mut output = vec![42; raw.len()];
        let mut report = [37.; 21];
        assert_eq!(
            refine(
                71,
                &logits,
                &plan,
                &[75., 15., 1., 1.],
                &mut output,
                &mut report
            ),
            Some(0)
        );
        assert_eq!(output, raw);
        assert_eq!(report, [37.; 21]);
        // The same hole counts as covered for an accepted erase prompt.
        assert_eq!(
            refine(
                71,
                &logits,
                &plan,
                &[9., 19., 3., 2.],
                &mut output,
                &mut report
            ),
            Some(1)
        );
        assert_eq!(report[..6], [1., 2., 2., 67., 41., 2747.]);
        assert!(output[..2747].iter().all(|&v| v == 1));
        assert!(output[2747..].iter().all(|&v| v == 0));
    }
}
