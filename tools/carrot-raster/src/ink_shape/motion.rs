//! Read the disappearing ink and place both versions of the moving pen
//! from the same point field. Only the final beat boxes leave Rust.
use crate::{
    Rect,
    rgba::Pair,
    sound_field::{Field, pen},
    sound_points::{bounds, frames},
};

type Point = [f64; 2];
type Beat = [f64; 4];

/// A detached closing mark can make an otherwise thin dash look too tall.
/// Require a continuous core before reserving space for punctuation.
fn terminal(
    [w, h]: Point,
    points: &[Point],
    count: usize,
    bar: Beat,
    punctuation: bool,
) -> Option<Beat> {
    let [x, y, width, height] = bar;
    if count < 2 || w < h * 1.8 || width < w / count as f64 * 0.82 || x < w * 0.42 {
        return None;
    }
    let thin = (h * 0.15).min(width * 0.17);
    if height <= thin {
        return Some(bar);
    }
    if !punctuation || height > h * 0.36 {
        return None;
    }
    let clipped: Vec<_> = points
        .iter()
        .copied()
        .filter(|&[a, b]| a >= x && a <= x + width && b >= y && b <= y + height)
        .collect();
    if clipped.len() < 48 {
        return None;
    }
    let [_, top, span, depth] = bounds(&clipped, 0.115);
    if depth > thin || span < width * 0.55 {
        return None;
    }
    let margin = (depth * 0.35).max(1.);
    let mut bins = [0u16; 12];
    for [a, b] in clipped {
        if b >= top - margin && b <= top + depth + margin {
            let i = (((a - x) * 12. / width) as usize).min(11);
            bins[i] = bins[i].wrapping_add(1);
        }
    }
    (bins.iter().filter(|&&v| v >= 2).count() >= 11).then_some([x, top, width, depth])
}

/// A sustained vowel occupies the trailing dash but takes its height
/// from the preceding beats. Preserve the horizontal trim and order.
fn sustained(
    span: Point,
    points: &[Point],
    beats: &[Beat],
    punctuation: bool,
) -> Option<Vec<Beat>> {
    let [x, y, width, depth] = terminal(span, points, beats.len(), *beats.last()?, punctuation)?;
    let n = beats.len() - 1 - usize::from(punctuation);
    if n == 0 {
        return None;
    }
    let body: Vec<_> = points
        .iter()
        .copied()
        .filter(|p| p[0] < x - width * 0.09)
        .collect();
    if body.len() < 22 * n {
        return None;
    }
    let mut run = frames(&body, span, n, false)?;
    let [_, top, _, height] = bounds(&body, 0.035);
    let cy = y + depth / 2.;
    if cy < top || cy > top + height || height < depth * 3. {
        return None;
    }
    let center = (top + height / 2. + cy) / 2.;
    let h = height * 0.8;
    run.push([
        x,
        center - h / 2.,
        if punctuation { width * 0.66 } else { width },
        h,
    ]);
    if punctuation {
        run.push([x + width * 0.83, center - h * 0.42, width * 0.17, h * 0.78]);
    }
    Some(run)
}

/// Status 0 rejects the field. Status 1 retains the pen measurements for
/// the outlined vertical recovery; larger values also include the beats.
pub fn layout(
    width: usize,
    src: &[u8],
    clean: &[u8],
    args: &[u32],
    stats: &mut [f64],
    out: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(width, src, clean)?;
    let frame = Rect::read(args)?;
    let &[_, _, _, _, vertical, count, mark] = args else {
        return None;
    };
    let count = count as usize;
    if !frame.inside(width, pair.art.height)
        || !(1..=5).contains(&count)
        || vertical > 1
        || mark > 1
        || stats.len() != 4
        || out.len() != count * 4
    {
        return None;
    }
    let Some(field) = Field::sample(&pair, frame) else {
        return Some(0);
    };
    if field.density > 0.34 {
        return Some(0);
    }
    let [weight, uniformity, outlined] = pen(&pair, frame)?;
    stats.copy_from_slice(&[field.density, weight, uniformity, outlined]);
    if field.density < 0.017 {
        return Some(1);
    }
    let span = [width as f64, pair.art.height as f64];
    let Some(mut beats) = frames(&field.points, span, count, vertical != 0) else {
        return Some(1);
    };
    if vertical == 0
        && let Some(run) = sustained(span, &field.points, &beats, mark != 0)
    {
        beats = run;
    }
    out.copy_from_slice(beats.as_flattened());
    Some(1 + count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_geometry_and_partial_motion_output() {
        let src = [255; 16 * 16 * 4];
        let mut stats = [7.; 4];
        let mut boxes = [4.; 8];
        for args in [
            [1, 0, 16, 16, 0, 2, 0],
            [0, 0, 16, 16, 0, 3, 0],
            [0, 0, 16, 16, 1, 2, 2],
        ] {
            assert_eq!(layout(16, &src, &src, &args, &mut stats, &mut boxes), None);
        }
        assert_eq!(stats, [7.; 4]);
        assert_eq!(boxes, [4.; 8]);
    }
}
