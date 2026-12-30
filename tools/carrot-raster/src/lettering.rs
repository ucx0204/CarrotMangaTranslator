//! Align a plain generated lettering layer to its guide. The only write
//! to the layer comes after the original overlap, colour and area vetoes.
use crate::{
    Component, Neighbors,
    components::{Run, scan},
    flow::{Grid, Size},
};

struct Fit {
    stroke: f64,
    ratio: f64,
    drawn: usize,
}

fn overlap(guide: &[u8], model: &[u8], w: usize) -> Option<Fit> {
    let (mut count, mut drawn, mut common, mut starts) = (0usize, 0usize, 0usize, 0usize);
    for (i, &v) in guide.iter().enumerate() {
        drawn += usize::from(model[i] >= 128);
        if v < 128 {
            continue;
        }
        count += 1;
        common += usize::from(model[i] >= 128);
        // Use the previous flat index even at the start of a new row.
        starts += usize::from(i > 0 && guide[i - 1] < 128);
        starts += usize::from(i >= w && guide[i - w] < 128);
    }
    let c = count as f64;
    let stroke = c / starts.max(1) as f64;
    if stroke < 5.5
        || (drawn as f64) < 0.6 * c
        || (common as f64) < 0.5 * c
        || (common as f64) < 0.67 * drawn as f64
        || common as f64 > 0.87 * c
    {
        return None;
    }
    Some(Fit {
        stroke,
        ratio: drawn as f64 / c,
        drawn,
    })
}

// Preserve the border while closing very short gaps. Scan only the
// four-connected negative space enclosed by the resulting contour.
fn counters(
    plane: &[u8],
    size: Size,
    stroke: f64,
    mut visit: impl FnMut(Component, &[Run]),
) -> Option<()> {
    let Size { w, h } = size;
    let mut mask: Vec<_> = plane.iter().map(|&v| u8::from(v >= 128)).collect();
    let mut scratch = mask.clone();
    let passes = ((stroke / 8.).round() as usize).min(6);
    for _ in 0..passes {
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let i = y * w + x;
                scratch[i] = mask[i] | mask[i - w] | mask[i + w] | mask[i - 1] | mask[i + 1];
            }
        }
        std::mem::swap(&mut mask, &mut scratch);
    }
    drop(scratch);
    for v in &mut mask {
        *v ^= 1;
    }
    scan(&mut mask, w, Neighbors::Four, 1, |part, runs| {
        if part.interior(w, h) {
            visit(part, runs);
        }
        Some(())
    })
}

fn lost_crossbar(
    p: Component,
    runs: &[Run],
    known: &[u8],
    guide: &[u8],
    stroke: f64,
) -> Option<bool> {
    let area = p.area as f64;
    if area < 1.5 * stroke * stroke || area > 12. * stroke * stroke {
        return None;
    }
    let mut missing = 0;
    for run in runs {
        if known[run.range()].contains(&1) {
            return None;
        }
        missing += guide[run.range()].iter().filter(|&&v| v >= 128).count();
    }
    let crossbar = area / (p.width() * p.height()) as f64 > 0.5 && missing as f64 > area / 3.;
    let span = (p.width() - 1) as f64;
    let slit = span > 4. * stroke && span > 2.5 * p.height() as f64;
    (crossbar || slit).then_some(crossbar)
}

fn region(guide: &[u8], model: &[u8], grid: &Grid, stroke: f64) -> Option<Option<Vec<f32>>> {
    let mut known = vec![0; guide.len()];
    let mut weights = vec![0.; grid.level.len()];
    let mut found = false;
    counters(guide, grid.image, stroke, |_, runs| {
        for run in runs {
            known[run.range()].fill(1);
        }
    })?;
    counters(model, grid.image, stroke, |part, runs| {
        let Some(cross) = lost_crossbar(part, runs, &known, guide, stroke) else {
            return;
        };
        let step = grid.step;
        let span = (stroke * if cross { 6. } else { 2. } / step as f64).round() as usize;
        let w = grid.level.w;
        let left = (part.left / step).saturating_sub(8);
        let right = w.min(part.right.div_ceil(step) + 8);
        let top = (part.top / step).saturating_sub(span);
        let bottom = grid.level.h.min(part.bottom.div_ceil(step) + span);
        for y in top..bottom {
            weights[y * w + left..y * w + right].fill(1.);
        }
        found = true;
    })?;
    if !found {
        return Some(None);
    }
    grid.level.blur(&mut weights, 7);
    Some(Some(weights))
}

