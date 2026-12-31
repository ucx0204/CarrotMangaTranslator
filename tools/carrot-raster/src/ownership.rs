//! Page-space ownership for multiple OCR prompts sharing a balloon.
//! A shortest-path field stays on the detector grid, before any font-
//! specific inset. Unreachable areas use the original geometric comparison.
pub(crate) mod claim_runs;
mod geometry;
use crate::{boundary_distances, reading_layout::owner_paths::Frontier};

#[derive(Clone, Copy)]
struct BoxF {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl BoxF {
    fn read([x, y, w, h]: [f64; 4]) -> Option<Self> {
        if [x, y, w, h].iter().any(|v| !v.is_finite() || v.abs() > 1e8) || w <= 0. || h <= 0. {
            return None;
        }
        Some(Self { x, y, w, h })
    }
    fn middle(self) -> [f64; 2] {
        [self.x + self.w / 2., self.y + self.h / 2.]
    }
    fn contains(self, x: f64, y: f64) -> bool {
        let [cx, cy] = self.middle();
        let dx = (x - cx) / (self.w / 2.).max(0.5);
        let dy = (y - cy) / (self.h / 2.).max(0.5);
        dx * dx + dy * dy <= 1.
    }
}

#[derive(Clone, Copy)]
struct Scale {
    width: usize,
    height: usize,
    offset: [usize; 2],
    x: f64,
    y: f64,
    origin: f64,
}

impl Scale {
    fn seed(self, mut bounds: BoxF, mask: &[u8]) -> Option<usize> {
        bounds.y -= self.origin;
        let [x, y] = bounds.middle();
        let cx = x * self.x;
        let cy = y * self.y;
        // Round the original page coordinate first, then rebase only
        // the storage index. This also preserves equal-distance seeds.
        let [left, top] = self.offset;
        let start_x = left.max((bounds.x * self.x).floor() as usize);
        let start_y = top.max((bounds.y * self.y).floor() as usize);
        let end_x = (left + self.width).min(((bounds.x + bounds.w) * self.x).ceil() as usize);
        let end_y = (top + self.height).min(((bounds.y + bounds.h) * self.y).ceil() as usize);
        let mut found = None;
        let mut best = f64::INFINITY;
        for y in start_y..end_y {
            for x in start_x..end_x {
                let i = (y - top) * self.width + (x - left);
                if mask[i] == 0 {
                    continue;
                }
                let distance = (x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2);
                if distance < best {
                    found = Some(i);
                    best = distance;
                }
            }
        }
        found
    }
    fn column(self, x: f64) -> Option<usize> {
        let col = (x * self.x).floor() - self.offset[0] as f64;
        (col >= 0. && col < self.width as f64).then_some(col as usize)
    }
    fn row(self, y: f64) -> Option<usize> {
        let row = ((y - self.origin) * self.y).floor() - self.offset[1] as f64;
        (row >= 0. && row < self.height as f64).then_some(row as usize)
    }
    fn at(self, x: f64, y: f64) -> Option<usize> {
        Some(self.row(y)? * self.width + self.column(x)?)
    }
}

fn valid_scale(x: f64, y: f64, origin: f64) -> bool {
    x.is_finite() && y.is_finite() && origin.is_finite() && x > 0. && y > 0. && x < 1e8 && y < 1e8
}

/// Write one cost plane and one contiguous distance plane per prompt.
/// All seeds must be distinct and connected. The same outputs can be
/// shared by every participating block without copying their page masks.
pub fn ownership_field(
    logits: &[f32],
    width: usize,
    plan: &[f64],
    costs: &mut [f32],
    distances: &mut [f64],
) -> Option<bool> {
    let n = logits.len();
    if n == 0 || n > 1_000_000 {
        return None;
    }
    let mask: Vec<_> = logits.iter().map(|&v| u8::from(v > 0.)).collect();
    ownership_values(&mask, width, [0, 0], plan, costs, distances)
}

pub(crate) fn ownership_values(
    mask: &[u8],
    width: usize,
    offset: [usize; 2],
    plan: &[f64],
    costs: &mut [f32],
    distances: &mut [f64],
) -> Option<bool> {
    let n = mask.len();
    if distances.len() != n.checked_mul(plan.len().checked_sub(3)? / 4)? {
        return None;
    }
    let seeds = prepare_costs(mask, width, offset, plan, costs)?;
    if seeds.is_empty() {
        return Some(false);
    }
    let mut frontier = Frontier::new();
    for (&seed, plane) in seeds.iter().zip(distances.chunks_exact_mut(n)) {
        frontier.solve(mask, width, costs, seed, plane);
        if seeds.iter().any(|&i| !plane[i].is_finite()) {
            return Some(false);
        }
    }
    Some(true)
}

/// Preserve seed ties and the minimum clearance across both the full
/// distance output and the compact page-layout path. Empty means a
/// missing or duplicate seed, while None declines an invalid plan.
pub(crate) fn prepare_costs(
    mask: &[u8],
    width: usize,
    offset: [usize; 2],
    plan: &[f64],
    costs: &mut [f32],
) -> Option<Vec<usize>> {
    let n = mask.len();
    let (&[x, y, origin], boxes) = plan.split_at_checked(3)? else {
        return None;
    };
    let (boxes, extra) = boxes.as_chunks::<4>();
    if n == 0
        || n > 1_000_000
        || width == 0
        || !n.is_multiple_of(width)
        || offset[0].checked_add(width)? > 1_000_000
        || offset[1].checked_add(n / width)? > 1_000_000
        || costs.len() != n
        || !valid_scale(x, y, origin)
        || !extra.is_empty()
        || !(2..=6).contains(&boxes.len())
    {
        return None;
    }
    let scale = Scale {
        width,
        height: n / width,
        offset,
        x,
        y,
        origin,
    };
    let mut seeds = Vec::with_capacity(boxes.len());
    for &rect in boxes {
        let Some(i) = scale.seed(BoxF::read(rect)?, mask) else {
            return Some(Vec::new());
        };
        if seeds.contains(&i) {
            return Some(Vec::new());
        }
        seeds.push(i);
    }
    if !boundary_distances(mask, width, costs) {
        return None;
    }
    let clearance = seeds
        .iter()
        .map(|&i| f64::from(costs[i]))
        .fold(f64::INFINITY, f64::min)
        .max(1.);
    for c in costs.iter_mut() {
        *c = (1. + (clearance / (f64::from(*c) + clearance * 0.2)).powi(2)) as f32;
    }
    Some(seeds)
}

#[derive(Clone, Copy)]
enum Cells<'a> {
    Paths { costs: &'a [f32], fields: &'a [f64] },
    Claims(&'a [u8]),
}

struct Ownership<'a> {
    scale: Scale,
    cells: Cells<'a>,
    owner: usize,
}

