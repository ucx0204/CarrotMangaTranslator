//! Estimate the geometry and colors of an original title or sound
//! effect. Width, contrast and angle are computed from the same pixels.
use crate::{
    Neighbors, Rect,
    components::{plane, scan},
    patch::dilate_square,
    rgba::{Channels, Histogram, Image, Rgb, bin, percentile, spread, tone},
};

struct Style {
    paper: Rgb,
    noise: u8,
    coverage: f64,
    clear: bool,
    invert: bool,
    chroma: bool,
    area: Rect,
    axes: [f64; 3],
    body: Rgb,
    outline: Option<Rgb>,
    stroke: usize,
}

impl Style {
    fn write(&self, out: &mut [f64]) {
        let area = self.area;
        out[..3].copy_from_slice(&self.paper.map(f64::from));
        out[3] = f64::from(self.noise);
        out[4] = self.coverage;
        out[5..8].copy_from_slice(
            &[self.clear, self.invert, self.chroma].map(|v| f64::from(u8::from(v))),
        );
        out[8..12].copy_from_slice(&[area.x, area.y, area.w, area.h].map(|n| n as f64));
        out[12..15].copy_from_slice(&self.axes);
        out[15..18].copy_from_slice(&self.body.map(f64::from));
        out[18..21].copy_from_slice(&self.outline.map_or([-1.; 3], |v| v.map(f64::from)));
        out[21] = self.stroke as f64;
    }
}

// The rotated baseline and the unrotated bounds share the same set of
// row endpoints. Don't scan the complete mask a second time for bounds.
fn baseline(mask: &[u8], width: usize, angles: &[[f64; 2]]) -> Option<(Rect, [f64; 3])> {
    let (mut left, mut right) = (width, 0);
    let spans = mask
        .chunks_exact(width)
        .enumerate()
        .filter_map(|(y, row)| {
            let x0 = row.iter().position(|&a| a != 0)?;
            let x1 = row.iter().rposition(|&a| a != 0)?;
            left = left.min(x0);
            right = right.max(x1 + 1);
            Some((y as f64, x0 as f64, x1 as f64))
        })
        .collect::<Vec<_>>();
    let y = spans.first()?.0 as usize;
    let bounds = Rect {
        x: left,
        y,
        w: right - left,
        h: spans.last()?.0 as usize + 1 - y,
    };
    let mut best = f64::INFINITY;
    let mut result = [0., width as f64, (mask.len() / width) as f64];
    for (i, &[c, s]) in angles.iter().enumerate() {
        let degrees = i as f64 - 40.;
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for &(row, x0, x1) in &spans {
            min_x = min_x.min(c * x0 - s * row);
            max_x = max_x.max(c * x1 - s * row);
            min_y = min_y.min(c * row + s * if s >= 0. { x0 } else { x1 });
            max_y = max_y.max(c * row + s * if s >= 0. { x1 } else { x0 });
        }
        let rx = max_x - min_x + 1.;
        let ry = max_y - min_y + 1.;
        let score = rx * ry * (1. + 0.0015 * degrees.abs());
        if score < best {
            best = score;
            result = [degrees, rx, ry];
        }
    }
    Some((bounds, result))
}

struct Contrast {
    paper: Rgb,
    noise: u8,
    cutoff: u8,
    count: usize,
}

fn contrast(img: Image) -> Contrast {
    let (paper, noise) = img.background();
    let mut diff = [0; 256];
    for p in img.pixels {
        diff[spread(p, paper) as usize] += 1;
    }
    // A level is counted only when it exceeds the real-valued cutoff.
    // The histogram already has the exact number of such pixels.
    let cutoff = 24f64
        .max(f64::from(noise) + 7.)
        .max(0.32 * f64::from(percentile(&diff, 0.99))) as u8;
    let count = diff[usize::from(cutoff) + 1..].iter().sum::<u32>() as usize;
    Contrast {
        paper,
        noise,
        cutoff,
        count,
    }
}

