//! Separate repeated background lettering from balloons, characters, and
//! sky. Keep trusted white interiors distinct from shaded open components.
//! All masks and ink coordinates here are local to a single approved frame.
use crate::{
    Component,
    components::{Neighbors, Run, plane, scan},
    masks::{distances, expand_chamfer},
    ownership::length,
};

pub(crate) fn points(runs: &[Run]) -> impl Iterator<Item = usize> + '_ {
    runs.iter().flat_map(|r| r.range())
}

pub(crate) fn paint(mask: &mut [u8], runs: &[Run]) {
    for run in runs {
        mask[run.range()].fill(1)
    }
}

pub(crate) struct Background<'a> {
    pub w: usize,
    pub h: usize,
    pub gray: &'a [u8],
    pub protected: &'a [u8],
    pub nib: f64,
}

impl<'a> Background<'a> {
    pub(crate) fn new(w: usize, gray: &'a [u8], protected: &'a [u8], nib: f64) -> Option<Self> {
        if w < 70
            || gray.len() > 2_000_000
            || !gray.len().is_multiple_of(w)
            || gray.len() / w < 70
            || gray.len() != protected.len()
            || !(1.0..=1024.0).contains(&nib)
        {
            return None;
        }
        let h = gray.len() / w;
        if nib > w.min(h) as f64 {
            return None;
        }
        Some(Self {
            w,
            h,
            gray,
            protected,
            nib,
        })
    }

    fn tinted_edge(&self, p: Component) -> bool {
        let r = (self.nib * 0.33).ceil() as usize;
        let mut light = 0;
        let mut tint = 0;
        let bounds = p.padded(self.w, self.h, r);
        for y in bounds.rows() {
            let row = &self.gray[y * self.w..][..self.w];
            for (x, &g) in row.iter().enumerate().skip(bounds.x).take(bounds.w) {
                if x >= p.left && x < p.right && y >= p.top && y < p.bottom {
                    continue;
                }

                light += usize::from(g >= 170);
                tint += usize::from((170..=244).contains(&g));
            }
        }
        tint as f64 > self.nib && tint as f64 > light as f64 * 0.25
    }

    fn supported(&self, p: Component, runs: &[Run], centers: &[[f64; 2]]) -> bool {
        let n = self.nib;
        let area = p.area as f64;
        if p.width().max(p.height()) as f64 > n * 15. || area > n * n * 44. {
            return false;
        }
        let (mut fibers, mut black) = (0, 0);
        for i in points(runs) {
            let g = self.gray[i];
            fibers += usize::from((42..=132).contains(&g));
            black += usize::from(g < 55);
        }
        if (black as f64) < area * 0.57 {
            return false;
        }
        for &[x, y] in centers {
            let (x, y) = (x.round() as usize, y.round() as usize);
            if p.rect().contains(x, y, 0)
                && runs.iter().any(|r| r.range().contains(&(y * self.w + x)))
            {
                return true;
            }
        }
        if (fibers as f64) < area * 0.04 || (black as f64) < area * 0.63 || area > n * n * 1.38 {
            return false;
        }
        let cx = p.left as f64 + p.width() as f64 / 2.;
        let cy = p.top as f64 + p.height() as f64 / 2.;
        centers
            .iter()
            .any(|&[x, y]| length(x - cx, y - cy) < 3.25 * n)
            && self.tinted_edge(p)
    }

    // Fill scratches then detach the thick brush core from narrow rules.
    fn core(&self, centers: &[[f64; 2]], radius: f64) -> Option<(Vec<u8>, Vec<u8>)> {
        let gap = (self.nib * 0.07).round().max(1.);
        let dark: Vec<_> = self.gray.iter().map(|&g| u8::from(g <= 119)).collect();
        let mut solid = shrink(expand_chamfer(&dark, self.w, gap)?, self.w, radius + gap)?;
        let mut parts = expand_chamfer(&solid, self.w, radius)?;
        let minimum = 10.max((self.nib * self.nib * 0.13) as usize);
        let mut core = plane(parts.len())?;
        scan(&mut parts, self.w, Neighbors::Eight, minimum, |p, runs| {
            if self.supported(p, runs, centers) {
                paint(&mut core, runs)
            }
            Some(())
        })?;
        for (v, &c) in solid.iter_mut().zip(&core) {
            *v &= c
        }
        Some((core, solid))
    }

    fn marks(&self, centers: &[[f64; 2]], border: &[u8]) -> Option<Vec<u8>> {
        let r = (self.nib * 0.2).round().max(2.);
        let (mut core, solid) = self.core(centers, r)?;
        let mut edges = expand_chamfer(&core, self.w, r + 2.)?;
        for (i, v) in edges.iter_mut().enumerate() {
            *v &= u8::from(border[i] == 0 && self.gray[i] < 143);
        }
        core.fill(0);
        scan(&mut edges, self.w, Neighbors::Eight, 2, |_, runs| {
            if points(runs).any(|i| solid[i] != 0) {
                paint(&mut core, runs)
            }
            Some(())
        })?;
        let mut ink = expand_chamfer(&core, self.w, 1.5)?;
        for (i, v) in ink.iter_mut().enumerate() {
            *v &= u8::from(self.protected[i] == 0 && border[i] == 0);
        }
        Some(ink)
    }