fn ink_colour(layer: &[u8]) -> Option<[f64; 3]> {
    let mut total = [0.; 3];
    let mut n = 0;
    for &[r, g, b, a] in layer.as_chunks::<4>().0 {
        if a < 235 {
            continue;
        }
        if r.max(g).max(b) - r.min(g).min(b) > 60 {
            return None;
        }
        for (v, c) in total.iter_mut().zip([r, g, b]) {
            *v += f64::from(c);
        }
        n += 1;
    }
    (n > 0).then(|| total.map(|v| v / n as f64))
}

fn rebalance(warped: &mut [u8], model: &[u8], grid: &Grid, weights: &[f32], ratio: f64) -> f64 {
    let size = grid.image;
    let w = size.w;
    let trim = ((1. - ratio) * 1.9).clamp(0., 0.8);
    let mut lighter = warped.to_vec();
    for i in w..warped.len() - w {
        let v = warped[i]
            .min(warped[i - 1])
            .min(warped[i + 1])
            .min(warped[i - w])
            .min(warped[i + w]);
        lighter[i] = (f64::from(warped[i]) * (1. - trim) + f64::from(v) * trim).round() as u8;
    }
    let mut changed = 0usize;
    for y in 0..size.h {
        let v = grid.coordinate(y);
        for x in 0..w {
            let i = y * w + x;
            let weight = grid.level.sample(weights, grid.coordinate(x), v);
            let f = ((weight - 0.1) / 0.8).clamp(0., 1.);
            let opacity = f64::from(lighter[i]) * f + (1. - f) * f64::from(model[i]);
            let sharp = (opacity - 127.5) * (1. + 4. * f * (1. - f)) + 127.5;
            warped[i] = sharp.clamp(0., 255.).round() as u8;
            changed += usize::from(warped[i].abs_diff(model[i]));
        }
    }
    changed as f64 / 255.
}

fn composite(layer: &mut [u8], guide: &[u8], warped: &[u8], ink: [f64; 3]) {
    for (i, p) in layer.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let before = p[3];
        let v = warped[i].min(guide[i].max(before));
        if v == before {
            continue;
        }
        if v == 0 {
            p.fill(0);
        } else if v > before {
            let share = f64::from(before) / f64::from(v);
            for (component, shade) in p[..3].iter_mut().zip(ink) {
                *component = (f64::from(*component) * share + shade * (1. - share)).round() as u8;
            }
        }
        p[3] = v;
    }
}

/// RGBA guide and generated layer. Some(false) leaves an intentionally
/// unmodified layer. None requests the original portable implementation.
pub fn align_ink(guide: &[u8], layer: &mut [u8], width: usize, contrast: f64) -> Option<bool> {
    if layer.len() != guide.len()
        || !layer.len().is_multiple_of(4)
        || !contrast.is_finite()
        || contrast <= 0.
    {
        return None;
    }
    let size = Size::from_plane(layer.len() / 4, width)?;
    let mask: Vec<_> = guide
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| (f64::from(255 - p[0]) * 255. / contrast).round() as u8)
        .collect();
    let model: Vec<_> = layer.as_chunks::<4>().0.iter().map(|p| p[3]).collect();
    let Some(fit) = overlap(&mask, &model, width) else {
        return Some(false);
    };
    let step = ((fit.stroke / 3.6).round() as usize).max(2);
    let grid = Grid::new(size, step);
    let Some(weights) = region(&mask, &model, &grid, fit.stroke)? else {
        return Some(false);
    };
    let Some(ink) = ink_colour(layer) else {
        return Some(false);
    };
    let mut warped = vec![0; size.len()];
    grid.warp(&mask, &model, &mut warped);
    if rebalance(&mut warped, &model, &grid, &weights, fit.ratio) > 0.1 * fit.drawn as f64 {
        return Some(false);
    }
    composite(layer, &mask, &warped, ink);
    Some(true)
}