impl<'a> Ownership<'a> {
    fn new(descriptor: &[f64], costs: &'a [f32], fields: &'a [f64]) -> Option<Self> {
        if costs.is_empty() || !fields.len().is_multiple_of(costs.len()) {
            return None;
        }
        Self::read(
            descriptor,
            Cells::Paths { costs, fields },
            costs.len(),
            fields.len() / costs.len(),
        )
    }
    fn claims(descriptor: &[f64], claims: &'a [u8], owners: usize) -> Option<Self> {
        use crate::reading_geometry::claims::UNREACHABLE;
        let field = Self::read(descriptor, Cells::Claims(claims), claims.len(), owners)?;
        if claims.iter().any(|&v| {
            let id = v & 15;
            v != UNREACHABLE && (usize::from(id) > owners || (v >> 4 != 0 && v >> 4 != id))
        }) {
            return None;
        }
        Some(field)
    }
    fn read(descriptor: &[f64], cells: Cells<'a>, n: usize, owners: usize) -> Option<Self> {
        let &[w, h, x, y, origin, owner] = descriptor else {
            return None;
        };
        if !valid_scale(x, y, origin)
            || [w, h, owner]
                .iter()
                .any(|&v| !(0.0..=1e6).contains(&v) || v.fract() != 0.)
        {
            return None;
        }
        let (width, height, owner) = (w as usize, h as usize, owner as usize);
        if n == 0
            || n > 1_000_000
            || width.checked_mul(height)? != n
            || !(2..=6).contains(&owners)
            || owner >= owners
        {
            return None;
        }
        Some(Self {
            scale: Scale {
                width,
                height,
                offset: [0, 0],
                x,
                y,
                origin,
            },
            cells,
            owner,
        })
    }
    fn owns(&self, x: f64, y: f64, gap: f64) -> Option<bool> {
        let index = self.scale.at(x, y)?;
        self.owns_cell(index, gap)
    }
    fn owns_cell(&self, index: usize, gap: f64) -> Option<bool> {
        let (costs, fields) = match self.cells {
            Cells::Claims(bytes) => {
                let packed = bytes[index];
                let claim = if gap == 0. { packed & 15 } else { packed >> 4 };
                return (packed != crate::reading_geometry::claims::UNREACHABLE)
                    .then_some(usize::from(claim) == self.owner + 1);
            }
            Cells::Paths { costs, fields } => (costs, fields),
        };
        let n = costs.len();
        let own = fields[self.owner * n + index];
        if !own.is_finite() {
            return None;
        }
        let gutter = gap * self.scale.x.max(self.scale.y) * f64::from(costs[index]);
        Some(
            fields
                .chunks_exact(n)
                .enumerate()
                .all(|(i, peer)| i == self.owner || own + gutter < peer[index]),
        )
    }
}