// Refinement replaces every field except paper, noise and coverage.
// Only measure the original colour peak and baseline on the fallback.
fn unrefined(img: Image, angles: &[[f64; 2]], mask: &mut [u8], stats: Contrast) -> Option<Style> {
    let Contrast {
        paper,
        noise,
        cutoff,
        count,
    } = stats;
    let mut bins = [0u32; 4096];
    // The source Map breaks ties by first appearance, which is different
    // from the peak accent that wins by reaching the final count first.
    let mut order = Vec::new();
    let mut bright = 0;
    for (v, p) in mask.iter_mut().zip(img.pixels) {
        if spread(p, paper) <= cutoff {
            *v = 0;
            continue;
        }
        *v = 255;
        let index = bin(p);
        if bins[index] == 0 {
            order.push(index);
        }
        bins[index] += 1;
        bright += usize::from(p[0].min(p[1]).min(p[2]) > 230);
    }
    let n = mask.len() as f64;
    let clear = count as f64 > 20f64.max(n * 0.003) && (count as f64) < n * 0.68;
    let (area, axes) = if clear {
        baseline(mask, img.width, angles)?
    } else {
        (img.full(), [0., img.width as f64, img.height as f64])
    };
    let top = order
        .into_iter()
        .rev()
        .max_by_key(|&k| bins[k])
        .unwrap_or(0);
    let body = tone(top);
    let invert = paper.iter().all(|&c| c < 114) && body.iter().all(|&c| c > 132);
    let chroma = !invert && bright as f64 > count as f64 * 0.04;
    Some(Style {
        paper,
        noise,
        coverage: count as f64 / n,
        clear,
        invert,
        chroma,
        area,
        axes,
        body,
        outline: None,
        stroke: 0,
    })
}

fn accent(img: Image) -> Option<Rgb> {
    let mut bins = [0u32; 4096];
    let (mut best, mut top) = (0, 0);
    let (w, h) = (img.width as f64, img.height as f64);
    for y in (h * 0.05).ceil() as usize..(h * 0.95).ceil() as usize {
        for x in (w * 0.05).ceil() as usize..(w * 0.95).ceil() as usize {
            let p = &img.pixels[y * img.width + x];
            if p[0].max(p[1]).max(p[2]) - p[0].min(p[1]).min(p[2]) < 85 {
                continue;
            }
            let index = bin(p);
            bins[index] += 1;
            if bins[index] > best {
                best = bins[index];
                top = index;
            }
        }
    }
    (f64::from(best) >= w * h * 0.0011).then(|| tone(top))
}

// The stroke detector has a zero border and a 3/4 chamfer metric.
// The separate opacity distance in the alignment model uses 12/17.
fn depth(mask: &[u8], w: usize) -> (Vec<u16>, Histogram) {
    let h = mask.len() / w;
    let mut d = vec![0u16; mask.len()];
    let mut heights = [0; 256];
    if w < 3 || h < 3 {
        return (d, heights);
    }
    for y in 1..h - 1 {
        let (before, after) = d.split_at_mut(y * w);
        let prev = &before[before.len() - w..];
        let row = &mut after[1..w - 1];
        let ink = &mask[y * w + 1..(y + 1) * w - 1];
        let mut left = 0;
        for ((dst, &v), edge) in row.iter_mut().zip(ink).zip(prev.windows(3)) {
            if v == 0 {
                left = 0;
            } else {
                left = (edge[1].min(left) + 3).min(edge[0].min(edge[2]) + 4);
                *dst = left;
            }
        }
    }
    for y in (1..h - 1).rev() {
        let (before, after) = d.split_at_mut((y + 1) * w);
        let row = &mut before[y * w + 1..(y + 1) * w - 1];
        let mut right = 0;
        for (dst, edge) in row.iter_mut().zip(after[..w].windows(3)).rev() {
            if *dst == 0 {
                right = 0;
            } else {
                right = (*dst)
                    .min(edge[1].min(right) + 3)
                    .min(edge[0].min(edge[2]) + 4);
                *dst = right;
                heights[usize::from(right.min(255))] += 1;
            }
        }
    }
    (d, heights)
}

fn stroke_core(mask: &[u8], w: usize, core: &mut [u8]) -> Option<usize> {
    let (d, heights) = depth(mask, w);
    let start = (0.55 * f64::from(percentile(&heights, 0.95)) / 3.)
        .round()
        .clamp(1., 9.) as usize;
    let size = mask.len() as f64;
    // Decide on the radius using the depth histogram we already have.
    // For the chosen radius, write the final mask exactly once.
    let mut area = heights[start * 3 + 1..].iter().sum::<u32>();
    for r in (1..=start).rev() {
        if f64::from(area) > size * 0.01 {
            if f64::from(area) > size * 0.55 {
                return None;
            }
            for (v, &t) in core.iter_mut().zip(&d) {
                *v = if t as usize > 3 * r { 255 } else { 0 };
            }
            return Some(r);
        }
        area += heights[3 * r - 2..=3 * r].iter().sum::<u32>();
    }
    None
}

fn clean(core: &mut [u8], w: usize, mut retain: impl FnMut(std::ops::Range<usize>)) -> Option<()> {
    let mut work = core.to_vec();
    let mut largest = 0;
    scan(&mut work, w, Neighbors::Eight, 1, |part, _| {
        largest = largest.max(part.area);
        Some(())
    })?;
    let minimum = 8f64.max(largest as f64 * 0.025).ceil() as usize;
    // scan consumed the first copy. Reuse it for the accepted strokes.
    scan(core, w, Neighbors::Eight, minimum, |_, runs| {
        for run in runs {
            work[run.range()].fill(255);
            retain(run.range());
        }
        Some(())
    })?;
    core.copy_from_slice(&work);
    Some(())
}

