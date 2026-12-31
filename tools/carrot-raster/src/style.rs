//! Estimate the geometry and colors of an original title or sound
//! effect. Width, contrast and angle are computed from the same pixels.
use crate::{
    Neighbors, Rect,
    components::{plane, scan},
    patch::dilate_square,
    rgba::{Channels, Histogram, Image, Pixel, Rgb, bin, gray_block, percentile, spread, tone},
    sound_contour::rows::{binary_spans, pairing::Contour},
    sound_separation::near_gray,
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

// Both coordinates fit in the checked image width, including the end.
#[derive(Clone, Copy)]
struct Row {
    left: u16,
    right: u16,
    expands: bool,
}

impl Row {
    const EMPTY: Self = Self {
        left: u16::MAX,
        right: 0,
        expands: false,
    };

    fn add(&mut self, a: usize, b: usize) {
        self.left = self.left.min(a as u16);
        self.right = self.right.max(b as u16);
    }

    fn include(&mut self, row: Self) -> bool {
        let wider = row.left < self.left || row.right > self.right;
        self.left = self.left.min(row.left);
        self.right = self.right.max(row.right);
        wider
    }
}

// A row whose ends are both covered above and below cannot extend any
// rotated bound. Each endpoint has a more extreme neighbour in either
// vertical direction, for both signs of the sine. Allow arbitrary input
// axes by retaining every row for angles beyond a quarter turn.
fn baseline(mut rows: Vec<Row>, width: usize, angles: &[[f64; 2]]) -> Option<(Rect, [f64; 3])> {
    let height = rows.len();
    let keep_all = angles.iter().any(|[c, _]| *c < 0.);
    let mut outer = Row::EMPTY;
    for row in &mut rows {
        row.expands = outer.include(*row) || keep_all;
    }
    let mut below = Row::EMPTY;
    let mut spans = Vec::new();
    for (y, row) in rows.into_iter().enumerate().rev() {
        if row.right != 0 && (below.include(row) || row.expands) {
            spans.push((y as f64, f64::from(row.left), f64::from(row.right - 1)));
        }
    }
    spans.reverse();
    let y = spans.first()?.0 as usize;
    let bounds = Rect {
        x: outer.left as usize,
        y,
        w: (outer.right - outer.left) as usize,
        h: spans.last()?.0 as usize + 1 - y,
    };
    let mut best = f64::INFINITY;
    let mut result = [0., width as f64, height as f64];
    for (i, &[c, s]) in angles.iter().enumerate() {
        let degrees = i as f64 - 40.;
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for &(row, x0, x1) in &spans {
            let l = c * x0 - s * row;
            let r = c * x1 - s * row;
            let t = c * row + s * if s >= 0. { x0 } else { x1 };
            let b = c * row + s * if s >= 0. { x1 } else { x0 };
            if l < min_x {
                min_x = l;
            }
            if r > max_x {
                max_x = r;
            }
            if t < min_y {
                min_y = t;
            }
            if b > max_y {
                max_y = b;
            }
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

// A gray original can never have an accent. Check in blocks so a tinted
// page can leave early but the neutral check still runs in parallel.
fn grayscale(img: Image) -> bool {
    img.pixels.chunks(1024).all(gray_block)
}

// Build the foreground and contrast distribution in one pass. Independent
// histograms avoid a chain of updates to the same bin on uniform paper.
fn classify<const GRAY: bool>(
    img: Image,
    mask: &mut [u8],
    paper: Rgb,
    color: Rgb,
    limit: u8,
) -> Histogram {
    const LANES: usize = 4;
    const BLOCK: usize = 16;
    let mut bins = [[0; 256]; LANES];
    let distance = |p: &Pixel, tone: Rgb| {
        if GRAY {
            p[1].abs_diff(tone[1])
        } else {
            spread(p, tone)
        }
    };
    let bucket = |p: &Pixel| usize::from(if GRAY { p[1] } else { spread(p, paper) });
    let ink = |p: &Pixel| u8::from(distance(p, color) < limit) * 255;
    let (blocks, tail) = img.pixels.as_chunks::<BLOCK>();
    let (dest, last) = mask.as_chunks_mut::<BLOCK>();
    for (pixels, dst) in blocks.iter().zip(dest) {
        // Padding and solid fills contribute a whole block to one bin.
        // Ignore alpha, as in the individual foreground comparisons.
        let first = u32::from_le_bytes(pixels[0]);
        let diff = pixels
            .iter()
            .fold(0, |v, p| v | (first ^ u32::from_le_bytes(*p)));
        if diff & 0x00ff_ffff == 0 {
            bins[0][bucket(&pixels[0])] += BLOCK as u32;
            dst.fill(ink(&pixels[0]));
            continue;
        }
        // The RGB comparisons are independent. Compute the whole strip
        // before the indexed writes to the contrast histograms.
        if !GRAY {
            let levels = pixels.map(|p| spread(&p, paper));
            *dst = pixels.map(|p| ink(&p));
            for group in levels.as_chunks::<LANES>().0 {
                for i in 0..LANES {
                    bins[i][usize::from(group[i])] += 1;
                }
            }
            continue;
        }
        for (p, m) in pixels
            .as_chunks::<LANES>()
            .0
            .iter()
            .zip(dst.as_chunks_mut::<LANES>().0)
        {
            for i in 0..LANES {
                bins[i][bucket(&p[i])] += 1;
                m[i] = ink(&p[i]);
            }
        }
    }
    for (p, dst) in tail.iter().zip(last) {
        bins[0][bucket(p)] += 1;
        *dst = ink(p);
    }
    let mut diff = bins[0];
    for hist in &bins[1..] {
        for (n, v) in diff.iter_mut().zip(hist) {
            *n += *v;
        }
    }
    if GRAY {
        deviations(diff, paper[1])
    } else {
        diff
    }
}

fn deviations(tones: Histogram, level: u8) -> Histogram {
    let mut noise = [0u32; 256];
    for (i, n) in tones.into_iter().enumerate() {
        noise[usize::from(level.abs_diff(i as u8))] += n;
    }
    noise
}

// All three edge medians coincide on monochrome stock, and a histogram
// of the same scan gives every deviation from that common paper level.
fn gray_paper(img: Image) -> (Rgb, u8) {
    let mut tones = [0u32; 256];
    img.for_border(|pixel| tones[pixel[1] as usize] += 1);
    let level = percentile(&tones, 0.5);
    let noise = deviations(tones, level);
    ([level; 3], percentile(&noise, 0.92))
}

fn contrast(img: Image, mask: &mut [u8], accent: Option<Rgb>, gray: bool) -> Contrast {
    let (paper, noise) = if gray {
        gray_paper(img)
    } else {
        img.background()
    };
    let dark = paper.iter().all(|&v| v <= 118);
    let color = accent.unwrap_or(if dark { [252; 3] } else { [5; 3] });
    let limit = if accent.is_some() { 38 } else { 78 };
    let diff = if gray {
        classify::<true>(img, mask, paper, color, limit)
    } else {
        classify::<false>(img, mask, paper, color, limit)
    };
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
fn unrefined(img: Image, angles: &[[f64; 2]], stats: Contrast) -> Option<Style> {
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
    let mut rows = vec![Row::EMPTY; img.height];
    for (row, pixels) in rows.iter_mut().zip(img.pixels.chunks_exact(img.width)) {
        for (x, p) in pixels.iter().enumerate() {
            if spread(p, paper) <= cutoff {
                continue;
            }
            row.add(x, x + 1);
            let index = bin(p);
            if bins[index] == 0 {
                order.push(index);
            }
            bins[index] += 1;
            bright += usize::from(p[0].min(p[1]).min(p[2]) > 230);
        }
    }
    let n = img.pixels.len() as f64;
    let clear = count as f64 > 20f64.max(n * 0.003) && (count as f64) < n * 0.68;
    let (area, axes) = if clear {
        baseline(rows, img.width, angles)?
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

// The stroke detector has a zero border and a 3/4 chamfer metric. Every
// distance >=255 goes into the same histogram bin, and all later cutoffs
// are smaller. Saturate into the zeroed core instead of a second plane.
fn depth(mask: &[u8], w: usize, core: &mut [u8]) -> Histogram {
    let h = mask.len() / w;
    let mut heights = [0; 256];
    if w < 3 || h < 3 {
        return heights;
    }
    for y in 1..h - 1 {
        let (before, after) = core.split_at_mut(y * w);
        let prev = &before[before.len() - w..];
        let row = &mut after[1..w - 1];
        let ink = &mask[y * w + 1..(y + 1) * w - 1];
        binary_spans(ink, |a, b, marked| {
            if !marked {
                return;
            }
            // The edge bound keeps the accumulator at most 258. A
            // saturated value can never improve a later byte, so cap
            // only the stored distance, outside the recurrence.
            let mut left = 0u16;
            let above = prev[a..b + 2].windows(3);
            for (dst, edge) in row[a..b].iter_mut().zip(above) {
                let next = (u16::from(edge[1]) + 3).min(u16::from(edge[0].min(edge[2])) + 4);
                left = (left + 3).min(next);
                *dst = left.min(255) as u8;
            }
        });
    }
    for y in (1..h - 1).rev() {
        let (before, after) = core.split_at_mut((y + 1) * w);
        let row = &mut before[y * w + 1..(y + 1) * w - 1];
        let ink = &mask[y * w + 1..(y + 1) * w - 1];
        binary_spans(ink, |a, b, marked| {
            if !marked {
                return;
            }
            let mut right = 0u16;
            let below = after[a..b + 2].windows(3);
            for (dst, edge) in row[a..b].iter_mut().zip(below).rev() {
                let next = u16::from(*dst)
                    .min(u16::from(edge[1]) + 3)
                    .min(u16::from(edge[0].min(edge[2])) + 4);
                right = (right + 3).min(next);
                *dst = right as u8;
                heights[usize::from(right)] += 1;
            }
        });
    }
    heights
}

fn stroke_core(mask: &[u8], w: usize, core: &mut [u8]) -> Option<usize> {
    let heights = depth(mask, w, core);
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
            for v in core.iter_mut() {
                *v = if usize::from(*v) > 3 * r { 255 } else { 0 };
            }
            return Some(r);
        }
        area += heights[3 * r - 2..=3 * r].iter().sum::<u32>();
    }
    None
}

fn clean(core: &mut [u8], w: usize, mut retain: impl FnMut(std::ops::Range<usize>)) -> Option<()> {
    let cutoff = |largest: usize| 8f64.max(largest as f64 * 0.025).ceil() as usize;
    if Contour::retain_strokes(core, w, cutoff, &mut retain).is_some() {
        return Some(());
    }
    let mut work = core.to_vec();
    let mut largest = 0;
    scan(&mut work, w, Neighbors::Eight, 1, |part, _| {
        largest = largest.max(part.area);
        Some(())
    })?;
    let minimum = cutoff(largest);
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
    let gray = grayscale(img);
    let accent = if gray || img.pixels.chunks(1024).all(near_gray) {
        None
    } else {
        accent(img)
    };
    let stats = contrast(img, mask, accent, gray);
    let dark = stats.paper.iter().all(|&v| v <= 118);
    let mut core = plane(mask.len())?;
    let Some(radius) = stroke_core(mask, img.width, &mut core) else {
        return unrefined(img, angles, stats);
    };
    let mut colors = Channels::default();
    let mut rows = vec![Row::EMPTY; img.height];
    clean(&mut core, img.width, |run| {
        let y = run.start / img.width;
        rows[y].add(run.start - y * img.width, run.end - y * img.width);
        for p in &img.pixels[run] {
            colors.add(p);
        }
    })?;
    let (bounds, axes) = baseline(rows, img.width, angles)?;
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
    fn row_envelope_preserves_exact_extrema_for_both_rotation_directions() {
        let mut rows = vec![Row::EMPTY; 107];
        for (i, row) in rows.iter_mut().enumerate().take(105).skip(1) {
            if i % 7 != 0 {
                row.add(i % 23, 104 + (i * 37) % 67);
                row.add(16 + i / 4, 116 + i / 2);
            }
        }
        for angle in -65..=65 {
            let (s, c) = (angle as f64).to_radians().sin_cos();
            let (area, [_, w, h]) = baseline(rows.clone(), 190, &[[c, s]]).unwrap();
            let mut low = [f64::INFINITY; 2];
            let mut high = [f64::NEG_INFINITY; 2];
            for (i, row) in rows.iter().enumerate() {
                for x in row.left..row.right {
                    let (x, y) = (f64::from(x), i as f64);
                    for (axis, p) in [c * x - s * y, c * y + s * x].into_iter().enumerate() {
                        low[axis] = low[axis].min(p);
                        high[axis] = high[axis].max(p);
                    }
                }
            }
            assert_eq!([area.x, area.y, area.w, area.h], [0, 1, 170, 104]);
            assert_eq!([w, h], [high[0] - low[0] + 1., high[1] - low[1] + 1.]);
        }
    }

    #[test]
    fn solid_and_mixed_blocks_share_the_same_colour_thresholds() {
        let mut p = [[241, 234, 240, 255]; 67];
        p[3][3] = 0;
        p[32..48].fill([201, 82, 95, 127]);
        p[62] = [188, 82, 80, 255];
        p[66] = [19, 48, 210, 54];
        let img = Image::new(67, p.as_flattened()).unwrap();
        let mut mask = [0; 67];
        let paper = [230, 253, 251];
        let color = [150, 82, 95];
        let measured = classify::<false>(img, &mut mask, paper, color, 51);
        let mut direct = [0; 256];
        for (i, pixel) in p.iter().enumerate() {
            direct[spread(pixel, paper) as usize] += 1;
            assert_eq!(mask[i], if spread(pixel, color) < 51 { 255 } else { 0 });
        }
        assert_eq!(measured, direct);
    }
    #[test]
    fn chamfer_keeps_zero_edges_and_diagonal_taps() {
        let mut data = [255; 81];
        data[3 * 9 + 3] = 0;
        let mut result = [0; 81];
        depth(&data, 9, &mut result);
        assert_eq!(result[8], 0);
        assert_eq!(result[4 * 9 + 4], 4);
        assert_eq!(result[4 * 9 + 5], 7);
    }
    #[test]
    fn wide_strokes_saturate_only_in_the_last_histogram_bin() {
        let side = 201;
        let data = vec![255; side * side];
        let mut result = vec![0; data.len()];
        let hist = depth(&data, side, &mut result);
        assert_eq!(result[100 * side + 84], 252);
        assert_eq!(result[100 * side + 85], 255);
        assert_eq!(hist[255], 31 * 31);
        assert_eq!(hist.iter().sum::<u32>(), 199 * 199);
    }

    #[test]
    fn neutral_classification_includes_the_short_tail_and_ignores_alpha() {
        let mut pixels = vec![[203; 4]; 1027];
        pixels[1024] = [82, 82, 82, 0];
        pixels[1025] = [83, 83, 83, 30];
        let mut mask = vec![0; pixels.len()];
        let img = Image::new(13, pixels.as_flattened()).unwrap();
        assert!(grayscale(img));
        assert_eq!(gray_paper(img), img.background());
        let stats = contrast(img, &mut mask, None, true);
        assert_eq!(stats.count, 2);
        assert_eq!(mask[1024..], [255, 0, 0]);
        pixels[1026][0] += 1;
        assert!(!grayscale(Image::new(13, pixels.as_flattened()).unwrap()));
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

    #[test]
    fn diagonal_strokes_are_kept_together_in_sparse_cores() {
        let mut core = vec![0; 160 * 48];
        for i in 1..=12 {
            core[i * 160 + i] = 255;
        }
        core[172..178].fill(255);
        let mut retained = 0;
        clean(&mut core, 160, |run| retained += run.len()).unwrap();
        assert_eq!(retained, 12);
        assert_eq!(core[172], 0);
        assert_eq!(core[12 * 160 + 12], 255);
    }
}