struct Shape {
    center: [f64; 2],
    rx: f64,
    ry: f64,
}

pub(crate) fn length(x: f64, y: f64) -> f64 {
    let k = x.abs().max(y.abs());
    if k == 0. {
        return 0.;
    }
    ((x / k).powi(2) + (y / k).powi(2)).sqrt() * k
}

impl Shape {
    fn new(region: BoxF, min: f64, max: f64) -> Self {
        Self {
            center: region.middle(),
            rx: (region.w / 2.).clamp(min, max),
            ry: (region.h / 2.).clamp(min, max),
        }
    }
    fn distance(&self, x: f64, y: f64, scale: f64, weight: f64) -> f64 {
        let dx = x - self.center[0];
        let dy = y - self.center[1];
        length(dx / self.rx, dy / self.ry) * weight + length(dx, dy) / scale * (1. - weight)
    }
}

struct Pair {
    shared: f64,
    weight: f64,
    gap: f64,
    subject: Shape,
    peer: Shape,
}

impl Pair {
    fn new(a: BoxF, b: BoxF, params: [f64; 4], gap: f64) -> Self {
        let [weight, low, high, gutter] = params;
        let shared = (((a.w * a.h).sqrt() + (b.w * b.h).sqrt()) / 4.).max(4.);
        Self {
            shared,
            weight,
            gap: gap * gutter / shared,
            subject: Shape::new(a, shared * low, shared * high),
            peer: Shape::new(b, shared * low, shared * high),
        }
    }
    fn keep(&self, x: f64, y: f64) -> Option<bool> {
        let subject = self.subject.distance(x, y, self.shared, self.weight) + self.gap;
        let other = self.peer.distance(x, y, self.shared, self.weight);
        // Near a non-exact bisector, defer to the host's Math.hypot rather
        // than let a platform-specific rounding difference move a pixel.
        if subject != other && (subject - other).abs() < 1e-12 * subject.max(other).max(1.) {
            return None;
        }
        Some(subject <= other)
    }
}

pub struct Partition<'a> {
    pub source: &'a [u8],
    pub width: usize,
    pub parameters: &'a [f64],
    pub costs: &'a [f32],
    pub fields: &'a [f64],
}

