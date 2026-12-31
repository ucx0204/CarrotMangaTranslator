//! Keep detector coordinates, grid ownership and the padded reading
//! rectangle distinct. All ratio policies are supplied by the host.
use super::super::grid::{Grid, Mask};

#[derive(Clone, Copy)]
pub(super) struct Page<'a> {
    pub grid: Grid,
    pub size: [f64; 2],
    pub peer: &'a [f64; 13],
    pub dialogue: &'a [f64; 4],
    pub composite: &'a [f64; 5],
    pub sparse: &'a [f64; 5],
    pub effect: &'a [f64; 15],
}

impl<'a> Page<'a> {
    pub fn read(width: usize, words: &'a [f64]) -> Option<Self> {
        if words
            .iter()
            .any(|v| !v.is_finite() || *v < 0. || *v > 1_000_000.)
        {
            return None;
        }
        let (&[height, w, h], limits) = words.split_first_chunk()?;
        if height.fract() != 0. || w < 1. || h < 1. {
            return None;
        }
        let grid = Grid::new(width, height as usize)?;
        let (peer, limits) = limits.split_first_chunk()?;
        let (dialogue, limits) = limits.split_first_chunk()?;
        let (composite, limits) = limits.split_first_chunk()?;
        let (sparse, limits) = limits.split_first_chunk()?;
        let effect = limits.try_into().ok()?;
        Some(Self {
            grid,
            size: [w, h],
            peer,
            dialogue,
            composite,
            sparse,
            effect,
        })
    }

    pub fn ink_density(self, area: usize, bounds: Bounds) -> f64 {
        let [pw, ph] = self.size;
        let grid_area =
            bounds.area() * (self.grid.width as f64 / pw) * (self.grid.height as f64 / ph);
        area as f64 / grid_area.max(1.)
    }

