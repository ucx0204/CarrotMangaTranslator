//! Find printed sound effects and project their screen before passing
//! measurements to the host's frequency solver. Only components with
//! sufficient texture need a pixel list or a retained projection.
use crate::{
    Neighbors,
    components::{plane, scan},
    rgba::Image,
    screen_sample::{narrow_mask, sample_runs},
};

/// Each accepted record contains the ordinary eight island fields, six
/// tone measurements and two diagonal projections of length width+height.
/// The host discards scratch and uses the individual stages on overflow.
pub fn candidates(
    width: usize,
    src: &[u8],
    indices: &mut [u32],
    records: &mut [f64],
) -> Option<usize> {
    let image = Image::new(width, src)?;
    let height = image.height;
    let span = width + height;
    let stride = 14 + 2 * span;
    if indices.is_empty() || records.is_empty() || !records.len().is_multiple_of(stride) {
        return None;
    }
    let mut work = plane(image.pixels.len())?;
    if narrow_mask(width, src, &mut work)? == 0 {
        return Some(0);
    }
    let minimum = 100.max((work.len() as f64 * 0.004).ceil() as usize);
    let fits = |n: usize, limit: usize| {
        (n as f64) >= limit as f64 * 0.12 && (n as f64) <= limit as f64 * 0.89
    };
    let mut count = 0;
    let mut cursor = 0;
    scan(&mut work, width, Neighbors::Four, minimum, |part, runs| {
        if !part.interior(width, height)
            || !fits(part.width(), width)
            || !fits(part.height(), height)
        {
            return Some(());
        }
        let row = records.get_mut(count * stride..(count + 1) * stride)?;
        let rect = part.rect();
        let (box_data, rest) = row.split_at_mut(8);
        let (levels, axes) = rest.split_at_mut(6);
        let (a, b) = axes.split_at_mut(span);
        if sample_runs(image, part, runs, a, b, levels)? == 0 {
            return Some(());
        }
        let points = indices.get_mut(cursor..cursor + part.area)?;
        // Only the row extrema and set membership consume these indices.
        // The public island stage retains its breadth-first sample order.
        let mut offset = 0;
        let (mut sx, mut sy) = (0u64, 0u64);
        for run in runs {
            let range = run.range();
            let len = range.len();
            let x = range.start % width;
            sx += (2 * x + len - 1) as u64 * len as u64 / 2;
            sy += (range.start / width) as u64 * len as u64;
            for (p, i) in points[offset..offset + len].iter_mut().zip(range) {
                *p = i as u32;
            }
            offset += len;
        }
        box_data.copy_from_slice(&[
            rect.x as f64,
            rect.y as f64,
            rect.w as f64,
            rect.h as f64,
            sx as f64 / part.area as f64,
            sy as f64 / part.area as f64,
            cursor as f64,
            part.area as f64,
        ]);
        cursor += part.area;
        count += 1;
        Some(())
    })?;
    Some(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen_sample::sample;

    #[test]
    fn emits_only_textured_interiors_with_the_individual_stage_projections() {
        let (w, h) = (128, 112);
        let mut src = vec![255; w * h * 4];
        let mut expected = Vec::new();
        for y in 11..99 {
            for x in 12..91 {
                if x % 3 == 1 && y % 3 == 1 {
                    continue;
                }
                let i = y * w + x;
                src[4 * i..4 * i + 3].fill(25);
                expected.push(i as u32);
            }
            for x in 98..125 {
                let i = y * w + x;
                src[4 * i..4 * i + 3].fill(8);
            }
        }
        let mut records = vec![0.; 2 * (14 + 2 * (w + h))];
        let mut points = vec![0; w * h];
        assert_eq!(candidates(w, &src, &mut points, &mut records), Some(1));
        let size = records[7] as usize;
        points[..size].sort_unstable();
        assert_eq!(points[..size], expected);
        let mut values = vec![0.; 2 * (w + h) + 6];
        let (levels, axes) = values.split_at_mut(6);
        let (a, b) = axes.split_at_mut(w + h);
        assert_eq!(
            sample(w, &src, &[12, 11, 79, 88], &expected, a, b, levels),
            Some(1)
        );
        assert_eq!(records[8..8 + values.len()], values);
        assert_eq!(
            candidates(w, &src, &mut points[..size - 1], &mut records),
            None
        );
        assert_eq!(candidates(w, &src, &mut points, &mut records[1..]), None);
    }
}