/// A mask-ownership decision is authoritative only for reachable pixels.
/// At a mask edge use the ellipse policy supplied by the same host. The
/// destination is scratch and must be discarded on None.
pub fn partition_mask(partition: Partition<'_>, out: &mut [u8]) -> Option<usize> {
    partition_window(partition, [0, 0], out)
}

pub(crate) fn partition_window(
    partition: Partition<'_>,
    offset: [usize; 2],
    out: &mut [u8],
) -> Option<usize> {
    project_partition(partition, offset, None, out)
}

pub(crate) fn partition_claims(
    width: usize,
    source: &[u8],
    offset: [usize; 2],
    parameters: &[f64],
    claims: &[u8],
    out: &mut [u8],
) -> Option<usize> {
    let part = Partition {
        width,
        source,
        parameters,
        costs: &[],
        fields: &[],
    };
    project_partition(part, offset, Some(claims), out)
}

struct OwnershipPolicy<'a> {
    origin: [f64; 2],
    gap: f64,
    field: Option<Ownership<'a>>,
    competitors: Vec<Pair>,
    overlap: Option<Vec<BoxF>>,
    bounded: bool,
}

impl<'a> OwnershipPolicy<'a> {
    fn read(
        parameters: &[f64],
        offset: [usize; 2],
        costs: &'a [f32],
        fields: &'a [f64],
        claims: Option<&'a [u8]>,
    ) -> Option<Self> {
        if parameters.len() > 1024 || parameters.iter().any(|v| !v.is_finite() || v.abs() > 1e8) {
            return None;
        }
        let (&[x0, y0, gap, full, n, weight, minimum, maximum, gutter], tail) =
            parameters.split_at_checked(9)?
        else {
            return None;
        };
        if n < 0.
            || n.fract() != 0.
            || !matches!(full, 0. | 1.)
            || minimum <= 0.
            || maximum < minimum
            || !(0.0..=1.0).contains(&weight)
            || gap < 0.
        {
            return None;
        }
        let (descriptor, boxes) = tail.split_at_checked(6)?;
        let field = if let Some(bytes) = claims {
            let mut field = Ownership::claims(descriptor, bytes, n as usize + 1)?;
            field.scale.offset = offset;
            Some(field)
        } else if !costs.is_empty() || !fields.is_empty() {
            let mut field = Ownership::new(descriptor, costs, fields)?;
            field.scale.offset = offset;
            Some(field)
        } else if descriptor[0] == 0. {
            None
        } else {
            return None;
        };
        let (records, extra) = boxes.as_chunks::<4>();
        if !extra.is_empty() || n as usize >= records.len() {
            return None;
        }
        let owner = BoxF::read(records[0])?;
        let (peers, ellipses) = records[1..].split_at_checked(n as usize)?;
        let competitors: Vec<_> = peers
            .iter()
            .map(|&p| {
                Some(Pair::new(
                    owner,
                    BoxF::read(p)?,
                    [weight, minimum, maximum, gutter],
                    if full == 1. { gap } else { 0. },
                ))
            })
            .collect::<Option<_>>()?;
        let bubbles: Vec<_> = ellipses
            .iter()
            .map(|&p| BoxF::read(p))
            .collect::<Option<_>>()?;
        Some(Self {
            origin: [x0, y0],
            gap,
            field,
            competitors,
            overlap: (full != 1.).then_some(bubbles),
            bounded: gutter >= 0. && minimum >= 1e-6,
        })
    }
}

