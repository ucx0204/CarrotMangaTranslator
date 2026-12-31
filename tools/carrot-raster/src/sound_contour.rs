//! Contour integrity and legibility at both generation and page resolution.
use crate::{
    flow::Size, ink_distances, letter_grid::walk_marks, ownership::length, rgba::quantile,
    stroke::ink_pixels,
};

pub(crate) fn depth(src: &[u8], w: usize, inside: bool) -> Option<Vec<u16>> {
    let mut d = vec![0; src.len()];
    ink_distances(src, w, inside, &mut d).then_some(d)
}

pub fn width_bins(w: usize, mask: &[u8], bins: &mut [u32]) -> Option<usize> {
    if bins.len() != 768 || mask.len() > 16 << 20 {
        return None;
    }
    let d = depth(mask, w, true)?;
    bins.fill(0);
    for (&v, x) in mask.iter().zip(d) {
        if v == 255 {
            bins[x.min(767) as usize] += 1;
        }
    }
    Some(1)
}

pub fn widths(w: usize, mask: &[u8], out: &mut [f64]) -> Option<usize> {
    if out.len() != 3 || mask.len() > 4_000_000 {
        return None;
    }
    let binary: Vec<_> = mask
        .iter()
        .map(|&v| if v >= 128 { 255 } else { 0 })
        .collect();
    let mut bins = [0; 768];
    width_bins(w, &binary, &mut bins)?;
    let broad = quantile(&bins, 0.93) as f64 / 6.;
    let variation = 1. - (quantile(&bins, 0.42) as f64 / 6.) / broad.max(1.);
    out.copy_from_slice(&[broad, f64::from(bins.iter().sum::<u32>()), variation]);
    Some(1)
}

pub(crate) fn margin(mask: &[u8], w: usize) -> usize {
    let h = mask.len() / w;
    let mut pad = w.min(h);
    for (y, row) in mask.chunks_exact(w).enumerate() {
        let Some(left) = row.iter().position(|&v| v >= 64) else {
            continue;
        };
        let right = row.iter().rev().position(|&v| v >= 64).unwrap_or(w);
        pad = pad.min(left).min(right).min(y).min(h - 1 - y);
        if pad == 0 {
            break;
        }
    }
    pad
}

struct Labels {
    ids: Vec<u32>,
    areas: Vec<u32>,
}
impl Labels {
    fn new(mask: &[u8], w: usize, inside: bool, min: usize) -> Option<Self> {
        let mut ids = vec![0; mask.len()];
        let mut areas = vec![0];
        walk_marks(mask, w, inside, min, |part, runs| {
            let id = areas.len() as u32;
            areas.push(part.area as u32);
            for run in runs {
                ids[run.range()].fill(id);
            }
        })?;
        Some(Self { ids, areas })
    }

    // Visit each candidate once. Every component must overlap exactly one unused
    // original component. No second full-resolution label map is needed here.
    fn paired(&self, other: &[u8], w: usize, inside: bool, min: usize) -> Option<bool> {
        let mut seen = vec![false; self.areas.len()];
        let mut valid = true;
        let mut found = 0;
        walk_marks(other, w, inside, min, |part, runs| {
            if !valid {
                return;
            }
            let mut id = 0;
            let mut hits = 0;
            for i in ink_pixels(runs) {
                let j = self.ids[i] as usize;
                if j == 0 {
                    continue;
                }
                if id != 0 && id != j {
                    valid = false;
                    return;
                }
                id = j;
                hits += 1;
            }
            valid = id != 0
                && !seen[id]
                && f64::from(hits) >= part.area.max(self.areas[id] as usize) as f64 * 0.28;
            seen[id] = true;
            found += 1;
        })?;
        Some(valid && found + 1 == self.areas.len())
    }