    fn interiors(&self, radius: f64) -> Option<Interiors> {
        let excluded: Vec<_> = self
            .gray
            .iter()
            .zip(self.protected)
            .map(|(&g, &p)| u8::from(g < 169 || p != 0))
            .collect();
        let mut islands = expand_chamfer(&excluded, self.w, radius)?;
        for x in &mut islands {
            *x ^= 1
        }
        let n = self.nib;
        let mut parts = Interiors {
            front: plane(islands.len())?,
            sky: vec![],
            compact: vec![],
        };
        scan(
            &mut islands,
            self.w,
            Neighbors::Eight,
            (0.5 * n * n).ceil() as usize,
            |p, runs| {
                let tint = points(runs).filter(|&i| self.gray[i] < 248).count();
                if (tint as f64) < p.area as f64 * 0.13 {
                    paint(&mut parts.front, runs);
                    if p.area as f64 >= 0.68 * p.width() as f64 * p.height() as f64
                        && p.width().min(p.height()) as f64 >= 4. * n
                    {
                        parts.compact.push((p, runs.to_vec()));
                    }
                } else {
                    parts.sky.push((p, runs.to_vec()))
                }
                Some(())
            },
        )?;
        Some(parts)
    }

    fn visible(
        &self,
        parts: &Interiors,
        border: &[u8],
        ink: &[u8],
        distance: &[f32],
        r: f64,
        open: &mut [u8],
    ) -> Option<bool> {
        // Only let paper with enough direct contact support the removed ink.
        open.fill(0);
        for (p, runs) in &parts.sky {
            let contacts = points(runs)
                .filter(|&i| f64::from(distance[i]) < r + 1.6)
                .count();
            if contacts as f64 > (p.area as f64).sqrt() * 0.42 {
                paint(open, runs)
            }
        }
        let air = expand_chamfer(open, self.w, r)?;
        let (mut marks, mut sky, mut shaded, mut edges, mut touching) = (0, 0, 0, 0, 0);
        for i in 0..ink.len() {
            let paper = air[i] != 0 && self.protected[i] == 0 && self.gray[i] >= 150;
            open[i] = u8::from(border[i] == 0 && (ink[i] != 0 || paper));
            if ink[i] != 0 {
                marks += 1usize;
                continue;
            }
            sky += usize::from(open[i]);
            shaded += usize::from(open[i] != 0 && self.gray[i] < 242);
            if distance[i] < 1.5 {
                edges += 1usize;
                touching += usize::from(open[i])
            }
        }
        let (count, marks, sky) = (ink.len() as f64, marks as f64, sky as f64);
        Some(
            marks > count * 0.05
                && marks < count * 0.34
                && sky > 0.73 * marks
                && shaded as f64 > 0.35 * sky
                && touching as f64 > edges as f64 * 0.43,
        )
    }

    /// Estimate visible glyph paper before promoting any fringe. Adjacent
    /// glyphs may overlap but their exposure tests are independent.
    pub(crate) fn measure(&self, open: &[u8], cells: &[[f64; 4]], measurements: &mut [f64]) {
        for (&[x, y, w, h], pair) in cells.iter().zip(measurements.as_chunks_mut::<2>().0) {
            let left = x.round() as usize;
            let right = self.w.min((x + w).round() as usize);
            let top = y.round() as usize;
            let bottom = self.h.min((y + h).round() as usize);
            let (mut count, mut light, mut sum) = (0u32, 0u32, 0u32);
            if left < right {
                for y in top..bottom {
                    let row = y * self.w + left..y * self.w + right;
                    for (&bit, &g) in open[row.clone()].iter().zip(&self.gray[row]) {
                        if bit == 0 {
                            continue;
                        }
                        count += 1;
                        if g > 156 {
                            light += 1;
                            sum += u32::from(g)
                        }
                    }
                }
            }
            pair[0] = (f64::from(count) / (w * h)).min(1.);
            pair[1] = if light == 0 {
                255.
            } else {
                (f64::from(sum) / f64::from(light)).round()
            };
        }
    }
}

pub(crate) fn shrink(mut mask: Vec<u8>, width: usize, r: f64) -> Option<Vec<u8>> {
    for v in &mut mask {
        *v ^= 1
    }
    let mut out = expand_chamfer(&mask, width, r)?;
    for v in &mut out {
        *v ^= 1
    }
    Some(out)
}

type Island = (Component, Vec<Run>);
struct Interiors {
    front: Vec<u8>,
    sky: Vec<Island>,
    compact: Vec<Island>,
}

struct Outline<'a> {
    gray: &'a [u8],
    protected: &'a [u8],
    border: &'a [u8],
    front: &'a [u8],
    ink: &'a [u8],
    distance: &'a [f32],
    guard: f64,
    pad: usize,
}

