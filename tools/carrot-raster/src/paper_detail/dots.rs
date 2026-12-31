//! Dotted vertical dialogue. Only the outer ten columns on each side
//! can contribute to a repeat. Keep both levels of holdout when looking
//! for the two directions and measure the final error on unseen paper.
use super::crop;
use crate::{
    Rect, dotted, masks,
    ownership::length,
    paper_retry, project_mask,
    screen::{Field, MAX_OFFSET, MIN_PAIRS, Shift},
    screen_texture,
    white_paper::Region,
};
use std::f64::consts::TAU;

const BAND: usize = 10;
const SPARSE: usize = 480;
const OFFSET_COUNT: usize = 2 * MAX_OFFSET as usize + 1;

struct Margins<'a> {
    frame: Rect,
    word: Rect,
    owner: Region<'a>,
    balloon: Region<'a>,
    selected: &'a [u8],
}

impl Margins<'_> {
    fn samples(&self, allowed: &mut [u8]) -> Vec<u32> {
        let f = self.frame;
        let mut points = Vec::with_capacity(2 * BAND * self.word.h);
        allowed.fill(0);
        for y in self.word.y + 2..self.word.y + self.word.h - 1 {
            for u in (0..BAND).chain(f.w - BAND..f.w) {
                let x = f.x + u;
                let i = (y - f.y) * f.w + u;
                if self.selected[i] == 0 && self.owner.contains(x, y) && self.balloon.contains(x, y)
                {
                    allowed[i] = u8::from(!points.len().is_multiple_of(5));
                    points.push(i as u32);
                }
            }
        }
        points
    }
}

fn mean(gray: &[u8], points: &[u32]) -> f64 {
    let total = points
        .iter()
        .map(|&i| gray[i as usize] as usize)
        .sum::<usize>();
    total as f64 / points.len() as f64
}

// Count possible partners before examining any row. The correlation
// needs at least 100 hits, even if every visible partner is unmasked.
fn horizontal_support(w: usize, points: &[u32]) -> impl Fn(i32) -> bool {
    let mut support = [0u16; OFFSET_COUNT];
    for &i in points {
        let x = (i as usize % w) as i32;
        for u in (0..BAND).chain(w - BAND..w) {
            if let Some(count) = support.get_mut((MAX_OFFSET + u as i32 - x) as usize) {
                *count += 1;
            }
        }
    }
    move |dx| usize::from(support[(dx + MAX_OFFSET) as usize]) >= MIN_PAIRS
}

fn training(points: &[u32]) -> Vec<u32> {
    let mut train = Vec::with_capacity(points.len() - points.len().div_ceil(5));
    for (i, &p) in points.iter().enumerate() {
        if !i.is_multiple_of(5) {
            train.push(p);
        }
    }
    train
}

fn translations(
    w: usize,
    gray: &[u8],
    allowed: &[u8],
    sparse: &[u32],
    bank: &mut [u8],
) -> Option<[Shift; 2]> {
    bank.copy_from_slice(allowed);
    for &i in sparse.iter().step_by(5) {
        bank[i as usize] = 0;
    }
    let samples = training(sparse);
    let field = Field::new(w, gray, bank, &samples, mean(gray, &samples))?;
    let mut shifts = field.shifts_if(horizontal_support(w, &samples));
    let size = |s: &Shift| length(s.dx as f64, s.dy as f64);
    // Stable sort retains the cost order on equal lengths.
    shifts.sort_by(|a, b| size(a).total_cmp(&size(b)));
    let a = *shifts.first()?;
    let b = *shifts
        .iter()
        .find(|s| ((s.dx * a.dx + s.dy * a.dy).abs() as f64) < 0.2 * size(s) * size(&a))?;
    ((a.dx * b.dy - a.dy * b.dx).abs() <= 225).then_some([a, b])
}

fn refined(field: &Field<'_, u8>, shift: Shift) -> [f64; 2] {
    let Shift { dx, dy, .. } = shift;
    let mid = field.score(dx, dy);
    let peak = |l: f64, r: f64| (0.5 * (r - l) / (2. * mid - l - r).max(0.01)).clamp(-0.65, 0.65);
    [
        dx as f64 + peak(field.score(dx - 1, dy), field.score(dx + 1, dy)),
        dy as f64 + peak(field.score(dx, dy - 1), field.score(dx, dy + 1)),
    ]
}

fn reciprocal(
    w: usize,
    gray: &[u8],
    allowed: &[u8],
    train: &[u32],
    shifts: [Shift; 2],
) -> Option<[f64; 4]> {
    let field = Field::new(w, gray, allowed, train, mean(gray, train))?;
    let [[x, y], [u, v]] = shifts.map(|s| refined(&field, s));
    let det = x * v - y * u;
    let scale = length(x, y) * length(u, v);
    (det.abs() > 0.8 * scale && det.abs() <= 225.).then(|| [v / det, -u / det, -y / det, x / det])
}

// A single set of parallel lines may also match two offsets. Both
// reciprocal directions must independently pass the power threshold.
fn has_peak(w: usize, gray: &[u8], sparse: &[u32], x: f64, y: f64) -> Option<bool> {
    let center = mean(gray, sparse);
    let (mut c, mut s, mut mass) = (0., 0., 0.);
    for &p in sparse {
        let i = p as usize;
        let level = gray[i] as f64 - center;
        let phase = TAU * ((i % w) as f64 * x + (i / w) as f64 * y);
        let (sin, cos) = phase.sin_cos();
        c += level * cos;
        s += level * sin;
        mass += level.abs();
    }
    let margin = length(c, s) - 8. * sparse.len() as f64;
    // As in Spectrum::refine, leave an ambiguous trig decision to V8.
    (margin.abs() > 1e-8 * (1. + mass)).then_some(margin > 0.)
}

