//! Estimate the geometry and colors of an original title or sound
//! effect. Width, contrast and angle are computed from the same pixels.
use crate::{
    Neighbors, Rect,
    components::{plane, scan},
    lettering::grow_alpha,
    rgba::{Channels, Image, Rgb, bin, percentile, spread, tone},
    windows::mask_bounds,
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

fn baseline(mask: &[u8], width: usize, angles: &[[f64; 2]]) -> [f64; 3] {
    let spans = mask
        .chunks_exact(width)
        .enumerate()
        .filter_map(|(y, row)| {
            let x0 = row.iter().position(|&a| a != 0)?;
            let x1 = row.iter().rposition(|&a| a != 0)?;
            Some((y as f64, x0 as f64, x1 as f64))
        })
        .collect::<Vec<_>>();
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
    result
}

fn initial(img: Image, angles: &[[f64; 2]], mask: &mut [u8]) -> Option<Style> {
    let (paper, noise) = img.background();
    let mut diff = [0; 256];
    for (v, p) in mask.iter_mut().zip(img.pixels) {
        *v = spread(p, paper);
        diff[*v as usize] += 1;
    }
    let cutoff = 24f64
        .max(f64::from(noise) + 7.)
        .max(0.32 * f64::from(percentile(&diff, 0.99)));
    let mut bins = [0u32; 4096];
    // The source Map breaks ties by first appearance, which is different
    // from the peak accent that wins by reaching the final count first.
    let mut order = Vec::new();
    let (mut count, mut bright) = (0, 0);
    for (v, p) in mask.iter_mut().zip(img.pixels) {
        if f64::from(*v) <= cutoff {
            *v = 0;
            continue;
        }
        *v = 255;
        let index = bin(p);
        if bins[index] == 0 {
            order.push(index);
        }
        bins[index] += 1;
        count += 1;
        bright += usize::from(p[0].min(p[1]).min(p[2]) > 230);
    }
    let n = mask.len() as f64;
    let clear = count as f64 > 20f64.max(n * 0.003) && (count as f64) < n * 0.68;
    let area = if clear {
        mask_bounds(mask, img.width, img.full())??
    } else {
        img.full()
    };
    let axes = if clear {
        baseline(mask, img.width, angles)
    } else {
        [0., img.width as f64, img.height as f64]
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
fn depth(mask: &[u8], w: usize) -> Vec<u16> {
    let h = mask.len() / w;
    let mut d = vec![0u16; mask.len()];
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            if mask[i] != 0 {
                d[i] = (d[i - w].min(d[i - 1]) + 3).min(d[i - w - 1].min(d[i - w + 1]) + 4);
            }
        }
    }
    for y in (1..h - 1).rev() {
        for x in (1..w - 1).rev() {
            let i = y * w + x;
            if d[i] != 0 {
                d[i] = d[i]
                    .min(d[i + w].min(d[i + 1]) + 3)
                    .min(d[i + w + 1].min(d[i + w - 1]) + 4);
            }
        }
    }
    d
}

fn stroke_core(mask: &[u8], w: usize, core: &mut [u8]) -> Option<usize> {
    let d = depth(mask, w);
    let mut heights = [0; 256];
    for &v in &d {
        if v != 0 {
            heights[usize::from(v.min(255))] += 1;
        }
    }
    let start = (0.55 * f64::from(percentile(&heights, 0.95)) / 3.)
        .round()
        .clamp(1., 9.) as usize;
    let size = mask.len() as f64;
    for r in (1..=start).rev() {
        let mut n = 0;
        for (v, &depth) in core.iter_mut().zip(&d) {
            *v = if depth as usize > 3 * r { 255 } else { 0 };
            n += usize::from(*v != 0);
        }
        if n as f64 > size * 0.01 {
            return ((n as f64) <= size * 0.55).then_some(r);
        }
    }
    None
}

fn clean(core: &mut [u8], w: usize) -> Option<()> {
    let mut work = core.to_vec();
    let mut largest = 0;
    scan(&mut work, w, Neighbors::Eight, 1, |part, _| {
        largest = largest.max(part.area);
        Some(())
    })?;
    let minimum = 8f64.max(largest as f64 * 0.025).ceil() as usize;
    work.copy_from_slice(core);
    core.fill(0);
    scan(&mut work, w, Neighbors::Eight, minimum, |_, runs| {
        for run in runs {
            core[run.range()].fill(255);
        }
        Some(())
    })
}

fn silhouette(img: Image, core: &[u8], radius: usize) -> Option<Rect> {
    let r = mask_bounds(core, img.width, img.full())??;
    let x = r.x.saturating_sub(radius);
    let y = r.y.saturating_sub(radius);
    Some(Rect {
        x,
        y,
        w: (r.x + r.w + radius).min(img.width) - x,
        h: (r.y + r.h + radius).min(img.height) - y,
    })
}

fn exterior(img: Image, core: &[u8], mask: &[u8], radius: usize) -> Option<(f64, f64, f64)> {
    let mut ring = plane(mask.len())?;
    let extra = (0.01 * img.width.min(img.height) as f64).round().max(3.) as usize;
    grow_alpha(core, img.width, radius + extra, &mut ring).then_some(())?;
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

fn refine(img: Image, angles: &[[f64; 2]], mask: &mut [u8], style: &mut Style) -> Option<()> {
    let accent = accent(img);
    let dark = style.paper.iter().all(|&v| v <= 118);
    let color = accent.unwrap_or(if dark { [252; 3] } else { [5; 3] });
    let limit = if accent.is_some() { 38 } else { 78 };
    for (m, p) in mask.iter_mut().zip(img.pixels) {
        *m = if spread(p, color) < limit { 255 } else { 0 };
    }
    let mut core = plane(mask.len())?;
    let Some(radius) = stroke_core(mask, img.width, &mut core) else {
        return Some(());
    };
    clean(&mut core, img.width)?;
    let mut colors = Channels::default();
    for (&value, p) in core.iter().zip(img.pixels) {
        if value >= 127 {
            colors.add(p);
        }
    }
    let (light, black, n) = exterior(img, &core, mask, radius)?;
    let white = !dark
        && accent.is_none()
        && light > 0.33 * n
        && (style.noise > 18 || style.paper.iter().any(|&v| v < 224));
    style.body = colors.median();
    style.area = silhouette(img, &core, radius)?;
    style.axes = baseline(&core, img.width, angles);
    style.clear = true;
    style.chroma = white;
    style.invert = accent.is_none() && dark;
    style.outline = if white {
        Some([255; 3])
    } else if accent.is_some() && black > 0.21 * n {
        Some([28, 22, 42])
    } else {
        None
    };
    if style.outline.is_some() {
        style.stroke = (0.01 * img.width.min(img.height) as f64).round().max(2.) as usize;
    }
    Some(())
}

pub fn measure(width: usize, src: &[u8], axes: &[f64], out: &mut [f64]) -> Option<usize> {
    let img = Image::new(width, src)?;
    if axes.len() != 162 || out.len() != 22 || axes.iter().any(|v| !v.is_finite() || v.abs() > 1.) {
        return None;
    }
    let angles = axes.as_chunks::<2>().0;
    let mut mask = plane(img.pixels.len())?;
    let mut style = initial(img, angles, &mut mask)?;
    refine(img, angles, &mut mask, &mut style)?;
    style.write(out);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chamfer_keeps_zero_edges_and_diagonal_taps() {
        let mut data = [255; 81];
        data[3 * 9 + 3] = 0;
        let result = depth(&data, 9);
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
        clean(&mut core, 64).unwrap();
        assert_eq!(core[128 + 46], 0);
        assert_eq!(core[128 + 2], 255);
    }
}