    pub fn fraction(self, bounds: Bounds) -> f64 {
        bounds.area() / (self.size[0] * self.size[1]).max(1.)
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Bounds(pub [f64; 4]);

impl Bounds {
    pub fn extent(self, axis: usize) -> f64 {
        self.0[axis + 2] - self.0[axis]
    }

    pub fn area(self) -> f64 {
        self.extent(0).max(0.) * self.extent(1).max(0.)
    }

    pub fn join(self, other: Self) -> Self {
        let [a, b, c, d] = self.0;
        let [l, t, r, h] = other.0;
        Self([a.min(l), b.min(t), c.max(r), d.max(h)])
    }

    pub fn pad(self, [w, h]: [f64; 2], amount: f64) -> Self {
        let [l, t, r, b] = self.0;
        Self([
            (l - amount).max(0.),
            (t - amount).max(0.),
            (r + amount).min(w),
            (b + amount).min(h),
        ])
    }

    pub fn common(self, other: Self, axis: usize) -> f64 {
        let start = self.0[axis].max(other.0[axis]);
        let end = self.0[axis + 2].min(other.0[axis + 2]);
        end - start
    }

    pub fn gap(self, other: Self, axis: usize) -> f64 {
        (-self.common(other, axis)).max(0.)
    }

    pub fn overlap(self, other: Self, axis: usize) -> f64 {
        self.common(other, axis).max(0.) / self.extent(axis).min(other.extent(axis)).max(1.)
    }

    pub fn intersection(self, other: Self) -> f64 {
        self.common(other, 0).max(0.) * self.common(other, 1).max(0.)
    }

    pub fn contained(self, outer: Self) -> f64 {
        self.intersection(outer) / self.area().max(1.)
    }

    pub fn iou(self, other: Self) -> f64 {
        let common = self.intersection(other);
        common / (self.area() + other.area() - common).max(1.)
    }

    pub fn contains(self, x: f64, y: f64) -> bool {
        let [left, top, right, bottom] = self.0;
        x >= left && y >= top && x < right && y < bottom
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Text,
    Sound,
    Bubble,
    Panel,
}

#[derive(Clone, Copy)]
pub(super) struct Proposal<'a> {
    pub id: usize,
    pub mask: Mask<'a>,
    pub kind: Kind,
    pub drawing: bool,
    pub verified: bool,
    pub paired: bool,
    pub score: f64,
    pub detector: Bounds,
    pub bounds: Bounds,
    pub tails: &'a [[f64; 7]],
}

impl<'a> Proposal<'a> {
    pub fn with_mask(self, mask: Mask<'a>, page: Page<'_>) -> Self {
        let [w, h] = page.size;
        let rect = mask.rect;
        let x = |v| v as f64 / page.grid.width as f64 * w;
        let y = |v| v as f64 / page.grid.height as f64 * h;
        Self {
            mask,
            bounds: Bounds([x(rect.x), y(rect.y), x(rect.x + rect.w), y(rect.y + rect.h)]),
            tails: &[],
            ..self
        }
    }

    pub fn centroid(self, page: Page<'_>) -> [f64; 2] {
        let mass = self.mask.area.max(1) as f64;
        let grid = [page.grid.width, page.grid.height];
        std::array::from_fn(|i| (self.mask.sums[i] / mass + 0.5) / grid[i] as f64 * page.size[i])
    }

    pub fn center_in(self, other: Self, page: Page<'_>) -> bool {
        let at = |i: usize, dim: usize| {
            let center = (self.bounds.0[i] + self.bounds.0[i + 2]) / 2.;
            ((center / page.size[i] * dim as f64).floor() as usize).min(dim - 1)
        };
        other
            .mask
            .at(at(0, page.grid.width), at(1, page.grid.height))
    }

    pub fn inside(self, other: Self) -> f64 {
        self.mask.overlap(other.mask) as f64 / self.mask.area.max(1) as f64
    }

    // Shared by peer-tail ownership, duplicate groups and the final
    // dialogue union. The last gate applies only to two free proposals.
    pub fn duplicate(self, other: Self, free: bool, page: Page<'_>) -> bool {
        let [_, min_overlap, protruding, nested] = *page.dialogue;
        let a = self.bounds;
        let b = other.bounds;
        let smaller = a.area().min(b.area()).max(1.);
        let containment = a.intersection(b) / smaller;
        let iou = a.iou(b);
        if containment < 0.8 && iou < 0.65 {
            return false;
        }
        let ratio = smaller / a.area().max(b.area()).max(1.);
        let overlap = self.mask.overlap(other.mask) as f64
            / self.mask.area.min(other.mask.area).max(1) as f64;
        (iou >= 0.65 && overlap >= min_overlap)
            || (containment >= 0.8 && overlap >= protruding)
            || (containment >= 0.95 && ratio <= nested && overlap >= 0.25)
            || (free && containment >= 0.9 && overlap >= min_overlap)
    }
}

/// Each record begins with its original detection slot and untouched
/// detector metadata, followed by one seven-value mask observation and
/// optional tail observations in the public text_mask format.
pub(super) fn proposals<'a>(
    page: Page<'_>,
    packed: &'a [u8],
    mut rows: &'a [f64],
) -> Option<Vec<Proposal<'a>>> {
    let grid = page.grid;
    let count = packed.len() / grid.plane;
    if !(1..=160).contains(&count)
        || !packed.len().is_multiple_of(grid.plane)
        || rows.len() > count * (10 + 707)
        || rows.iter().any(|v| !v.is_finite())
    {
        return None;
    }
    let mut parsed = Vec::with_capacity(count);
    let mut next = 0;
    while !rows.is_empty() {
        let (
            &[
                slot,
                kind,
                score,
                drawing,
                verification,
                l,
                t,
                r,
                b,
                entries,
            ],
            rest,
        ) = rows.split_first_chunk()?;
        if slot.fract() != 0.
            || slot < next as f64
            || slot >= count as f64
            || entries.fract() != 0.
            || !(1.0..=101.).contains(&entries)
            || !matches!(drawing, 0. | 1.)
            || !matches!(verification, 0. | 1. | 2.)
            || !(0.0..=1.0).contains(&score)
        {
            return None;
        }
        let id = slot as usize;
        next = id + 1;
        let kind = match kind {
            0. => Kind::Text,
            1. => Kind::Sound,
            2. => Kind::Bubble,
            3. => Kind::Panel,
            _ => return None,
        };
        let (observations, tail) = rest.split_at_checked(entries as usize * 7)?;
        rows = tail;
        let mask = Mask::read(
            grid,
            &packed[id * grid.plane..next * grid.plane],
            &observations[..7],
        )?;
        let detector = Bounds([l, t, r, b]);
        let proposal = Proposal {
            id,
            mask,
            kind,
            drawing: drawing == 1.,
            verified: verification != 0.,
            paired: verification == 2.,
            score,
            detector,
            bounds: detector,
            tails: &[],
        };
        parsed.push(Proposal {
            tails: observations[7..].as_chunks::<7>().0,
            ..proposal.with_mask(mask, page)
        });
    }
    Some(parsed)
}
