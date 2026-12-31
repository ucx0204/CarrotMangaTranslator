//! Compact paired strokes for the space between vertical panels and the
//! local colour of each translated glyph.
use super::{Ray, paired_records};
use crate::rgba::Image;

pub fn band(
    width: usize,
    src: &[u8],
    records: &[u32],
    weights: &[f64],
    limits: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let image = Image::new(width, src)?;
    let &[left, end] = limits else {
        return None;
    };
    if out.len() != 2 || !left.is_finite() || !end.is_finite() || left >= end {
        return None;
    }
    let h = image.height as f64;
    let mut density = [0f32; 24];
    let (mut weight, mut center) = (0., 0.);
    for (&record, &mass) in paired_records(records, weights)?.iter().zip(weights) {
        let ray = Ray::read(image, record, mass)?;
        if ray.x >= left && ray.x < end && ray.width < (end - left) * 0.5 {
            weight += mass;
            center += ray.x * mass;
            let bin = &mut density[(ray.y / h * 24.) as usize];
            // The portable detector writes a Float32Array after every vote.
            *bin = (f64::from(*bin) + mass) as f32;
        }
    }
    let (x, bottom) = if weight > 10. {
        let cut = f64::from(density.iter().copied().fold(0., f32::max)) * 0.115;
        let last = density
            .iter()
            .rposition(|&v| f64::from(v) > cut)
            .map_or(0, |i| i + 1);
        (
            center / weight,
            (h * 0.942).min((last as f64 + 0.25) * h / 24.),
        )
    } else {
        ((left + end) / 2., h * 0.93)
    };
    out.copy_from_slice(&[x, bottom]);
    Some(1)
}

#[derive(Default, Clone, Copy)]
struct Pigment {
    weight: f64,
    size: f64,
    channels: [f64; 3],
    first: usize,
}

impl Pigment {
    fn add(&mut self, ray: &Ray, order: usize) {
        if self.weight == 0. {
            self.first = order;
        }
        self.weight += ray.weight;
        self.size += ray.weight * ray.width;
        for (sum, &v) in self.channels.iter_mut().zip(ray.ink) {
            *sum += ray.weight * f64::from(v);
        }
    }
    fn rgb(&self) -> [f64; 3] {
        self.channels
            .map(|n| (n / self.weight).round().clamp(0., 255.))
    }
}

struct Cell {
    x: f64,
    y: f64,
    radius_x: f64,
    radius_y: f64,
    weight: f64,
    // Silver and neutral gray occupy separate buckets. Then black, white,
    // and 36 hue sectors in the same order as the paired-edge classifier.
    colors: [Pigment; 40],
}
impl Cell {
    fn new(&[x, y, w, h]: &[f64; 4]) -> Self {
        Self {
            x,
            y,
            radius_x: w * 0.48,
            radius_y: h * 0.49,
            weight: 0.,
            colors: [Pigment::default(); 40],
        }
    }
    fn add(&mut self, ray: &Ray, order: usize) {
        if (ray.x - self.x).abs() > self.radius_x || (ray.y - self.y).abs() > self.radius_y {
            return;
        }
        let key = if ray.hue == -3 && ray.ink[1] > 130 {
            0
        } else {
            (ray.hue + 4) as usize
        };
        self.colors[key].add(ray, order);
        self.weight += ray.weight;
    }
    fn strongest<'a>(&self, palette: &'a [Pigment]) -> Option<&'a Pigment> {
        // JS Map insertion order resolves ties in the sorted shares. Compare
        // the normalised values since rounding can create additional ties.
        palette.iter().filter(|p| p.weight > 0.).max_by(|a, b| {
            (a.weight / self.weight)
                .total_cmp(&(b.weight / self.weight))
                .then_with(|| b.first.cmp(&a.first))
        })
    }
    fn tone(&self, reverse: bool) -> [f64; 5] {
        if self.weight == 0. {
            return [15., 15., 15., if reverse { 0.78 } else { 1. }, 0.085];
        }
        let silver = &self.colors[0];
        let bright = &self.colors[3];
        if let Some(p) = self.strongest(&self.colors[4..])
            && p.weight / self.weight > 0.16
        {
            let [r, g, b] = p.rgb();
            return [r, g, b, 1., 0.085];
        }
        let deep = self.strongest(&self.colors[1..3]);
        let mut ink = deep.map_or([15.; 3], Pigment::rgb);
        let (mut scale, mut glow) = (1f64, 0.085);
        if reverse {
            if silver.weight / self.weight > 0.29 {
                ink = silver.rgb();
                glow = 0.17;
            } else if bright.weight / self.weight > 0.4 {
                ink = [255.; 3];
                scale = 1.65f64.min(1. + bright.size / bright.weight / 32.);
                glow = 0.21;
            } else {
                scale = 0.78;
            }
        }
        if deep.is_some_and(|p| p.size / p.weight < 6.) {
            scale = scale.min(0.82);
        }
        [ink[0], ink[1], ink[2], scale, glow]
    }
}