    fn joins(&self, other: &Self) -> Vec<u32> {
        let mut links = vec![0; self.areas.len()];
        let mut hits = vec![0u32; links.len()];
        for (&id, &k) in self.ids.iter().zip(&other.ids) {
            if id == 0 || k == 0 {
                continue;
            }
            let j = id as usize;
            if links[j] == 0 || links[j] == k {
                links[j] = k;
            } else {
                links[j] = u32::MAX;
            }
            hits[j] += 1;
        }
        for (j, k) in links.iter_mut().enumerate().skip(1) {
            if *k == u32::MAX || f64::from(hits[j]) < f64::from(self.areas[j]) * 0.56 {
                *k = 0;
            }
        }
        links
    }
    fn near(&self, i: usize, w: usize) -> usize {
        // The reference uses linear offsets, including at row boundaries.
        let stride = w as isize;
        for delta in [
            0,
            -1,
            1,
            -stride,
            stride,
            -stride - 1,
            -stride + 1,
            stride - 1,
            stride + 1,
        ] {
            if let Some(&id) = self.ids.get(i.wrapping_add_signed(delta))
                && id != 0
            {
                return id as usize;
            }
        }
        0
    }
}

pub(crate) struct Topology {
    w: usize,
    min: usize,
    marks: Labels,
    counters: Labels,
}

impl Topology {
    pub fn new(guide: &[u8], w: usize, pen: f64) -> Option<Self> {
        let min = (pen * pen * 0.041).round().clamp(4., 58.) as usize;
        let marks = Labels::new(guide, w, true, min)?;
        let counters = Labels::new(guide, w, false, min)?;
        Some(Self {
            w,
            min,
            marks,
            counters,
        })
    }
    pub fn intact(&self, next: &[u8]) -> Option<bool> {
        Some(
            self.marks.paired(next, self.w, true, self.min)?
                && self.counters.paired(next, self.w, false, self.min)?,
        )
    }
}

