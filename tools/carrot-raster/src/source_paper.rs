//! Recover periodic or smoothly varying paper only when the same estimate
//! also predicts the withheld, unmasked artwork around the type.
use crate::{
    font_ink::median,
    rgba::{Image, Pixel, spread},
};
type Vector = (isize, isize);
const AXES: [Vector; 8] = [
    (1, 0),
    (0, 1),
    (1, 1),
    (-1, 1),
    (2, 1),
    (-2, 1),
    (1, 2),
    (-1, 2),
];
type Colour = [f64; 3];

pub(crate) fn gap(p: &Pixel, q: &Pixel) -> u8 {
    spread(p, [q[0], q[1], q[2]])
}

fn error(color: Colour, p: &Pixel) -> f64 {
    color
        .iter()
        .zip(p)
        .map(|(a, &b)| (a - f64::from(b)).abs())
        .fold(0., f64::max)
}
#[derive(Clone, Copy)]
struct Field<'a> {
    image: Image<'a>,
    mask: &'a [u8],
}

impl<'a> Field<'a> {
    fn new(width: usize, src: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        let image = Image::new(width, src)?;
        (mask.len() == image.pixels.len()).then_some(Self { image, mask })
    }

    fn sample(self, i: usize, d: Vector, limit: usize) -> Option<(&'a Pixel, usize)> {
        let (mut x, mut y) = (i % self.image.width, i / self.image.width);
        for step in 1..=limit {
            x = x.wrapping_add_signed(d.0);
            y = y.wrapping_add_signed(d.1);
            if x >= self.image.width || y >= self.image.height {
                break;
            }
            let j = y * self.image.width + x;
            let p = &self.image.pixels[j];
            if self.mask[j] == 0 && p[3] == 255 {
                return Some((p, step));
            }
        }
        None
    }
    fn repeat(self, i: usize, d: Vector) -> Option<Colour> {
        let (a, _) = self.sample(i, d, 4)?;
        let (b, _) = self.sample(i, (-d.0, -d.1), 4)?;
        if gap(a, b) > 12 {
            return None;
        }
        Some(std::array::from_fn(|c| {
            (f64::from(a[c]) + f64::from(b[c])) / 2.
        }))
    }
    fn interpolate(self, i: usize) -> Option<Colour> {
        let mut estimates = [[0.; 3]; 8];
        let mut n = 0;
        for d in AXES {
            let Some((a, da)) = self.sample(i, d, 96) else {
                continue;
            };
            let Some((b, db)) = self.sample(i, (-d.0, -d.1), 96) else {
                continue;
            };
            estimates[n] = std::array::from_fn(|c| {
                (db * usize::from(a[c]) + da * usize::from(b[c])) as f64 / (da + db) as f64
            });
            n += 1;
        }
        if n == 0 {
            return None;
        }
        let color: Colour = std::array::from_fn(|c| {
            let mut levels = estimates.map(|e| e[c]);
            median(&mut levels[..n])
        });
        let agree = estimates[..n]
            .iter()
            .filter(|e| (0..3).all(|c| (e[c] - color[c]).abs() <= 6.))
            .count();
        (2 * agree > n).then_some(color)
    }
    fn predict(self, i: usize, model: Option<Vector>) -> Option<Colour> {
        match model {
            Some(d) => self.repeat(i, d),
            None => self.interpolate(i),
        }
    }
    fn validates(self, probes: &[u32], model: Option<Vector>) -> bool {
        let limit = if model.is_some() { 1.5 } else { 5. };
        let n = probes.len() as f64;
        let mut total = 0.;
        let mut bad = 0;
        for &probe in probes {
            let p = probe as usize;
            let Some(c) = self.predict(p, model) else {
                return false;
            };
            let e = error(c, &self.image.pixels[p]);
            if e > 8. * limit {
                bad += 1;
            }
            total += e;
            if f64::from(bad) > 0.04 * n || total > n * limit {
                return false;
            }
        }
        true
    }
    fn fill(self, active: &[u32], model: Option<Vector>, out: &mut [u32]) -> bool {
        let mut changed = 0;
        let threshold = 8.min(active.len().div_ceil(100));
        for (&id, target) in active.iter().zip(out) {
            let i = id as usize;
            let Some(color) = self.predict(i, model) else {
                return false;
            };
            let p = &self.image.pixels[i];
            changed += usize::from(error(color, p) > 6.);
            let [b, g, r] = color.map(|v| v.round() as u8);
            *target = u32::from_le_bytes([b, g, r, p[3]]);
        }
        changed >= threshold
    }
    fn next_to_ink(self, p: usize) -> bool {
        let w = self.image.width;
        let x = p % w;
        let near = |q: usize| {
            self.mask[q] == 0
                && self.image.pixels[q][3] == 255
                && gap(&self.image.pixels[p], &self.image.pixels[q]) >= 24
        };
        (x > 0 && near(p - 1))
            || (x + 1 < w && near(p + 1))
            || (p >= w && near(p - w))
            || (p + w < self.mask.len() && near(p + w))
    }
}

