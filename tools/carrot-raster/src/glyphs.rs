//! Printed character observations for completing clipped dialogue. Extract
//! connected ink and ownership together, before allocating any glyph crops.
use crate::{
    Rect,
    components::{Component, Neighbors, Records, Run, plane, scan},
    dilate_disk,
    pattern::{rounded_luma, rows},
    white_paper::Region,
};

fn dark_ink(page: &[u8], pitch: usize, width: usize, mask: &mut [u8]) {
    for (src, dst) in page.chunks(pitch).zip(mask.chunks_exact_mut(width)) {
        let (pixels, _) = src[..width * 4].as_chunks::<4>();
        for (p, value) in pixels.iter().zip(dst) {
            *value = u8::from(p[3] == 255 && rounded_luma(p) < 172);
        }
    }
}

fn printable(c: Component, width: usize, height: usize) -> bool {
    let w = c.width();
    let h = c.height();
    c.interior(width, height)
        && w.min(h) >= 7
        && w.max(h) <= 65
        // The portable filter multiplies by the width first. Do not round
        // the density cutoffs, even on components exactly at ten percent.
        && (c.area as f64) >= 0.1 * w as f64 * h as f64
        && (c.area as f64) <= 0.72 * w as f64 * h as f64
}

fn overlap(runs: &[Run], mask: &[u8]) -> u32 {
    runs.iter()
        .map(|run| {
            mask[run.range()]
                .iter()
                .map(|&v| u32::from(v != 0))
                .sum::<u32>()
        })
        .sum()
}

fn expanded(selection: &[u8], width: usize, radius: usize) -> Option<Vec<u8>> {
    let mut dest = plane(selection.len())?;
    dilate_disk(selection, width, radius, &mut dest).then_some(dest)
}

/// A page view starts at the first selected pixel and ends at the last.
/// Selection bytes are tightly packed. Records carry two extra fields,
/// direct support and support within the three-pixel antialias shoulder.
/// A search for page references uses no extra margin. A search for partial
/// characters also checks the halo around detector ink.
pub fn printed_glyphs(
    page: &[u8],
    stride: usize,
    width: usize,
    selection: &[u8],
    margin: usize,
    output: &mut [u32],
) -> Option<usize> {
    let (height, pitch) = rows(page, stride, width, selection.len())?;
    if selection.len() > 1_300_000 || margin > 64 {
        return None;
    }
    let mut ink = plane(selection.len())?;
    dark_ink(page, pitch, width, &mut ink);
    let mut shoulder = None;
    let mut halo = None;
    let mut records = Records::new(output);
    scan(&mut ink, width, Neighbors::Eight, 45, |c, runs| {
        if !printable(c, width, height) {
            return Some(());
        }
        let direct = overlap(runs, selection);
        // No halo is needed for a page reference, or when enough pixels
        // already touch the exact instance. Delay each dilation until used.
        if direct < 2 {
            if margin == 0 {
                return Some(());
            }
            if halo.is_none() {
                halo = Some(expanded(selection, width, margin)?);
            }
            if overlap(runs, halo.as_deref()?) < 2 {
                return Some(());
            }
        }
        let near = if direct as usize == c.area {
            direct
        } else {
            if shoulder.is_none() {
                shoulder = Some(expanded(selection, width, 3)?);
            }
            overlap(runs, shoulder.as_deref()?)
        };
        records.push(c, runs, &[direct, near])
    })?;
    Some(records.used)
}

// In a reference scan only complete, well registered letters are needed.
// A clipped selection instead needs two full anchors, then just the partial
// components aligned with those anchors. Keep the other crops off the FFI.
struct Reading<'a> {
    frame: Rect,
    instance: Region<'a>,
}
const SHOULDER: &[usize] = &[3, 2, 2, 0];
const HALO: &[usize] = &[6, 5, 5, 5, 4, 3, 0];

impl Rect {
    pub(crate) fn run_span(self, run: Run) -> (usize, std::ops::Range<usize>) {
        let r = run.range();
        let y = self.y + r.start / self.w;
        let x = self.x + r.start % self.w;
        (y, x..x + r.len())
    }
}