fn project_partition(
    partition: Partition<'_>,
    offset: [usize; 2],
    claims: Option<&[u8]>,
    out: &mut [u8],
) -> Option<usize> {
    let Partition {
        source,
        width,
        parameters,
        costs,
        fields,
    } = partition;
    if width == 0
        || source.is_empty()
        || source.len() != out.len()
        || !out.len().is_multiple_of(width)
        || out.len() > 4_000_000
    {
        return None;
    }
    let OwnershipPolicy {
        origin: [x0, y0],
        gap,
        field,
        competitors,
        overlap,
        bounded,
    } = OwnershipPolicy::read(parameters, offset, costs, fields, claims)?;
    out.fill(0);
    if overlap.is_none()
        && width <= 65535
        && let Some(ref field) = field
    {
        return field.project([x0, y0, gap], width, source, &competitors, out);
    }
    let mut clip = geometry::Mask::new([x0, y0], width, source, out);
    // The bounds use nonnegative distances with finite axis ratios.
    // Preserve the exact scalar path for nonstandard plan values.
    if field.is_none() && bounded {
        clip.bounded(&competitors, overlap.as_deref())
    } else {
        clip.exact(
            &competitors,
            overlap.as_deref(),
            field.as_ref().map(|f| (f, gap)),
        )
    }
}

// All source pixels that sample the same detector cell share its vote.
// Merge equal neighbors on the detector row once. Unmapped spans still
// consult the original ellipse rule at each page pixel centre.
// Both projection entry points cap the output width at 65,535 and
// the detector field at one million cells.
struct CellSpan {
    end: u16,
    column: Option<u32>,
}

struct VoteSpan {
    end: u16,
    keep: Option<bool>,
}

struct VoteRow {
    cells: Vec<CellSpan>,
    votes: Vec<VoteSpan>,
    previous: Option<usize>,
}

impl VoteRow {
    fn new(scale: Scale, x0: f64, width: usize) -> Self {
        debug_assert!((1..=u16::MAX as usize).contains(&width));
        let mut cells: Vec<CellSpan> = Vec::with_capacity(width.min(scale.width + 2));
        for x in 0..width {
            let column = scale.column(x0 + x as f64 + 0.5).map(|v| v as u32);
            if let Some(last) = cells.last_mut()
                && last.column == column
            {
                last.end = (x + 1) as u16;
            } else {
                cells.push(CellSpan {
                    end: (x + 1) as u16,
                    column,
                });
            }
        }
        let mut votes = Vec::with_capacity(cells.len());
        votes.push(VoteSpan {
            end: width as u16,
            keep: None,
        });
        Self {
            cells,
            votes,
            previous: None,
        }
    }

    fn row(&mut self, field: &Ownership<'_>, y: f64, gap: f64) -> &[VoteSpan] {
        let next = field.scale.row(y);
        if self.previous != next {
            self.previous = next;
            self.votes.clear();
            for cell in &self.cells {
                let keep = cell
                    .column
                    .zip(next)
                    .and_then(|(x, y)| field.owns_cell(y * field.scale.width + x as usize, gap));
                if let Some(last) = self.votes.last_mut()
                    && last.keep == keep
                {
                    last.end = cell.end;
                } else {
                    self.votes.push(VoteSpan {
                        end: cell.end,
                        keep,
                    });
                }
            }
        }
        &self.votes
    }
}

fn wins(competitors: &[Pair], x: f64, y: f64) -> Option<bool> {
    for pair in competitors {
        if !pair.keep(x, y)? {
            return Some(false);
        }
    }
    Some(true)
}