fn valid(ids: &[u32], n: usize) -> bool {
    !ids.is_empty() && ids.iter().all(|&p| (p as usize) < n)
}

pub fn restore(
    width: usize,
    src: &[u8],
    mask: &[u8],
    wide: &[u8],
    probes: &[u32],
    active: &[u32],
    out: &mut [u32],
) -> Option<usize> {
    restore_selection(width, src, mask, wide, probes, Some(active), out)
}

// Without a separate list, the output starts with the selected positions.
// Copy them only after the first viable boundary prediction. If the fill
// fails, later models still see the original order without rescanning.
pub(crate) fn restore_selection(
    width: usize,
    src: &[u8],
    mask: &[u8],
    wide: &[u8],
    probes: &[u32],
    active: Option<&[u32]>,
    out: &mut [u32],
) -> Option<usize> {
    let paper = Field::new(width, src, mask)?;
    let ids = active.unwrap_or(out);
    if wide.len() != mask.len()
        || ids.len() != out.len()
        || ids.len() > 65536
        || probes.len() > 320
        || !valid(ids, mask.len())
        || !valid(probes, mask.len())
    {
        return None;
    }
    let boundary = Field {
        mask: wide,
        ..paper
    };
    let mut saved = Vec::new();
    let mut attempt = |d| {
        if !boundary.validates(probes, d) {
            return false;
        }
        let ids = active.unwrap_or_else(|| {
            if saved.is_empty() {
                saved.extend_from_slice(out);
            }
            &saved
        });
        paper.fill(ids, d, out)
    };
    for (dx, dy) in AXES[..2].iter().copied() {
        let span = if dx != 0 { width } else { paper.image.height };
        for k in 2..=128.min((span / 3) as isize) {
            if attempt(Some((dx * k, dy * k))) {
                return Some(1);
            }
        }
    }
    Some(usize::from(attempt(None)))
}

// Stash active positions from the front and surrounding pixels from
// the back of a bounded index buffer. Fall back if bounds were stale.
pub fn collect(
    width: usize,
    src: &[u8],
    mask: &[u8],
    wide: &[u8],
    ids: &mut [u32],
    counts: &mut [u32],
) -> Option<usize> {
    let crop = Field::new(width, src, mask)?;
    if wide.len() != mask.len() || counts.len() != 2 || ids.len() > mask.len() {
        return None;
    }
    let (mut head, mut tail) = (0, ids.len());
    // The collar usually contains the mask, but explicit boundaries may
    // differ. Skip a group only when both planes are empty.
    for (index, (core, collar)) in mask.chunks(32).zip(wide.chunks(32)).enumerate() {
        if core
            .iter()
            .zip(collar)
            .fold(0u8, |bits, (&a, &b)| bits | a | b)
            == 0
        {
            continue;
        }
        for (offset, &v) in core.iter().enumerate() {
            let i = index * 32 + offset;
            if v != 0 {
                if crop.image.pixels[i][3] != 255 || head == 65536 {
                    return Some(0);
                }
                if head == tail {
                    return None;
                }
                ids[head] = i as u32;
                head += 1;
            } else if collar[offset] != 0 && crop.image.pixels[i][3] == 255 {
                if head == tail {
                    return None;
                }
                tail -= 1;
                ids[tail] = i as u32;
            }
        }
    }
    if head == 0 || ids.len() - tail < 32 {
        return Some(0);
    }
    ids[tail..].reverse();
    counts.copy_from_slice(&[head as u32, tail as u32]);
    Some(1)
}

pub fn substrate(
    width: usize,
    src: &[u8],
    mask: &[u8],
    prior: &[u8],
    collar: &[u32],
) -> Option<usize> {
    let f = Field::new(width, src, mask)?;
    let pixels = Image::new(width, prior)?.pixels;
    if pixels.len() != mask.len() || !valid(collar, mask.len()) {
        return None;
    }
    let n = collar.len();
    let (mut total, mut outliers, mut edges, mut edge_error) = (0, 0, 0, 0);
    for &id in collar {
        let p = id as usize;
        let e = usize::from(gap(&pixels[p], &f.image.pixels[p]));
        total += e;
        outliers += usize::from(e > 32);
        if f.next_to_ink(p) {
            edges += 1;
            edge_error += e;
        }
    }
    Some(usize::from(
        n >= 32 && total <= 15 * n && outliers * 6 <= n && edge_error <= 24 * edges,
    ))
}

pub fn agrees(width: usize, first: &[u8], second: &[u8], active: &[u32]) -> Option<usize> {
    let (a, tail) = first.as_chunks::<4>();
    let (b, _) = second.as_chunks::<4>();
    if width != active.len()
        || first.len() != second.len()
        || !tail.is_empty()
        || !valid(active, a.len())
    {
        return None;
    }
    let mut total = 0;
    for &id in active {
        let i = id as usize;
        total += usize::from(gap(&a[i], &b[i]));
        if total > active.len() * 16 {
            return Some(0);
        }
    }
    Some(1)
}