impl Region<'_> {
    pub(crate) fn overlap_runs(self, frame: Rect, runs: &[Run]) -> usize {
        let Region { bounds, data } = self;
        let mut count = 0;
        for &run in runs {
            let (y, span) = frame.run_span(run);
            let left = span.start.max(bounds.x);
            let right = span.end.min(bounds.x + bounds.w);
            if left >= right || !bounds.rows().contains(&y) {
                continue;
            }
            let start = (y - bounds.y) * bounds.w + left - bounds.x;
            count += data[start..start + (right - left)]
                .iter()
                .filter(|&&v| v != 0)
                .count();
        }
        count
    }

    // Equivalent to a projected dilation when the crop contains the OCR
    // instance or when the queried disk lies wholly inside the crop.
    pub(crate) fn supports(self, x: usize, y: usize, reach: &[usize]) -> bool {
        let Region { bounds, data } = self;
        let radius = reach.len() - 1;
        let lo = y.saturating_sub(radius).max(bounds.y);
        let hi = (y + radius + 1).min(bounds.y + bounds.h);
        for row in lo..hi {
            let dx = reach[y.abs_diff(row)];
            let left = x.saturating_sub(dx).max(bounds.x);
            let right = (x + dx + 1).min(bounds.x + bounds.w);
            if left < right {
                let start = (row - bounds.y) * bounds.w + left - bounds.x;
                if data[start..start + (right - left)].iter().any(|&v| v != 0) {
                    return true;
                }
            }
        }
        false
    }
}

impl Reading<'_> {
    fn full(&self, part: Component, runs: &[Run], owned: usize) -> bool {
        let needed = 0.97 * part.area as f64;
        if owned as f64 >= needed {
            return true;
        }
        if (owned as f64) < 0.5 * part.area as f64 {
            return false;
        }
        let mut possible = part.area;
        for &run in runs {
            let (y, span) = self.frame.run_span(run);
            for x in span {
                if !self.instance.contains(x, y) && !self.instance.supports(x, y, SHOULDER) {
                    possible -= 1;
                    if (possible as f64) < needed {
                        return false;
                    }
                }
            }
        }
        true
    }

    fn near(&self, runs: &[Run]) -> bool {
        let mut found = false;
        for &run in runs {
            let (y, span) = self.frame.run_span(run);
            for x in span {
                if self.instance.supports(x, y, HALO) {
                    if found {
                        return true;
                    }
                    found = true;
                }
            }
        }
        false
    }

    fn inside(&self, part: Component, word: Rect) -> bool {
        let Rect { x, y, .. } = self.frame;
        x + part.left + 2 >= word.x
            && y + part.top + 2 >= word.y
            && x + part.right <= word.x + word.w + 2
            && y + part.bottom <= word.y + word.h + 2
    }
}

fn aligned(part: Component, anchors: &[Component]) -> bool {
    let w = part.width() as f64;
    let h = part.height() as f64;
    let mut horizontal = 0;
    let mut vertical = 0;
    for a in anchors {
        let dx = (part.left + part.right).abs_diff(a.left + a.right) as f64 / (2. * w);
        let dy = (part.top + part.bottom).abs_diff(a.top + a.bottom) as f64 / (2. * h);
        horizontal += usize::from(dy < 0.46 && (0.6..=3.1).contains(&dx));
        vertical += usize::from(dx < 0.46 && (0.6..=3.1).contains(&dy));
        if horizontal >= 2 || vertical >= 2 {
            return true;
        }
    }
    false
}