pub fn tones(
    width: usize,
    src: &[u8],
    records: &[u32],
    weights: &[f64],
    config: &[u8],
    windows: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let image = Image::new(width, src)?;
    let &[reverse @ 0..=1] = config else {
        return None;
    };
    let (areas, extra) = windows.as_chunks::<4>();
    let (styles, rest) = out.as_chunks_mut::<5>();
    if !extra.is_empty()
        || !rest.is_empty()
        || areas.len() != styles.len()
        || !(1..=128).contains(&areas.len())
        || !windows.iter().all(|v| v.is_finite())
    {
        return None;
    }
    let mut cells: Vec<_> = areas.iter().map(Cell::new).collect();
    for (order, (&record, &mass)) in paired_records(records, weights)?
        .iter()
        .zip(weights)
        .enumerate()
    {
        let ray = Ray::read(image, record, mass)?;
        for cell in &mut cells {
            cell.add(&ray, order);
        }
    }
    for (style, cell) in styles.iter_mut().zip(&cells) {
        *style = cell.tone(reverse != 0);
    }
    Some(styles.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_colour_shares_keep_the_first_observed_hue() {
        let mut src = [244u8; 32 * 16 * 4];
        src[4 * 11..4 * 11 + 3].copy_from_slice(&[208, 30, 48]);
        src[4 * 20..4 * 20 + 3].copy_from_slice(&[208, 30, 24]);
        let a = [11, 8 << 8 | 38];
        let b = [20, 8 << 8 | 3];
        let windows = [16., 8., 40., 20., -1., 0., 1., 1.];
        let mut out = [0.; 10];
        for (records, blue) in [([a, b], 48.), ([b, a], 24.)] {
            assert_eq!(
                tones(
                    32,
                    &src,
                    records.as_flattened(),
                    &[1., 1.],
                    &[1],
                    &windows,
                    &mut out
                ),
                Some(2)
            );
            assert_eq!(
                out,
                [208., 30., blue, 1., 0.085, 15., 15., 15., 0.78, 0.085]
            );
        }
    }

    #[test]
    fn adjacent_columns_exclude_the_next_stroke_at_the_boundary() {
        let src = [244u8; 40 * 80 * 4];
        let a = [40 * 21 + 11, 8 << 8 | 1];
        let b = [40 * 72 + 28, 8 << 8 | 1];
        let records = [a, b].repeat(12);
        let mut out = [0.; 2];
        assert_eq!(
            band(
                40,
                &src,
                records.as_flattened(),
                &[1.; 24],
                &[0., 28.],
                &mut out
            ),
            Some(1)
        );
        assert_eq!(out, [11., 7.25 * 80. / 24.]);
        assert_eq!(band(40, &src, &a, &[1.], &[0., 28.], &mut out), Some(1));
        assert_eq!(out, [14., 80. * 0.93]);
    }
}