impl Outline<'_> {
    // Coordinates are at least pad+3 from all four edges. Following a ray
    // can neither wrap to the next row nor walk off the frame.
    fn trace(&self, start: usize, step: isize) -> Option<(usize, usize, f64)> {
        let at = |k: usize| start.wrapping_add_signed(k as isize * step);
        let mut j = 1;
        while j <= self.pad && self.gray[at(j)] >= 169 {
            j += 1
        }
        if j > self.pad {
            return None;
        }
        let mut darkest = 255;
        let mut mass = 0.;
        while j <= self.pad + 2 {
            let index = at(j);
            let g = self.gray[index];
            if g >= 169 || self.ink[index] != 0 {
                break;
            }
            darkest = darkest.min(g);
            mass += 1. - f64::from(g) / 230.;
            j += 1;
        }
        (darkest <= 114 && j <= self.pad + 2).then(|| (at(j - 1), at(j), mass))
    }

    fn fringe(&self, part: &Island, w: usize, fringe: &mut Vec<usize>) {
        let (p, runs) = part;
        let h = self.gray.len() / w;
        let keep = fringe.len();
        let (mut seen, mut thin) = (0usize, 0usize);
        for i in points(runs) {
            let (x, y) = (i % w, i / w);
            if x.min(y).min(w - x - 1).min(h - y - 1) < self.pad + 3 {
                continue;
            }
            for step in [1, -1, w as isize, -(w as isize)] {
                if self.front[i.wrapping_add_signed(step)] != 0 {
                    continue;
                }
                let Some((end, next, mass)) = self.trace(i, step) else {
                    continue;
                };
                if self.ink[next] != 0 {
                    if self.protected[end] == 0 && self.border[end] == 2 && self.gray[end] < 143 {
                        fringe.push(end);
                    }
                } else {
                    let outside = self.gray[next.wrapping_add_signed(step)];
                    if self.border[end] != 0
                        && self.distance[end] > 2.
                        && self.protected[next] == 0
                        && self.gray[next] >= 181
                        && (181..248).contains(&outside)
                    {
                        seen += 1;
                        thin += usize::from(mass < self.guard * 0.58);
                    }
                }
            }
        }
        if seen as f64 <= (p.width() + p.height()) as f64 * 0.4 || thin as f64 <= seen as f64 * 0.85
        {
            fringe.truncate(keep)
        }
    }
}

pub(crate) fn cell_bounds<'a>(values: &'a [f64], stats: &[f64]) -> Option<&'a [[f64; 4]]> {
    let (cells, tail) = values.as_chunks::<4>();
    if !tail.is_empty()
        || cells.is_empty()
        || cells.len() > 160
        || stats.len() != cells.len() * 2
        || cells.iter().any(|&[x, y, w, h]| {
            !x.is_finite()
                || !y.is_finite()
                || !(w > 0. && h > 0. && w.is_finite() && h.is_finite())
        })
    {
        return None;
    }
    Some(cells)
}

/// Geometry is nib, centre count, coordinate pairs and four values per
/// placement box. A negative status requests the portable implementation.
pub fn layers(
    w: usize,
    gray: &[u8],
    protected: &[u8],
    geometry: &[f64],
    ink: &mut [u8],
    open: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    let (&[nib, count], values) = geometry.split_first_chunk::<2>()?;
    let field = Background::new(w, gray, protected, nib)?;
    if !(9.0..=1024.).contains(&nib)
        || !(1.0..=280.).contains(&count)
        || count.fract() != 0.
        || ink.len() != gray.len()
        || open.len() != gray.len()
    {
        return None;
    }
    let (centers, cells) = values.split_at_checked(count as usize * 2)?;
    let centers = centers.as_chunks::<2>().0;
    if centers
        .iter()
        .any(|&[x, y]| !(0.0..w as f64).contains(&x) || !(0.0..field.h as f64).contains(&y))
    {
        return None;
    }
    let cells = cell_bounds(cells, stats)?;
    let radius = (nib * 0.16).round().max(2.);
    let guard = (nib * 0.21).max(3.);
    let parts = field.interiors(radius)?;
    let mut border = plane(gray.len())?;
    for (slot, d) in border.iter_mut().zip(distances(&parts.front, w)?) {
        let d = f64::from(d);
        if d <= radius + guard {
            *slot = if d > radius + 0.71 * guard { 2 } else { 1 }
        }
    }
    ink.copy_from_slice(&field.marks(centers, &border)?);
    let distance = distances(ink, w)?;
    if !field.visible(&parts, &border, ink, &distance, radius, open)? {
        return Some(0);
    }
    field.measure(open, cells, stats);
    let mut fringe = Vec::new();
    let outline = Outline {
        gray,
        protected,
        border: &border,
        front: &parts.front,
        ink,
        distance: &distance,
        guard,
        pad: (radius + guard).ceil() as usize,
    };
    for part in &parts.compact {
        outline.fringe(part, w, &mut fringe)
    }
    for i in fringe {
        ink[i] = 1;
        open[i] = 1
    }
    Some(1)
}
