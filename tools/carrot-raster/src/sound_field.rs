//! Distinguish erased lettering from shadows, borders and retained line art.
//! Sampling is in source pixels. Points use the unpadded target coordinates.
use crate::{
    Rect,
    letter_grid::interiors,
    rgba::{Image, Pair, quantile},
    sound_contour::width_bins,
    stroke::ink_pixels,
};

fn diffuse(image: Image<'_>) -> bool {
    let p = image.pixels;
    let w = image.width;
    let (mut soft, mut hard, mut ink) = (0., 0., 0.);
    let n = p.len() as f64;
    for i in (2 * w..p.len().saturating_sub(2 * w)).step_by(3) {
        if p[i][0].abs_diff(p[i][2]) > 38 {
            return false;
        }
        let green = p[i][1];
        if green < 80 {
            ink += 1.
        }
        if !(75..=195).contains(&green) {
            continue;
        }
        let diff = |j: usize| u16::from(p[i - j][1].abs_diff(p[i + j][1]));
        let edge = diff(2) + diff(2 * w);
        if edge > 7 && edge < 65 {
            soft += 1.
        }
        if edge > 120 {
            hard += 1.
        }
    }
    ink > n * 0.021 && soft > (n * 0.018).max(hard * 2.)
}
pub fn shadows(w: usize, src: &[u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if !diffuse(image) {
        return Some(0);
    }
    let n = image.pixels.len() as f64;
    let h = image.height;
    let mut bright: Vec<_> = image.pixels.iter().map(|p| u8::from(p[1] > 217)).collect();
    let mut covered = 0;
    interiors(&mut bright, w, (n * 0.008).ceil() as usize, |part, runs| {
        if (part.left as f64) < w as f64 * 0.08
            || (part.top as f64) < h as f64 * 0.08
            || part.right as f64 > w as f64 * 0.92
            || part.bottom as f64 > h as f64 * 0.92
        {
            return;
        }
        let core = ink_pixels(runs)
            .filter(|&i| image.pixels[i][1] > 248)
            .count();
        if core as f64 > part.area as f64 * 0.56 {
            covered += part.area;
        }
    })?;
    Some(usize::from(covered as f64 > n * 0.058))
}

pub(crate) struct Field {
    pub points: Vec<[f64; 2]>,
    density: f64,
}

impl Field {
    pub fn sample(pair: &Pair<'_>, frame: Rect) -> Option<Self> {
        let w = pair.art.width;
        let h = pair.art.height;
        if !frame.inside(w, h) {
            return None;
        }
        let step = ((w.min(h) as f64 / 145.).round() as usize).max(2);
        let radius = step / 2;
        let mut colored = 0;
        let p = pair.art.pixels;
        let mut points = Vec::new();
        let area = (frame.w * frame.h) as f64;
        let square = (step * step) as f64;
        for y in (step.max(frame.y)..h.saturating_sub(step).min(frame.y + frame.h)).step_by(step) {
            for x in
                (step.max(frame.x)..w.saturating_sub(step).min(frame.x + frame.w)).step_by(step)
            {
                let i = y * w + x;
                let v = p[i][1];
                if v >= 105 || pair.paper[i][1] < v + 53 {
                    continue;
                }
                if Pair::chroma(&p[i]) > 39 {
                    colored += 1;
                }
                let pair_sum = |j: usize| u16::from(p[i - j][1]) + u16::from(p[i + j][1]);
                if pair_sum(radius) + pair_sum(radius * w) > 575 {
                    continue;
                }
                points.push([
                    ((x - frame.x) * w) as f64 / frame.w as f64,
                    ((y - frame.y) * h) as f64 / frame.h as f64,
                ]);
                if points.len() as f64 * square / area > 0.42 {
                    return None;
                }
            }
        }
        let density = points.len() as f64 * square / area;
        if f64::from(colored) > points.len() as f64 * 0.08 || density < 0.009 {
            return None;
        }
        Some(Self { points, density })
    }
}

fn pen(pair: &Pair<'_>, frame: Rect) -> Option<[f64; 3]> {
    let n = pair.art.pixels.len();
    let mut mask = vec![0; n];
    let (mut dark, mut ink, mut rim) = (0., 0., 0.);
    for (i, dest) in mask.iter_mut().enumerate() {
        let value = pair.art.pixels[i][1];
        let delta = i16::from(pair.paper[i][1]) - i16::from(value);
        if value < 115 {
            if delta > 38 {
                *dest = 255;
                ink += 1.;
            } else {
                dark += 1.;
            }
        } else if value > 206 && delta < -65 {
            rim += 1.;
        }
    }
    let mut histogram = [0; 768];
    width_bins(pair.art.width, &mask, &mut histogram)?;
    let broad = quantile(&histogram, 0.93) as f64 / 6.;
    let uniformity = (quantile(&histogram, 0.42) as f64 / 6.) / broad.max(1.);
    let outlined = dark > n as f64 * 0.08 && rim > (n as f64 * 0.07).max(ink * 1.35);
    Some([
        broad.min(42.5) / ((frame.w * frame.h) as f64).sqrt(),
        uniformity,
        f64::from(outlined),
    ])
}

pub fn points(
    w: usize,
    src: &[u8],
    clean: &[u8],
    crop: &[u32],
    coords: &mut [f64],
    stats: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let frame = Rect::read(crop)?;
    if !frame.inside(w, pair.art.height) || stats.len() != 4 {
        return None;
    }
    let Some(field) = Field::sample(&pair, frame) else {
        return Some(0);
    };
    let count = field.points.len();
    let out = coords.as_chunks_mut::<2>().0.get_mut(..count)?;
    let [width, uniformity, outlined] = pen(&pair, frame)?;
    out.copy_from_slice(&field.points);
    stats.copy_from_slice(&[field.density, width, uniformity, outlined]);
    Some(count)
}