fn silhouette(img: Image, r: Rect, radius: usize) -> Rect {
    let x = r.x.saturating_sub(radius);
    let y = r.y.saturating_sub(radius);
    Rect {
        x,
        y,
        w: (r.x + r.w + radius).min(img.width) - x,
        h: (r.y + r.h + radius).min(img.height) - y,
    }
}

fn exterior(img: Image, core: &[u8], mask: &[u8], radius: usize) -> Option<(f64, f64, f64)> {
    let mut ring = plane(mask.len())?;
    let extra = (0.01 * img.width.min(img.height) as f64).round().max(3.) as usize;
    dilate_square(core, img.width, radius + extra, &mut ring).then_some(())?;
    let (mut light, mut black, mut n) = (0, 0, 0);
    for (i, p) in img.pixels.iter().enumerate() {
        if ring[i] == 0 || mask[i] != 0 {
            continue;
        }
        n += 1;
        light += usize::from(p[0].min(p[1]).min(p[2]) > 234);
        black += usize::from(p[0].max(p[1]).max(p[2]) < 98);
    }
    Some((light as f64, black as f64, n as f64))
}

fn estimate(img: Image, angles: &[[f64; 2]], mask: &mut [u8]) -> Option<Style> {
    let stats = contrast(img);
    let accent = accent(img);
    let dark = stats.paper.iter().all(|&v| v <= 118);
    let color = accent.unwrap_or(if dark { [252; 3] } else { [5; 3] });
    let limit = if accent.is_some() { 38 } else { 78 };
    for (m, p) in mask.iter_mut().zip(img.pixels) {
        *m = if spread(p, color) < limit { 255 } else { 0 };
    }
    let mut core = plane(mask.len())?;
    let Some(radius) = stroke_core(mask, img.width, &mut core) else {
        return unrefined(img, angles, mask, stats);
    };
    let mut colors = Channels::default();
    clean(&mut core, img.width, |run| {
        for p in &img.pixels[run] {
            colors.add(p);
        }
    })?;
    let (bounds, axes) = baseline(&core, img.width, angles)?;
    // On clean white stock, untinted print has no rim decision to make.
    // Tinted print still needs the count of adjacent black pixels.
    let test_white =
        !dark && accent.is_none() && (stats.noise > 18 || stats.paper.iter().any(|&v| v < 224));
    let (light, black, n) = if test_white || accent.is_some() {
        exterior(img, &core, mask, radius)?
    } else {
        (0., 0., 0.)
    };
    let white = test_white && light > 0.33 * n;
    let outline = if white {
        Some([255; 3])
    } else if accent.is_some() && black > 0.21 * n {
        Some([28, 22, 42])
    } else {
        None
    };
    let stroke = if outline.is_some() {
        (0.01 * img.width.min(img.height) as f64).round().max(2.) as usize
    } else {
        0
    };
    Some(Style {
        paper: stats.paper,
        noise: stats.noise,
        coverage: stats.count as f64 / mask.len() as f64,
        clear: true,
        invert: accent.is_none() && dark,
        chroma: white,
        area: silhouette(img, bounds, radius),
        axes,
        body: colors.median(),
        outline,
        stroke,
    })
}

pub fn measure(width: usize, src: &[u8], axes: &[f64], out: &mut [f64]) -> Option<usize> {
    let img = Image::new(width, src)?;
    if axes.len() != 162 || out.len() != 22 || axes.iter().any(|v| !v.is_finite() || v.abs() > 1.) {
        return None;
    }
    let angles = axes.as_chunks::<2>().0;
    let mut mask = plane(img.pixels.len())?;
    estimate(img, angles, &mut mask)?.write(out);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chamfer_keeps_zero_edges_and_diagonal_taps() {
        let mut data = [255; 81];
        data[3 * 9 + 3] = 0;
        let (result, _) = depth(&data, 9);
        assert_eq!(result[8], 0);
        assert_eq!(result[4 * 9 + 4], 4);
        assert_eq!(result[4 * 9 + 5], 7);
    }
    #[test]
    fn small_specks_are_removed_after_measuring_the_largest_component() {
        let mut core = vec![0; 64 * 48];
        for y in 1..40 {
            core[y * 64 + 1..y * 64 + 20].fill(255);
        }
        core[128 + 45..128 + 58].fill(255);
        clean(&mut core, 64, |_| {}).unwrap();
        assert_eq!(core[128 + 46], 0);
        assert_eq!(core[128 + 2], 255);
    }
}