pub(crate) fn candidates(
    page: &[u8],
    stride: usize,
    frame: Rect,
    instance: Region<'_>,
    word: Option<Rect>,
    output: &mut [u32],
) -> Option<usize> {
    let n = frame.pixels()?;
    if n > 1_300_000 || frame.intersection(instance.bounds) != Some(instance.bounds) {
        return None;
    }
    let (_, pitch) = rows(page, stride, frame.w, n)?;
    let mut ink = plane(n)?;
    dark_ink(page, pitch, frame.w, &mut ink);
    let reading = Reading { frame, instance };
    let limit = output.len() / 2;
    let mut records = Records::new(output);
    let mut anchors = Vec::new();
    let mut pieces = Vec::new();
    let mut spans = Vec::new();
    scan(&mut ink, frame.w, Neighbors::Eight, 45, |part, runs| {
        if !printable(part, frame.w, frame.h) {
            return Some(());
        }
        let owned = reading.instance.overlap_runs(reading.frame, runs);
        if reading.full(part, runs, owned) {
            if word.is_none() {
                records.push(part, runs, &[])?;
            } else {
                anchors.push(part);
            }
        } else if word.is_some_and(|w| reading.inside(part, w))
            && owned as f64 <= 0.33 * part.area as f64
            && (owned >= 2 || reading.near(runs))
        {
            // Bound temporary records by the same host-provided capacity.
            if spans.len() + runs.len() > limit {
                return None;
            }
            spans.extend_from_slice(runs);
            pieces.push((part, spans.len()));
        }
        Some(())
    })?;
    if anchors.len() >= 2 {
        let mut first = 0;
        for (part, end) in pieces {
            if aligned(part, &anchors) {
                records.push(part, &spans[first..end], &[])?;
            }
            first = end;
        }
    }
    Some(records.used)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detector_support_is_the_exact_clipped_disk_at_both_glyph_radii() {
        let frame = Rect {
            x: 1,
            y: 2,
            w: 101,
            h: 83,
        };
        let bounds = Rect {
            x: 6,
            y: 4,
            w: 79,
            h: 81,
        };
        let mut source = vec![0; bounds.w * bounds.h];
        for i in (0..source.len()).step_by(133) {
            source[i] = if i.is_multiple_of(2) { 1 } else { 255 };
        }
        let field = Reading {
            frame,
            instance: Region {
                bounds,
                data: &source,
            },
        };
        let mut projected = vec![0; frame.w * frame.h];
        assert!(crate::project_mask(&source, bounds, frame, &mut projected));
        for support in [&[1, 0][..], &[2, 1, 0], SHOULDER, HALO] {
            let expected = expanded(&projected, frame.w, support.len() - 1).unwrap();
            for (i, &hit) in expected.iter().enumerate() {
                let (x, y) = (frame.x + i % frame.w, frame.y + i / frame.w);
                assert_eq!(field.instance.supports(x, y, support), hit != 0);
            }
        }
    }

    #[test]
    fn strided_page_includes_only_opaque_selected_print() {
        let width = 42;
        let height = 16;
        let stride = 51;
        let mut src = vec![255; 4 * ((height - 1) * stride + width)];
        let mut selection = vec![0; width * height];
        for (x, tone, alpha) in [(2, 171, 255), (15, 172, 255), (28, 15, 254)] {
            for j in 0..10 {
                for i in 0..10 {
                    if i >= 2 && j >= 2 && i < 8 && j < 8 {
                        continue;
                    }
                    let k = 4 * ((3 + j) * stride + x + i);
                    src[k..k + 4].copy_from_slice(&[tone, tone, tone, alpha]);
                    selection[(3 + j) * width + x + i] = 9;
                }
            }
        }
        let mut words = [0; 128];
        let len = printed_glyphs(&src, stride, width, &selection, 0, &mut words).unwrap();
        assert_eq!(len, 40);
        assert_eq!(&words[..8], &[2, 3, 10, 10, 64, 16, 64, 64]);
        selection.fill(0);
        selection[7 * width + 14] = 255;
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 0, &mut words),
            Some(0)
        );
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 6, &mut words),
            Some(len)
        );
        assert_eq!(&words[6..8], &[0, 1]);
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 6, &mut words[..len - 1]),
            None
        );
        assert_eq!(
            printed_glyphs(&src[1..], stride, width, &selection, 0, &mut words),
            None
        );
        assert_eq!(
            printed_glyphs(&src, stride, width, &selection, 65, &mut words),
            None
        );
    }

    #[test]
    fn rejects_edge_clipped_tiny_and_solid_fragments() {
        let c = Component {
            left: 1,
            top: 1,
            right: 11,
            bottom: 11,
            area: 60,
        };
        assert!(printable(c, 12, 12));
        assert!(!printable(c, 11, 12));
        assert!(!printable(Component { left: 0, ..c }, 12, 12));
        assert!(!printable(Component { area: 73, ..c }, 12, 12));
        assert!(!printable(Component { area: 9, ..c }, 12, 12));
        assert!(!printable(Component { right: 7, ..c }, 12, 12));
    }
}