// Monotonic queue of unexpired maxima. Every sample enters and leaves
// exactly once even when a large, soft outline has a long gradient.
fn max_line(
    source: &[u8],
    target: &mut [u8],
    line: (usize, usize, usize),
    r: usize,
    queue: &mut [usize],
) {
    let (start, n, stride) = line;
    let (mut head, mut end, mut entered) = (0, 0, 0);
    for x in 0..n {
        let lo = x.saturating_sub(r);
        let hi = (x + r + 1).min(n);
        while head < end && queue[head] < lo {
            head += 1;
        }
        while entered < hi {
            let value = source[start + entered * stride];
            while head < end && source[start + queue[end - 1] * stride] <= value {
                end -= 1;
            }
            queue[end] = entered;
            end += 1;
            entered += 1;
        }
        target[start + x * stride] = source[start + queue[head] * stride];
    }
}

/// Separable soft alpha expansion with clipped edges. Unlike binary
/// dilation it preserves the opacity of every antialiased contour.
pub fn grow_alpha(source: &[u8], width: usize, radius: usize, target: &mut [u8]) -> bool {
    if width == 0
        || width > 65535
        || source.is_empty()
        || source.len() != target.len()
        || !source.len().is_multiple_of(width)
        || source.len() / width > 65535
        || radius > 65535
    {
        return false;
    }
    let Some(mut temp) = crate::components::plane(source.len()) else {
        return false;
    };
    let h = source.len() / width;
    let mut queue = vec![0; width.max(h)];
    for y in 0..h {
        max_line(source, &mut temp, (y * width, width, 1), radius, &mut queue);
    }
    for x in 0..width {
        max_line(&temp, target, (x, h, width), radius, &mut queue);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opacity_matches_clipped_maxima_on_thin_and_wide_planes() {
        for w in [1, 2, 5, 13] {
            let h = 9;
            let a: Vec<_> = (0..w * h).map(|p| ((p * 37 + 83) % 183) as u8).collect();
            let mut b = vec![0; a.len()];
            for r in [0, 1, 4, 14] {
                assert!(grow_alpha(&a, w, r, &mut b));
                for (i, &actual) in b.iter().enumerate() {
                    let expected = (0..a.len())
                        .filter(|&p| (p % w).abs_diff(i % w) <= r && (p / w).abs_diff(i / w) <= r)
                        .map(|p| a[p])
                        .max()
                        .unwrap();
                    assert_eq!(actual, expected);
                }
            }
        }
    }
    #[test]
    fn veto_does_not_touch_model_image() {
        let mut layer = vec![255; 4 * 200 * 80];
        let guide = layer.clone();
        assert_eq!(align_ink(&guide, &mut layer, 200, 240.), Some(false));
        assert_eq!(align_ink(&guide, &mut layer, 200, 0.), None);
        assert_eq!(align_ink(&guide, &mut layer, 201, 240.), None);
        assert_eq!(layer, guide);
    }
    #[test]
    fn crossbar_requires_a_new_aperture() {
        let w = 120;
        let mut model = vec![0; w * w];
        for y in 20..100 {
            for x in 20..100 {
                if !(40..80).contains(&x) || !(35..85).contains(&y) {
                    model[y * w + x] = 255;
                }
            }
        }
        let grid = Grid::new(Size { w, h: w }, 4);
        assert!(region(&model, &model, &grid, 15.).unwrap().is_none());
        let mut guide = model.clone();
        for y in 20..100 {
            guide[y * w + 45..y * w + 75].fill(0);
        }
        for y in 44..76 {
            guide[y * w + 40..y * w + 80].fill(255);
        }
        assert!(region(&guide, &model, &grid, 15.).unwrap().is_some());
    }
}
