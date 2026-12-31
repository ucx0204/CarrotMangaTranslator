//! Layout of erased pen samples. Extents require only two ranks on
//! each axis. A run is stably ordered once, then split recursively in
//! that order without re-sorting or copying the individual point sets.

type Point = [f64; 2];
const LIMIT: usize = 262144;

fn read(values: &[f64]) -> Option<&[Point]> {
    let (p, tail) = values.as_chunks::<2>();
    if p.is_empty()
        || p.len() > LIMIT
        || !tail.is_empty()
        || values
            .iter()
            .any(|&v| !v.is_finite() || v.abs() > 1e8 || v.to_bits() == (-0.0f64).to_bits())
    {
        return None;
    }
    Some(p)
}

pub(crate) fn trim_range(axis: &mut [f64], trim: f64) -> (f64, f64) {
    let last = axis.len() - 1;
    let rank = (axis.len() as f64 * trim).floor() as usize;
    let (_, left, rest) = axis.select_nth_unstable_by(rank, f64::total_cmp);
    if last == rank * 2 {
        return (*left, *left);
    }
    let (_, right, _) = rest.select_nth_unstable_by(last - 2 * rank - 1, f64::total_cmp);
    (*left, *right)
}

struct Field<'a> {
    points: &'a [Point],
    order: Vec<u32>,
    coords: Vec<f64>,
}

impl<'a> Field<'a> {
    fn new(points: &'a [Point]) -> Self {
        Self {
            points,
            order: (0..points.len() as u32).collect(),
            coords: Vec::with_capacity(points.len()),
        }
    }
    fn extent(&mut self, part: Part, t: f64) -> [f64; 4] {
        let mut axis = |a: usize| {
            self.coords.clear();
            self.coords.extend(
                self.order[part.from..part.to]
                    .iter()
                    .map(|&i| self.points[i as usize][a]),
            );
            trim_range(&mut self.coords, t)
        };
        let (x, right) = axis(0);
        let (y, bottom) = axis(1);
        [x, y, right - x, bottom - y]
    }
    fn weight(&mut self, part: Part) -> f64 {
        let [_, _, w, h] = self.extent(part, 0.056);
        w * h
    }
    fn all(&self) -> Part {
        Part {
            from: 0,
            to: self.points.len(),
        }
    }
    fn sort(&mut self, part: Part, axis: usize) {
        let p = self.points;
        self.order[part.from..part.to]
            .sort_by(|&a, &b| p[a as usize][axis].total_cmp(&p[b as usize][axis]));
    }
    fn divide(&self, part: Part, axis: usize, span: f64, share: f64) -> (Part, Part, f64) {
        let n = part.len();
        let at = |index: usize| self.points[self.order[part.from + index] as usize][axis];
        let pad = 1.max((n as f64 * 0.019) as usize);
        let trim = pad.max((n as f64 * 0.145) as usize);
        let mut best = 0.0;
        let mut gap = 0.0;
        let mut split = part.from;
        for i in trim..n.saturating_sub(trim) {
            let width = (at(i + pad) - at(i - pad)) / span;
            let error = i as f64 / n as f64 - share;
            let merit = (width + 0.075) / (1.0 + 31.0 * error * error);
            if merit > best {
                best = merit;
                gap = width;
                split = part.from + i;
            }
        }
        (
            Part { to: split, ..part },
            Part {
                from: split,
                ..part
            },
            gap,
        )
    }
    fn split(&self, part: Part, axis: usize, span: f64, count: usize, out: &mut Vec<Part>) {
        if count == 1 {
            out.push(part);
            return;
        }
        let n = count / 2;
        let (left, right, _) = self.divide(part, axis, span, n as f64 / count as f64);
        self.split(left, axis, span, n, out);
        self.split(right, axis, span, count - n, out);
    }
    fn run(&mut self, part: Part, axis: usize, span: f64, count: usize, out: &mut Vec<Part>) {
        // A single point group retains original order for downstream
        // moment calculations and stable ties on a different axis.
        if count > 1 {
            self.sort(part, axis);
        }
        self.split(part, axis, span, count, out);
    }
    fn scatter(&mut self, plan: Plan) -> Option<Vec<Part>> {
        let Plan { count, axis, span } = plan;
        let mut out = Vec::with_capacity(count);
        let across = 1 - axis;
        let all = self.all();
        self.sort(all, across);
        let (before, after, gap) = self.divide(all, across, span[across], 0.5);
        if gap < 0.12 {
            // The unsuccessful cross-track split must not change the
            // original tie order on the primary axis.
            for (i, v) in self.order.iter_mut().enumerate() {
                *v = i as u32;
            }
            self.run(all, axis, span[axis], count, &mut out);
        } else {
            let first = self.weight(before);
            let total = first + self.weight(after);
            if total == 0.0 {
                return None;
            }
            let share = count as f64 * first / total;
            let n = ((share.floor() as usize) + usize::from(share - share.floor() >= 0.5))
                .clamp(1, count - 1);
            self.run(before, 0, span[0], n, &mut out);
            self.run(after, 0, span[0], count - n, &mut out);
            if axis == 1 {
                out.reverse();
            }
        }
        let min = self.points.len() as f64 * 0.22 / count as f64;
        out.iter()
            .all(|part| part.len() as f64 >= min)
            .then_some(out)
    }

