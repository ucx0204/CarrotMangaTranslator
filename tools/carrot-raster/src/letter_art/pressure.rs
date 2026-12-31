//! Fractional changes to serif and display weights. Verify the proposed
//! alpha at all three thresholds before writing any pixels into a glyph.
use crate::{Rect, components::plane, ocr::shape, rgba::Image, sound_contour::rows::interiors};

struct Pressure {
    depths: [f64; 2],
    edge: f64,
    step: usize,
    grow: bool,
}

impl Pressure {
    fn uniform(depth: f64, step: usize, grow: bool) -> Self {
        Self {
            depths: [depth; 2],
            edge: 0.,
            step,
            grow,
        }
    }

    fn read(w: usize, settings: &[f64]) -> Option<Self> {
        let &[a, b, edge, grow, step] = settings else {
            return None;
        };
        if ![a, b].iter().all(|v| (0.0..=32.0).contains(v))
            || !edge.is_finite()
            || !matches!(grow, 0. | 1.)
            || (step != 1. && step != w as f64)
        {
            return None;
        }
        Some(Self {
            depths: [a, b],
            edge,
            step: step as usize,
            grow: grow != 0.,
        })
    }

    fn apply(&self, src: &[u8], w: usize, dst: &mut [u8]) {
        dst.copy_from_slice(src);
        let margin = self.depths[0].max(self.depths[1]).ceil() as usize + 1;
        let h = src.len() / w;
        if h <= 2 * margin {
            return;
        }
        let select = if self.grow { u8::max } else { u8::min };
        let full = if self.grow { 255 } else { 0 };
        for y in margin..h - margin {
            let start = y * w;
            for (x, out) in dst[start..start + w].iter_mut().enumerate() {
                let mut a = *out;
                if a == full {
                    continue;
                }
                let depth = self.depths[usize::from(x as f64 >= self.edge)];
                let n = depth as usize;
                if self.step == 1 && (x <= n || x + n + 1 >= w) {
                    continue;
                }
                let i = start + x;
                let pair = |k| select(src[i - k * self.step], src[i + k * self.step]);
                for k in 1..=n {
                    a = select(a, pair(k));
                }
                let b = select(a, pair(n + 1));
                let mix = depth - n as f64;
                *out = (f64::from(a) + (f64::from(b) - f64::from(a)) * mix).round() as u8;
            }
        }
    }
}

pub fn title_spread(w: usize, src: &[u8], settings: &[f64], dst: &mut [u8]) -> Option<usize> {
    shape(src.len(), w)?;
    if src.len() != dst.len() {
        return None;
    }
    Pressure::read(w, settings)?.apply(src, w, dst);
    Some(1)
}

fn intact(w: usize, before: &[u8], after: &[u8]) -> bool {
    for threshold in [90, 128, 180] {
        let left = interiors(before, w, 14, threshold);
        let right = interiors(after, w, 14, threshold);
        if left.map(|g| g.count) != right.map(|g| g.count) {
            return false;
        }
    }
    true
}

pub fn title_integrity(w: usize, before: &[u8], after: &[u8]) -> Option<usize> {
    shape(before.len(), w)?;
    if before.len() != after.len() {
        return None;
    }
    Some(usize::from(intact(w, before, after)))
}

fn contour_length(mask: &[u8], w: usize) -> usize {
    // Retain the linear left neighbour even at the beginning of a row.
    let mut count = 0;
    for i in w..mask.len() {
        let active = mask[i] >= 128;
        count += usize::from(active != (mask[i - 1] >= 128));
        count += usize::from(active != (mask[i - w] >= 128));
    }
    count
}

pub fn ease_weight(
    w: usize,
    settings: &[f64],
    mask: &mut [u8],
    result: &mut [f64],
) -> Option<usize> {
    shape(mask.len(), w)?;
    let &[width, height, prior] = settings else {
        return None;
    };
    if result.len() != 1 || settings.iter().any(|v| !v.is_finite()) || width <= 0. || height <= 0. {
        return None;
    }
    let mass = mask.iter().fold(0., |sum, &v| sum + f64::from(v) / 255.);
    let fill = mass / (width * height);
    if !(0.42..=0.8).contains(&fill) {
        return Some(0);
    }
    let stroke = 2. * mass / contour_length(mask, w).max(1) as f64;
    if stroke < 10.
        || stroke > height * 0.25
        || (prior != 0. && (stroke - prior).abs() > prior * 0.25)
    {
        return Some(0);
    }
    let inset = (stroke * 0.11).min(4.);
    let mut first = plane(mask.len())?;
    let mut next = plane(mask.len())?;
    Pressure::uniform(inset, 1, false).apply(mask, w, &mut first);
    Pressure::uniform(inset, w, false).apply(&first, w, &mut next);
    if !intact(w, mask, &next) {
        return Some(0);
    }
    mask.copy_from_slice(&next);
    result[0] = stroke;
    Some(1)
}

pub fn title_crossbars(
    w: usize,
    box_words: &[u32],
    settings: &[f64],
    sheet: &mut [u8],
) -> Option<usize> {
    const PAD: usize = 4;
    let image = Image::new(w, sheet)?;
    let cell = Rect::read(box_words)?;
    let &[bar, side] = settings else { return None };
    if !cell.inside(w, image.height)
        || box_words.len() != 4
        || !(0.0..=1.35).contains(&bar)
        || !(0.0..=0.95).contains(&side)
    {
        return None;
    }
    let stride = cell.w + 2 * PAD;
    let n = stride * (cell.h + 2 * PAD);
    shape(n, stride)?;
    let mut old = plane(n)?;
    for (offset, y) in cell.rows().enumerate() {
        let start = (offset + PAD) * stride + PAD;
        let src = y * w + cell.x;
        for (dst, pixel) in old[start..start + cell.w]
            .iter_mut()
            .zip(&image.pixels[src..])
        {
            *dst = pixel[3];
        }
    }
    let mut narrowed = plane(n)?;
    let mut next = plane(n)?;
    Pressure::uniform(bar, stride, false).apply(&old, stride, &mut narrowed);
    Pressure::uniform(side, 1, true).apply(&narrowed, stride, &mut next);
    // Growth beyond the original glyph cannot be exported. Verify only
    // the clipped mask so a neighbouring letter cannot hide a break.
    for row in next.chunks_exact_mut(stride) {
        row[..PAD].fill(0);
        row[stride - PAD..].fill(0);
    }
    if !intact(stride, &old, &next) {
        return Some(0);
    }
    let pixels = sheet.as_chunks_mut::<4>().0;
    for (offset, y) in cell.rows().enumerate() {
        let start = (offset + PAD) * stride + PAD;
        let dest = y * w + cell.x;
        for (p, &v) in pixels[dest..dest + cell.w].iter_mut().zip(&next[start..]) {
            p[3] = v;
        }
    }
    Some(1)
}