fn predict(
    w: usize,
    gray: &[u8],
    points: &[u32],
    allowed: &[u8],
    bank: &mut [u8],
    weights: &[f64],
) -> Option<Option<(Vec<u8>, f64)>> {
    if points.len() < 600 {
        return Some(None);
    }
    let train = training(points);
    let stride = train.len() as f64 / SPARSE as f64;
    let sparse: [u32; SPARSE] =
        std::array::from_fn(|i| train[(i as f64 * stride).round() as usize]);
    let Some(shifts) = translations(w, gray, allowed, &sparse, bank) else {
        return Some(None);
    };
    let Some(axes) = reciprocal(w, gray, allowed, &train, shifts) else {
        return Some(None);
    };
    let mut params = [1.; 14];
    params[..4].copy_from_slice(&axes);
    params[5..].copy_from_slice(weights);
    let mut palette = [0.; 1024];
    let mut fit = [0.; 8];
    screen_texture::screen_fit(w, gray, points, &params, &mut palette, &mut fit)?;
    let [ax, ay, bx, by, center, gain, correlation, error] = fit;
    if !(correlation > 0.955 && error <= 9. && gain < 1.12)
        || !has_peak(w, gray, &sparse, ax, ay)?
        || !has_peak(w, gray, &sparse, bx, by)?
    {
        return Some(None);
    }
    let mut prediction = vec![0; gray.len()];
    screen_texture::predict(w, &palette, &fit[..6], &mut prediction)?;
    Some(Some((prediction, center)))
}

pub fn dotted_reading(
    stride: usize,
    bitmap: &[u8],
    (selected, owned, bubble, text): (&[u8], &[u8], &[u8], &[u8]),
    layout: &[u32],
    params: &[f64],
    (out, pixels): (&mut [u8], &mut [u8]),
) -> Option<usize> {
    let frame = Rect::read(layout)?;
    let word = Rect::read(layout.get(4..)?)?;
    let n = frame.pixels()?;
    if layout.len() != 20
        || params.len() != 14
        || n > 65536
        || out.len() != n
        || pixels.len() != 3 * n
        || selected.len() != n
        || frame.w < 2 * BAND
        || word.h < 4
        || frame.intersection(word) != Some(word)
        || !params.iter().all(|v| v.is_finite())
    {
        return None;
    }
    let view = crop(bitmap, stride, frame)?;
    let h = bitmap.len() / 4 / stride;
    let owner = Region::read(stride, h, owned, &layout[8..])?;
    let balloon = Region::read(stride, h, bubble, &layout[12..])?;
    let instance = Region::read(stride, h, text, &layout[16..])?;
    // Loan the RGB output storage to the three one-byte working planes.
    let (core, scratch) = pixels.split_at_mut(n);
    core.fill(0);
    project_mask(instance.data, instance.bounds, frame, core).then_some(())?;
    if core
        .iter()
        .zip(selected)
        .any(|(&ink, &on)| ink != 0 && on == 0)
    {
        return Some(0);
    }
    let (gray, allowed) = scratch.split_at_mut(n);
    if paper_retry::neutral(frame.w, view, &[stride as u32], gray)? == 0 {
        return Some(0);
    }
    let margins = Margins {
        frame,
        word,
        owner,
        balloon,
        selected,
    };
    let points = margins.samples(allowed);
    let Some((prediction, level)) = predict(frame.w, gray, &points, allowed, out, &params[5..])?
    else {
        return Some(0);
    };
    // A distance plane and a separate gray copy are needed only after
    // independently measured dots have agreed on the held-out samples.
    let distance = masks::distances(core, frame.w)?;
    let gray = gray.to_vec();
    let mut proof = [level; 6];
    proof[..5].copy_from_slice(&params[..5]);
    dotted::restore(
        frame.w,
        (&gray, &prediction, selected),
        (owned, bubble),
        &distance,
        &layout[..16],
        &proof,
        (out, pixels),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn impossible_offsets_never_change_cost_order_or_matching_cross_margin_shifts() {
        for w in [20usize, 41, 67, 79, 127] {
            let n = 112 * w;
            let mut bank = vec![0; n];
            let mut gray = vec![0; n];
            let mut ids = Vec::new();
            for i in 0..n {
                let (x, y) = (i % w, i / w);
                if (BAND..w - BAND).contains(&x) || (x + 3 * y).is_multiple_of(17) {
                    continue;
                }
                gray[i] = if x % 6 < 2 && y % 6 < 2 { 32 } else { 244 };
                bank[i] = 1;
                if (x + 7 * y).is_multiple_of(5) {
                    ids.push(i as u32);
                }
            }
            let field = Field::new(w, &gray, &bank, &ids, mean(&gray, &ids)).unwrap();
            let reference = field.shifts_if(|_| true);
            let compact = field.shifts_if(horizontal_support(w, &ids));
            assert!(!reference.is_empty());
            assert_eq!(reference.len(), compact.len());
            for (a, b) in reference.iter().zip(compact) {
                assert_eq!((a.dx, a.dy, a.cost), (b.dx, b.dy, b.cost));
            }
        }
    }
}
