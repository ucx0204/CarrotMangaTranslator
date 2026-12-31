//! Construct the opaque inner rim and evaluate the colour seam before and
//! after a bounded correction. Inputs are unpremultiplied BGRA crops.
use crate::{
    edge_boundary::{interior, prepare},
    masks::distances,
    rgba::{Image, Pixel, spread},
};

fn limit(d: &[f32], requested: usize, max: usize) -> usize {
    let mut counts = [0; 25];
    for &v in d {
        if v > 0. && v <= requested as f32 {
            counts[v.ceil() as usize] += 1
        }
    }
    let mut total = 0;
    for (depth, &size) in counts.iter().enumerate().take(requested + 1) {
        total += size;
        if total > max {
            return depth.saturating_sub(1);
        }
    }
    requested
}

pub fn rim(
    w: usize,
    src: &[u8],
    decoded: &[u8],
    pixels: &[u8],
    mask: &[u8],
    config: &[u32],
    active: &mut [i32],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let n = image.pixels.len();
    let &[depth, minimum, max] = config else {
        return None;
    };
    let (depth, minimum, max) = (depth as usize, minimum as usize, max as usize);
    if n > 2_000_000
        || n != mask.len()
        || src.len() != decoded.len()
        || pixels.len() != src.len()
        || depth > 24
        || minimum > depth
        || max > 48_000
        || max == 0
        || active.len() < max.min(n)
        || w < 3
        || image.height < 3
    {
        return None;
    }
    let distance = if depth != 0 {
        let inverse: Vec<_> = mask.iter().map(|&v| u8::from(v == 0)).collect();
        Some(distances(&inverse, w)?)
    } else {
        None
    };
    let cutoff = if let Some(d) = &distance
        && minimum > 0
    {
        let k = limit(d, depth, max);
        if k < minimum {
            return Some(0);
        }
        k
    } else {
        depth
    };
    let mut count = 0;
    for y in 1..image.height - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            if mask[i] == 0 || distance.as_ref().is_some_and(|d| d[i] > cutoff as f32) {
                continue;
            }
            let a = 4 * i + 3;
            if src[a] != 255 || pixels[a] != 255 || decoded[a] != 255 || count >= max {
                return Some(0);
            }
            active[count] = i as i32;
            count += 1;
        }
    }
    Some(if count < 64 { 0 } else { count })
}

fn gap(a: &Pixel, b: &Pixel) -> u8 {
    spread(a, [b[0], b[1], b[2]])
}

struct Frame<'a> {
    original: &'a [Pixel],
    decoded: &'a [Pixel],
    mask: &'a [u8],
    offsets: [f64; 3],
    tolerance: f64,
}
impl<'a> Frame<'a> {
    fn new(
        w: usize,
        src: &'a [u8],
        decoded: &'a [u8],
        mask: &'a [u8],
        settings: &[f64],
    ) -> Option<Self> {
        let image = Image::new(w, src)?;
        let &[b, g, r, tolerance] = settings else {
            return None;
        };
        if !settings.iter().all(|v| v.is_finite())
            || decoded.len() != src.len()
            || mask.len() != image.pixels.len()
        {
            return None;
        }
        Some(Self {
            original: image.pixels,
            decoded: decoded.as_chunks::<4>().0,
            mask,
            offsets: [b, g, r],
            tolerance,
        })
    }
    fn residual(&self, i: usize) -> Option<[f64; 3]> {
        let (a, b) = (self.original[i], self.decoded[i]);
        if self.mask[i] != 0 || a[3] != 255 || b[3] != 255 {
            return None;
        }
        let mut shifts = [0.; 3];
        for c in 0..3 {
            let predicted = (f64::from(b[c]) + self.offsets[c]).clamp(0., 255.);
            let value = f64::from(a[c]) - predicted;
            if value.abs() > self.tolerance {
                return None;
            }
            shifts[c] = value / 255.;
        }
        Some(shifts)
    }
}

pub fn quality(
    w: usize,
    layers: (&[u8], &[u8]),
    mask: &[u8],
    pixels: &[u8],
    active: &[i32],
    params: &[f64],
    out: &mut [u32],
) -> Option<usize> {
    let frame = Frame::new(w, layers.0, layers.1, mask, params)?;
    if pixels.len() != layers.0.len() || !interior(w, mask.len(), active) || out.len() != 4 {
        return None;
    }
    let pixels = pixels.as_chunks::<4>().0;
    out.fill(0);
    for &p in active {
        let i = p as usize;
        for j in [i - 1, i + 1, i - w, i + w] {
            if frame.residual(j).is_none()
                || gap(&frame.original[i], &frame.original[j]) >= 10
                || gap(&frame.decoded[i], &frame.decoded[j]) >= 10
            {
                continue;
            }
            let distance = gap(&pixels[i], &frame.original[j]);
            out[0] += 1;
            out[1] += u32::from(distance.min(24));
            out[2] += u32::from(distance > 6);
            out[3] += u32::from(distance > 12);
        }
    }
    Some(1)
}

pub fn channels(
    w: usize,
    layers: (&[u8], &[u8]),
    mask: &[u8],
    active: &[i32],
    neighbors: &[i32],
    params: &[f64],
    out: &mut [f32],
) -> Option<usize> {
    let frame = Frame::new(w, layers.0, layers.1, mask, params)?;
    if neighbors.len() != active.len().checked_mul(4)? {
        return None;
    }
    prepare(w, mask.len(), active, out, |slot, i| {
        (neighbors[slot] < 0).then(|| frame.residual(i).unwrap_or([0.; 3]))
    })?;
    Some(1)
}

pub fn mix(
    w: usize,
    src: &[u8],
    current: &[u8],
    active: &[i32],
    shifts: &[f32],
    settings: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let &[channel, limit] = settings else {
        return None;
    };
    let c = channel as usize;
    if c >= 3
        || limit > 255
        || current.len() != src.len()
        || out.len() != src.len()
        || !interior(w, image.pixels.len(), active)
        || active.len() != shifts.len()
    {
        return None;
    }
    let limit = f64::from(limit);
    let data = current.as_chunks::<4>().0;
    for (&p, &d) in active.iter().zip(shifts) {
        let i = p as usize;
        let pixel = data[i];
        if image.pixels[i] == pixel {
            continue;
        }
        let [a, b, g, _] = pixel;
        let low = a.min(b).min(g);
        let high = a.max(b).max(g);
        let weight = (f64::from(low.min(255 - high)) / 16.).min(1.);
        let amount = (f64::from(d) * 255.).clamp(-limit, limit);
        let delta = (weight * amount + 0.5).floor();
        out[i * 4 + c] = (f64::from(pixel[c]) + delta) as u8;
    }
    Some(1)
}
