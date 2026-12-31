//! Register a generated sound effect to its guide without changing the Hangul skeleton.
use crate::{
    flow::{Size, follow_ink},
    rgba::Image,
    sound_contour::{Topology, complete, depth, margin, widths},
};

struct Moments {
    x: f64,
    y: f64,
    sx: f64,
    sy: f64,
    tilt: f64,
}

impl Moments {
    fn measure(mask: &[u8], w: usize) -> Self {
        let (mut x, mut y, mut xx, mut yy, mut xy, mut area) = (0., 0., 0., 0., 0., 0usize);
        for (j, row) in mask.chunks_exact(w).enumerate() {
            let v = j as f64;
            for (i, &value) in row.iter().enumerate() {
                if value < 128 {
                    continue;
                }
                let u = i as f64;
                x += u;
                y += v;
                xx += u * u;
                yy += v * v;
                xy += u * v;
                area += 1;
            }
        }
        let n = area.max(1) as f64;
        x /= n;
        y /= n;
        let sx = (xx / n - x * x).max(1.).sqrt();
        let sy = (yy / n - y * y).max(1.).sqrt();
        Self {
            x,
            y,
            sx,
            sy,
            tilt: (xy / n - x * y) / (sx * sy),
        }
    }
}

fn recenter(guide: &[u8], model: &[u8], size: Size) -> Vec<u8> {
    let a = Moments::measure(guide, size.w);
    let b = Moments::measure(model, size.w);
    let sx = (b.sx / a.sx).clamp(0.76, 1.32);
    let sy = (b.sy / a.sy).clamp(0.76, 1.32);
    let shear = (b.tilt - a.tilt).clamp(-0.42, 0.42);
    let (lean, tilt) = if a.sy > a.sx {
        (shear * b.sx / a.sy, 0.)
    } else {
        (0., shear * b.sy / a.sx)
    };
    let mut result = vec![0; model.len()];
    for y in 2..size.h - 2 {
        let dy = y as f64 - a.y;
        for x in 2..size.w - 2 {
            let dx = x as f64 - a.x;
            let u = b.x + sx * dx + lean * dy;
            let v = b.y + sy * dy + tilt * dx;
            result[y * size.w + x] = size.sample(model, u, v).round() as u8;
        }
    }
    result
}

struct Fit {
    mask: Vec<u8>,
    risk: f64,
    change: f64,
    strength: f64,
}

fn correspondence(mask: &[u8], model: &[u8], w: usize, pen: f64) -> Option<(f64, f64)> {
    let limit = (pen * 5.1).max(22.);
    let (mut known, mut missing, mut common, mut actual, mut added) = (0, 0, 0, 0, 0);
    let mut d = depth(model, w, false)?;
    for ((&a, &b), &near) in mask.iter().zip(model).zip(&d) {
        if a >= 128 {
            known += 1;
            missing += i32::from(f64::from(near) > limit);
            common += i32::from(b >= 128);
        }
    }
    if !crate::ink_distances(mask, w, false, &mut d) {
        return None;
    }
    for (&b, &there) in model.iter().zip(&d) {
        if b >= 128 {
            actual += 1;
            added += i32::from(f64::from(there) > limit);
        }
    }
    if known == 0 || actual == 0 {
        return None;
    }
    let risk = (f64::from(missing) / f64::from(known)).max(f64::from(added) / f64::from(actual));
    let change = 1. - f64::from(2 * common) / f64::from(actual + known);
    Some((risk, change))
}

struct Template<'a> {
    guide: &'a [u8],
    size: Size,
    pen: f64,
    required: usize,
    topology: Topology<'a>,
}

impl<'a> Template<'a> {
    fn new(guide: &'a [u8], size: Size, pen: f64) -> Option<Self> {
        let required = margin(guide, size.w).min((pen * 0.48).round().max(4.) as usize);
        let topology = Topology::new(guide, size.w, pen)?;
        Some(Self {
            guide,
            size,
            pen,
            required,
            topology,
        })
    }

    fn matches(&self, other: &[u8]) -> Option<bool> {
        Some(margin(other, self.size.w) >= self.required && self.topology.intact(other)?)
    }

    fn transfer(&self, model: &[u8]) -> Option<Option<Fit>> {
        let w = self.size.w;
        let mut mask = vec![0; self.guide.len()];
        if !follow_ink(self.guide, model, w, self.pen, &mut mask) {
            return None;
        }
        if !self.matches(&mask)? {
            mask.copy_from_slice(self.guide);
        }
        let (risk, change) = correspondence(&mask, model, w, self.pen)?;
        if risk > 0.38 || change > 0.57 {
            return Some(None);
        }
        let mut strength = 0.;
        if let Some((strokes, fraction)) = complete(&mask, model, w, self.pen)?
            && self.matches(&strokes)?
        {
            mask = strokes;
            strength = fraction;
        }
        Some(Some(Fit {
            mask,
            risk,
            change,
            strength,
        }))
    }

    fn register(&self, model: &[u8]) -> Option<Option<Fit>> {
        let direct = self.transfer(model)?;
        if direct
            .as_ref()
            .is_some_and(|d| d.risk < 0.09 && d.change < 0.28)
        {
            return Some(direct);
        }
        let centered = recenter(self.guide, model, self.size);
        let Some(fit) = self.transfer(&centered)? else {
            return Some(direct);
        };
        if direct.is_none() && fit.risk < 0.31 && fit.change < 0.54 {
            return Some(Some(fit));
        }
        if fit.risk > 0.23
            || fit.change > 0.42
            || direct
                .as_ref()
                .is_some_and(|d| d.risk + d.change <= fit.change + fit.risk + 0.055)
        {
            return Some(direct);
        }
        Some(Some(fit))
    }
}

pub fn fit(
    w: usize,
    guide: &[u8],
    raw: &[u8],
    base: &[f64],
    mask: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    let size = Size::from_plane(guide.len(), w)?;
    let image = Image::new(w, raw)?;
    let &[pen, area] = base else { return None };
    if !pen.is_finite()
        || !area.is_finite()
        || area <= 0.
        || image.height != size.h
        || mask.len() != guide.len()
        || stats.len() != 7
    {
        return None;
    }
    let mut model = Vec::with_capacity(guide.len());
    let mut measured = 0;
    for &[_, g, _, a] in image.pixels {
        let alpha = ((249. - f64::from(g)) * f64::from(a) / 234.).round() as u8;
        model.push(alpha);
        measured += i32::from(alpha >= 128);
    }
    if f64::from(measured) < area * 0.32 || f64::from(measured) > area * 2.25 {
        return Some(0);
    }
    let Some(fit) = Template::new(guide, size, pen)?.register(&model)? else {
        return Some(0);
    };
    drop(model);
    widths(w, &fit.mask, &mut stats[4..])?;
    let (mut difference, mut weight) = (0u32, 0u32);
    for (&a, &b) in guide.iter().zip(&fit.mask) {
        difference += u32::from(a.abs_diff(b));
        weight += u32::from(a) + u32::from(b);
    }
    mask.copy_from_slice(&fit.mask);
    stats[..4].copy_from_slice(&[
        fit.risk,
        fit.change,
        fit.strength,
        f64::from(difference) / f64::from(weight.max(1)),
    ]);
    Some(1)
}