pub(crate) fn complete(
    guide: &[u8],
    model: &[u8],
    w: usize,
    pen: f64,
) -> Option<Option<(Vec<u8>, f64)>> {
    let min = (pen * pen * 0.04).round().clamp(4., 56.) as usize;
    let a = Labels::new(guide, w, true, min)?;
    let b = Labels::new(model, w, true, min)?;
    let mut g = a.joins(&b);
    let m = b.joins(&a);
    let mut kept = 0;
    for (j, link) in g.iter_mut().enumerate().skip(1) {
        if *link == 0 || m[*link as usize] != j as u32 {
            *link = 0;
        } else {
            kept += a.areas[j];
        }
    }
    if kept == 0 {
        return Some(None);
    }
    let mut merged = vec![0; guide.len()];
    for (i, pixel) in merged.iter_mut().enumerate() {
        if guide[i] != 0 {
            let shape = a.near(i, w);
            if shape != 0 && g[shape] == 0 {
                *pixel = guide[i];
            }
        }
        if model[i] != 0 {
            let id = b.near(i, w);
            if id != 0 && g[m[id] as usize] == id as u32 {
                *pixel = (*pixel).max(model[i]);
            }
        }
    }
    Some(Some((
        merged,
        f64::from(kept) / f64::from(a.areas.iter().sum::<u32>()),
    )))
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Counts {
    parts: u32,
    gaps: u32,
}

fn observed(mask: &[u8], w: usize, pen: f64) -> Option<Counts> {
    let min = (pen * pen * 0.089).clamp(5., 54.).ceil() as usize;
    let count = |inside| {
        let mut total = 0;
        walk_marks(mask, w, inside, min, |_, _| total += 1)?;
        Some(total)
    };
    Some(Counts {
        parts: count(true)?,
        gaps: count(false)?,
    })
}

fn at_scale(mask: &[u8], size: Size, pen: f64, scale: f64) -> Option<Counts> {
    let w = (size.w as f64 * scale).ceil() as usize;
    let h = (size.h as f64 * scale).ceil() as usize;
    let mut area = vec![0f32; w * h];
    let xs: Vec<_> = (0..size.w)
        .map(|x| (((x as f64 + 0.5) * scale) as usize).min(w - 1))
        .collect();
    for (y, row) in mask.chunks_exact(size.w).enumerate() {
        let base = ((y as f64 + 0.5) * scale) as usize * w;
        for (&x, &v) in xs.iter().zip(row) {
            let d = &mut area[base + x];
            *d = (f64::from(*d) + f64::from(v) * scale * scale) as f32;
        }
    }
    let small: Vec<_> = area.into_iter().map(|v| v.round() as u8).collect();
    observed(&small, w, pen * scale)
}

pub fn counts(w: usize, mask: &[u8], args: &[f64], out: &mut [u32]) -> Option<usize> {
    let size = Size::from_plane(mask.len(), w)?;
    let &[pen, scale] = args else { return None };
    if out.len() != 4 || !scale.is_finite() || !pen.is_finite() {
        return None;
    }
    let full = observed(mask, w, pen)?;
    let small = if scale > 0.82 {
        full
    } else {
        at_scale(mask, size, pen, scale.max(0.22))?
    };
    out.copy_from_slice(&[full.parts, full.gaps, small.parts, small.gaps]);
    Some(1)
}

fn offset(v: f64) -> isize {
    let floor = v.floor();
    floor as isize + isize::from(v - floor >= 0.5)
}

fn strengthen(mask: &mut [u8], size: Size, d: &[u16], r: f64, guard: f64) -> Option<()> {
    let inside = depth(mask, size.w, true)?;
    let signed = |i: usize| f64::from(d[i]) - f64::from(inside[i]);
    let reach = (1.28 * r + guard).ceil();
    let half = (reach * 0.36).round().max(1.) as usize;
    if half * 2 >= size.w.min(size.h) || reach == 0. {
        return Some(());
    }
    let dy = half * size.w;
    let limit = (r + 1.) * 12.;
    for y in half..size.h - half {
        for x in half..size.w - half {
            let i = y * size.w + x;
            if f64::from(d[i]) > limit || mask[i] == 255 {
                continue;
            }
            let gx = signed(i + half) - signed(i - half);
            let gy = signed(i + dy) - signed(i - dy);
            let mag = length(gx, gy);
            if mag < (half * 5) as f64 {
                continue;
            }
            let u = x.wrapping_add_signed(offset(gx * reach / mag));
            let v = y.wrapping_add_signed(offset(gy * reach / mag));
            if u >= size.w || v >= size.h {
                continue;
            }
            let delta = f64::from(d[v * size.w + u]) - f64::from(d[i]);
            let room = ((delta / (reach * 12.) - 0.27) * 1.55).clamp(0., 1.);
            let pressure = (mag / (half * 16) as f64).min(1.) * room;
            mask[i] =
                mask[i].max((255. * (0.73 + r * pressure - f64::from(d[i]) / 12.)).round() as u8);
        }
    }
    Some(())
}

pub fn strengthen_edges(w: usize, d: &[u16], args: &[f64], mask: &mut [u8]) -> Option<usize> {
    let size = Size::from_plane(mask.len(), w)?;
    let &[r, guard] = args else { return None };
    if d.len() != mask.len() || !(0.0..=65535.).contains(&r) || !(0.0..=65535.).contains(&guard) {
        return None;
    }
    strengthen(mask, size, d, r, guard)?;
    Some(1)
}

pub fn press(w: usize, guide: &[u8], args: &[f64], ink: &mut [u8]) -> Option<usize> {
    let size = Size::from_plane(guide.len(), w)?;
    let &[pen, radius, scale, hollow] = args else {
        return None;
    };
    if args.iter().any(|v| !v.is_finite()) || ink.len() != guide.len() * 4 {
        return None;
    }
    let mut r = radius.min(margin(guide, w) as f64 * 0.52);
    if r < 0.68 {
        return Some(0);
    }
    let intact = Topology::new(guide, w, pen)?;
    let d = depth(guide, w, false)?;
    let guard = if hollow != 0. { 2.2 } else { 1.05 } / scale.clamp(0.2, 1.);
    let mut next = vec![0; guide.len()];
    let mut reference = None;
    while r >= 0.68 {
        next.copy_from_slice(guide);
        strengthen(&mut next, size, &d, r, guard)?;
        r *= 0.63;
        if !intact.intact(&next)? {
            continue;
        }
        if scale < 0.82 {
            let k = scale.clamp(0.2, 0.82);
            if reference.is_none() {
                reference = Some(at_scale(guide, size, pen, k)?);
            }
            if Some(at_scale(&next, size, pen, k)?) != reference {
                continue;
            }
        }
        return crate::rgba::set_alpha(w, &next, ink);
    }
    Some(0)
}