    fn ordered_boxes(&mut self, groups: &[Part], axis: usize, pace: f64) -> Option<Vec<[f64; 4]>> {
        let mut end = f64::NEG_INFINITY;
        let mut boxes = Vec::with_capacity(groups.len());
        for &part in groups {
            let rect = self.extent(part, 0.08);
            let center = rect[axis] + rect[axis + 2] / 2.;
            if center < end + pace * 0.28 {
                return None;
            }
            end = center;
            boxes.push(rect);
        }
        Some(boxes)
    }
}

#[derive(Clone, Copy)]
struct Part {
    from: usize,
    to: usize,
}

impl Part {
    fn len(self) -> usize {
        self.to - self.from
    }
}

struct Plan {
    count: usize,
    axis: usize,
    span: Point,
}

impl Plan {
    fn read(count: usize, layout: &[f64]) -> Option<Self> {
        let &[w, h, axis] = layout else {
            return None;
        };
        if !(2..=256).contains(&count)
            || !matches!(axis, 0.0 | 1.0)
            || ![w, h].iter().all(|&v| v.is_finite() && v > 0.0)
        {
            return None;
        }
        Some(Self {
            count,
            axis: axis as usize,
            span: [w, h],
        })
    }
}

pub fn extent(count: usize, values: &[f64], config: &[f64], out: &mut [f64]) -> Option<usize> {
    let &[trim] = config else {
        return None;
    };
    let points = read(values)?;
    if count != points.len() || out.len() != 4 || !(0.0..0.5).contains(&trim) {
        return None;
    }
    out.copy_from_slice(&bounds(points, trim));
    Some(1)
}

pub(crate) fn bounds(points: &[Point], trim: f64) -> [f64; 4] {
    let mut coords = Vec::with_capacity(points.len());
    let mut out = [0.; 4];
    for d in 0..2 {
        coords.clear();
        coords.extend(points.iter().map(|p| p[d]));
        let (start, end) = trim_range(&mut coords, trim);
        out[d] = start;
        out[d + 2] = end - start;
    }
    out
}

/// Try separate tracks first. Two long stems in one glyph can produce
/// a false gutter, so allow a second split in reading order.
pub(crate) fn frames(
    points: &[Point],
    span: Point,
    count: usize,
    vertical: bool,
) -> Option<Vec<[f64; 4]>> {
    let extent = bounds(points, 0.012);
    if extent[2] < span[0] * 0.28 || extent[3] < span[1] * 0.215 {
        return None;
    }
    if count == 1 {
        return Some(vec![extent]);
    }
    if points.len() < 22 * count {
        return None;
    }
    let axis = usize::from(vertical);
    let pace = extent[axis + 2] / count as f64;
    let mut field = Field::new(points);
    let plan = Plan { count, axis, span };
    if let Some(parts) = field.scatter(plan)
        && let Some(boxes) = field.ordered_boxes(&parts, axis, pace)
    {
        return Some(boxes);
    }
    for (i, slot) in field.order.iter_mut().enumerate() {
        *slot = i as u32;
    }
    let mut groups = Vec::with_capacity(count);
    field.run(field.all(), axis, span[axis], count, &mut groups);
    let min = 0.22 * points.len() as f64 / count as f64;
    if groups.iter().any(|part| (part.len() as f64) < min) {
        return None;
    }
    field.ordered_boxes(&groups, axis, pace)
}

pub fn clusters(count: usize, values: &[f64], config: &[f64], out: &mut [f64]) -> Option<usize> {
    let plan = Plan::read(count, config)?;
    let points = read(values)?;
    if out.len() != count * 4 || points.len() < 22 * count {
        return None;
    }
    let mut field = Field::new(points);
    let Some(groups) = field.scatter(plan) else {
        return Some(0);
    };
    for (rect, part) in out.as_chunks_mut::<4>().0.iter_mut().zip(groups) {
        rect.copy_from_slice(&field.extent(part, 0.08));
    }
    Some(count)
}

pub fn split(count: usize, values: &[f64], config: &[f64], out: &mut [u32]) -> Option<usize> {
    let plan = Plan::read(count, config)?;
    let points = read(values)?;
    if out.len() != count + points.len() {
        return None;
    }
    let mut field = Field::new(points);
    let mut groups = Vec::with_capacity(count);
    field.run(
        field.all(),
        plan.axis,
        plan.span[plan.axis],
        count,
        &mut groups,
    );
    let (sizes, indices) = out.split_at_mut(count);
    for (v, part) in sizes.iter_mut().zip(groups) {
        *v = part.len() as u32;
    }
    indices.copy_from_slice(&field.order);
    Some(count)
}

pub fn press(count: usize, values: &[f64], config: &[f64], out: &mut [f64]) -> Option<usize> {
    let &[y, pitch, span, center] = config else {
        return None;
    };
    let points = read(values)?;
    if points.len() != count || out.len() != 2 || config.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let mut xs: Vec<_> = points
        .iter()
        .filter(|p| (p[1] - y).abs() < pitch * 0.48)
        .map(|p| p[0])
        .collect();
    if xs.len() < 8 {
        out.copy_from_slice(&[center, span]);
    } else {
        let (left, right) = trim_range(&mut xs, 0.035);
        let mid = xs.len() / 2;
        let (_, median, _) = xs.select_nth_unstable_by(mid, f64::total_cmp);
        out[0] = (left + right + *median * 2.0) / 4.0;
        out[1] = span.min((span * 0.64).max((right - left) * 1.22));
    }
    Some(1)
}
