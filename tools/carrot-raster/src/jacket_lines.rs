//! CPU jacket verification. Return only high-confidence line rectangles
//! to the image worker. The dense probability plane stays with ORT.

use crate::{
    Rect,
    components::{Component, MAX_PIXELS, Neighbors, Run, plane, scan},
    rgba::Image,
};

const fn levels(mean: f64, sigma: f64) -> [f32; 256] {
    let mut table = [0.; 256];
    let mut n = 0;
    while n < 256 {
        table[n] = ((n as f64 / 255. - mean) / sigma) as f32;
        n += 1;
    }
    table
}

const B: [f32; 256] = levels(0.485, 0.229);
const G: [f32; 256] = levels(0.456, 0.224);
const R: [f32; 256] = levels(0.406, 0.225);

/// Preserve the detector export's BGR order. This differs from LaMa.
pub fn normalize(width: usize, source: &[u8], planar: &mut [f32]) -> Option<usize> {
    if source.len().checked_mul(3)? == planar.len() {
        return expand(width, source, planar);
    }
    let image = Image::new(width, source)?;
    let n = image.pixels.len();
    if width > 960 || image.height > 960 || planar.len() != 3 * n {
        return None;
    }
    let (blue, rest) = planar.split_at_mut(n);
    let (green, red) = rest.split_at_mut(n);
    for (i, &[b, g, r, _]) in image.pixels.iter().enumerate() {
        blue[i] = B[b as usize];
        green[i] = G[g as usize];
        red[i] = R[r as usize];
    }
    Some(1)
}

fn interval(
    from: usize,
    to: usize,
    margin: f64,
    scale: usize,
    extent: usize,
) -> Option<(u32, u32)> {
    let low = ((from as f64 - margin) * scale as f64 / extent as f64).floor() as u32;
    let high = ((to as f64 + margin) * scale as f64 / extent as f64)
        .ceil()
        .min(scale as f64) as u32;
    (high >= low + 3).then_some((low, high - low))
}

fn bounds(c: Component, src: (usize, usize), dst: (usize, usize)) -> Option<[u32; 4]> {
    let margin = (0.7 * c.area as f64) / (c.width() + c.height()) as f64;
    let (x, w) = interval(c.left, c.right, margin, dst.0, src.0)?;
    let (y, h) = interval(c.top, c.bottom, margin, dst.1, src.1)?;
    Some([x, y, w, h])
}

fn confident(p: &[f32], area: usize, runs: &[Run]) -> bool {
    // Accepted probabilities are floats in (0.15, 1]. At most 960²
    // contribute, so the sum is exact in f64 regardless of scan order.
    let mut sum = 0.;
    for run in runs {
        for &value in &p[run.range()] {
            sum += f64::from(value);
        }
    }
    sum / area as f64 >= 0.6
}

/// Minimum area and score match the verifier. Decline unusual probability
/// values so the reference implementation retains authority over them.
pub fn lines(width: usize, probability: &[f32], size: &[u32], rects: &mut [u32]) -> Option<usize> {
    let &[w, h] = size else {
        return None;
    };
    if width == 0
        || width > 960
        || probability.is_empty()
        || !probability.len().is_multiple_of(width)
        || probability.len() > 960 * width
        || w.min(h) == 0
        || w.max(h) > 65535
    {
        return None;
    }
    let mut mask = plane(probability.len())?;
    for (active, &p) in mask.iter_mut().zip(probability) {
        if !(0.0..=1.0).contains(&p) {
            return None;
        }
        *active = u8::from(f64::from(p) > 0.15);
    }
    let dims = (width, mask.len() / width);
    let mut accepted = Vec::new();
    scan(&mut mask, width, Neighbors::Eight, 12, |c, runs| {
        if confident(probability, c.area, runs)
            && let Some(b) = bounds(c, dims, (w as usize, h as usize))
        {
            if accepted.len() >= rects.len() / 4 {
                return None;
            }
            accepted.push((std::cmp::Reverse(c.area), b));
        }
        Some(())
    })?;
    // maskComponents uses stable descending ink area, not box area.
    accepted.sort_by_key(|a| a.0);
    for (out, (_, line)) in rects.as_chunks_mut::<4>().0.iter_mut().zip(&accepted) {
        *out = *line;
    }
    Some(accepted.len())
}

fn boxes(words: &[u32], page: Rect) -> Option<Vec<Rect>> {
    if !words.len().is_multiple_of(4) || words.len() > 4 * 2048 {
        return None;
    }
    words
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| {
            let b = Rect::read(chunk)?;
            b.inside(page.w, page.h).then_some(b)
        })
        .collect()
}

fn matches(a: Rect, b: Rect) -> bool {
    let Some(part) = a.intersection(b) else {
        return false;
    };
    (part.w * part.h) as f64 > 0.48 * (a.w * a.h).min(b.w * b.h) as f64
}

fn selected(mask: &[u8], page: Rect, line: Rect) -> bool {
    let target = 0.48 * line.w as f64 * line.h as f64;
    let mut selected = 0;
    for y in line.rows() {
        selected += mask[page.row(y, line)].iter().filter(|&&v| v != 0).count();
        if selected as f64 >= target {
            return true;
        }
    }
    false
}

/// Verify agreement with both the original line and the user selection.
pub fn surviving(
    width: usize,
    original: &[u32],
    edited: &[u32],
    stencil: &[u8],
    residual: &mut [u8],
) -> Option<usize> {
    if width == 0
        || stencil.is_empty()
        || stencil.len() > MAX_PIXELS
        || !stencil.len().is_multiple_of(width)
        || residual.len() != stencil.len()
    {
        return None;
    }
    let page = Rect {
        x: 0,
        y: 0,
        w: width,
        h: stencil.len() / width,
    };
    let old = boxes(original, page)?;
    let new = boxes(edited, page)?;
    let mut budget = MAX_PIXELS;
    for line in &new {
        budget = budget.checked_sub(line.w * line.h)?;
    }
    residual.fill(0);
    for line in new {
        if old.iter().any(|&p| matches(p, line)) && selected(stencil, page, line) {
            let pad = (0.14 * line.w.min(line.h) as f64).round().clamp(2., 8.) as usize;
            let left = line.x.saturating_sub(pad);
            let right = (line.x + line.w + pad).min(width);
            for y in line.y.saturating_sub(pad)..(line.y + line.h + pad).min(page.h) {
                residual[y * width + left..y * width + right].fill(1);
            }
        }
    }
    Some(1)
}

/// Model input ignores alpha. Use a single plane only when every BGR
/// triplet, including antialiased edges and the last pixel, is neutral.
pub fn gray(width: usize, source: &[u8], out: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, source)?;
    if image.pixels.len() > 1 << 20 || image.pixels.len() != out.len() {
        return None;
    }
    let mut chroma = 0;
    for (&[b, g, r, _], dst) in image.pixels.iter().zip(out) {
        chroma |= (r ^ g) | (b ^ g);
        *dst = g;
    }
    Some(usize::from(chroma == 0))
}

fn expand(width: usize, gray: &[u8], planar: &mut [f32]) -> Option<usize> {
    let n = gray.len();
    if width == 0 || width > 960 || n == 0 || !n.is_multiple_of(width) || n > 960 * width {
        return None;
    }
    let (blue, rest) = planar.split_at_mut(n);
    let (green, red) = rest.split_at_mut(n);
    for (i, &v) in gray.iter().enumerate() {
        blue[i] = B[v as usize];
        green[i] = G[v as usize];
        red[i] = R[v as usize];
    }
    Some(1)
}