impl Ownership<'_> {
    fn project(
        &self,
        [x0, y0, gap]: [f64; 3],
        width: usize,
        source: &[u8],
        competitors: &[Pair],
        out: &mut [u8],
    ) -> Option<usize> {
        let mut votes = VoteRow::new(self.scale, x0, width);
        let mut area = 0;
        for (y, (row, target)) in source
            .chunks_exact(width)
            .zip(out.chunks_exact_mut(width))
            .enumerate()
        {
            let v = y0 + y as f64 + 0.5;
            let mut left = 0;
            for span in votes.row(self, v, gap) {
                let end = usize::from(span.end);
                let range = left..end;
                match span.keep {
                    Some(true) => {
                        for (&bit, dst) in row[range.clone()].iter().zip(&mut target[range]) {
                            *dst = u8::from(bit != 0);
                            area += usize::from(bit != 0);
                        }
                    }
                    Some(false) => {}
                    None => {
                        for x in range {
                            if row[x] != 0 && wins(competitors, x0 + x as f64 + 0.5, v)? {
                                target[x] = 1;
                                area += 1;
                            }
                        }
                    }
                }
                left = end;
            }
        }
        Some(area)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projected_cell_votes_preserve_unreachable_and_fractional_edge_pixels() {
        let costs: Vec<_> = (0..83 * 43).map(|i| 1. + (i % 7) as f32).collect();
        let fields: Vec<_> = (0..3 * costs.len())
            .map(|i| {
                if i % 21 == 3 {
                    f64::INFINITY
                } else {
                    (i % 87) as f64
                }
            })
            .collect();
        let source: Vec<_> = (0..379 * 292)
            .map(|i| if i % 5 == 3 { 0 } else { 8 })
            .collect();
        let a = BoxF::read([170., 190., 10., 80.]).unwrap();
        let b = BoxF::read([310., 240., 20., 50.]).unwrap();
        let competitors = [Pair::new(a, b, [0.78, 0.55, 1.8, 1.5], 3.)];
        let mut field =
            Ownership::new(&[83., 43., 0.29, 0.23, 137.5, 2.], &costs, &fields).unwrap();
        field.scale.offset = [12, 5];
        let mut mask = vec![0; source.len()];
        let (x0, y0, gap) = (12.75, 101.875, 3.);
        let mut count = 0;
        assert!(
            field
                .project([x0, y0, gap], 379, &source, &competitors, &mut mask)
                .is_some()
        );
        for (i, &sample) in source.iter().enumerate() {
            let x = x0 + (i % 379) as f64 + 0.5;
            let y = y0 + (i / 379) as f64 + 0.5;
            let kept = sample != 0
                && field
                    .owns(x, y, gap)
                    .unwrap_or_else(|| competitors[0].keep(x, y).unwrap());
            count += usize::from(kept);
            assert_eq!(mask[i], u8::from(kept));
        }
        assert!(count > 0);
    }

    #[test]
    fn connected_seeds_share_one_cost_grid() {
        let mut binary = vec![3.; 48 * 32];
        let mut costs = vec![0.; binary.len()];
        let mut distance = vec![0.; binary.len() * 2];
        let plan = [1., 1., 100., 6., 108., 8., 8., 30., 108., 8., 8.];
        assert_eq!(
            ownership_field(&binary, 48, &plan, &mut costs, &mut distance),
            Some(true)
        );
        assert_eq!(distance[11 * 48 + 9], 0.);
        let f = Ownership::new(&[48., 32., 1., 1., 100., 0.], &costs, &distance).unwrap();
        assert_eq!(f.owns(10., 111., 2.), Some(true));
        assert_eq!(f.owns(33., 111., 2.), Some(false));
        assert_eq!(f.owns(10., 98., 2.), None);
        for y in 0..32 {
            binary[y * 48 + 23] = -1.;
        }
        assert_eq!(
            ownership_field(&binary, 48, &plan, &mut costs, &mut distance),
            Some(false)
        );
        assert_eq!(
            ownership_field(&binary, 48, &plan, &mut costs, &mut distance[1..]),
            None
        );
    }
    #[test]
    fn full_and_overlap_have_different_scope() {
        let src = vec![1; 40 * 20];
        let mut out = vec![0; src.len()];
        let mut p = vec![
            0., 0., 2., 1., 1., 0.78, 0.55, 1.8, 1.5, 0., 0., 0., 0., 0., 0., 4., 5., 10., 10.,
            26., 5., 10., 10.,
        ];
        let mut run = |plan: &[f64]| {
            partition_mask(
                Partition {
                    source: &src,
                    width: 40,
                    parameters: plan,
                    costs: &[],
                    fields: &[],
                },
                &mut out,
            )
        };
        assert!(run(&p).unwrap() < 400);
        p[3] = 0.;
        assert_eq!(run(&p), Some(800));
        p.extend_from_slice(&[15., 0., 25., 20.]);
        assert!(run(&p).unwrap() < 800);
        p[6] = 2.;
        assert_eq!(run(&p), None);
    }
}
