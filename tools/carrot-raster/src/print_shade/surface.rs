use super::{
    Field, Proposal,
    lettering::Print,
    samples::{Kind, Paper},
};

#[derive(Clone, Copy)]
struct Spot {
    x: f64,
    y: f64,
    value: f64,
    count: f64,
}
struct Line {
    spots: Vec<Spot>,
    before: Vec<u16>,
}

impl Line {
    // A 3x3 cell contributes at most one centroid in its own x range.
    // The prefix gives the lower bound, with one comparison inside the cell.
    // Negative left edges saturate to column zero.
    fn partition(&self, x: f64) -> usize {
        let j = usize::from(self.before[x as usize / 3]);
        j + usize::from(self.spots.get(j).is_some_and(|p| p.x < x))
    }
}

struct Donors {
    lines: Vec<Line>,
    stretch: f64,
}

const BATCH_SIZE: usize = 32;
type Batch = [[f64; 4]; BATCH_SIZE];

#[derive(Default)]
struct Fit {
    n: f64,
    x: f64,
    y: f64,
    t: f64,
    xx: f64,
    xy: f64,
    yy: f64,
    xt: f64,
    yt: f64,
}

impl Fit {
    // Separate the exponential weights from the nine accumulators, keeping
    // the exact order of additions even when a batch spans several rows.
    fn add(&mut self, points: &[[f64; 4]]) {
        for &[x, y, t, f] in points {
            self.n += f;
            self.x += f * x;
            self.y += f * y;
            self.t += f * t;
            self.xx += f * x * x;
            self.xy += f * x * y;
            self.yy += f * y * y;
            self.xt += f * x * t;
            self.yt += f * y * t;
        }
    }

    // Linear least squares around the target, regularized towards a
    // constant on the side without observations. Do not extrapolate the
    // slope of a single bank all the way across an obscured caption.
    fn predict(self, width: f64, ramp: bool) -> Option<f64> {
        let n = self.n;
        if n < 0.01 {
            return None;
        }
        let (x, y, t) = (self.x / n, self.y / n, self.t / n);
        let xx = self.xx / n - x * x + width * if ramp { 0.06 } else { 0.12 } + 0.5;
        let yy = self.yy / n - y * y + width * if ramp { 0.002 } else { 0.12 } + 0.5;
        let xy = self.xy / n - x * y;
        let xt = self.xt / n - x * t;
        let yt = self.yt / n - y * t;
        let det = xx * yy - xy * xy;
        if det <= 0. {
            return None;
        }
        let dx = (xt * yy - yt * xy) / det;
        let dy = (yt * xx - xt * xy) / det;
        Some((t - (x * dx + y * dy).clamp(-12., 12.)).clamp(0., 255.))
    }
}

impl Paper {
    fn donors(&self, f: &Field<'_>) -> Donors {
        let w = f.frame.w;
        let mut lines = Vec::with_capacity(f.frame.h / 3);
        for y in (0..f.frame.h - 2).step_by(3) {
            let mut row = vec![];
            let mut before = Vec::with_capacity(w / 3 + 1);
            for x in (0..w - 2).step_by(3) {
                // Field::read limits the width to 2048 pixels (682 cells).
                before.push(row.len() as u16);
                let (mut sx, mut sy, mut sum, mut n) = (0, 0, 0, 0);
                for yy in y..y + 3 {
                    for xx in x..x + 3 {
                        let i = yy * w + xx;
                        let v = f.gray[i];
                        if self.bank[i] == 0 {
                            continue;
                        }
                        match self.kind {
                            Kind::Ramp if self.rows[yy].is_some_and(|m| m.abs_diff(v) > 16) => {
                                continue;
                            }
                            Kind::Cloud if v < 158 => continue,
                            _ => {}
                        }
                        n += 1;
                        sx += xx;
                        sy += yy;
                        sum += usize::from(v)
                    }
                }
                if n >= 3 {
                    let count = n as f64;
                    row.push(Spot {
                        x: sx as f64 / count,
                        y: sy as f64 / count,
                        value: sum as f64 / count,
                        count,
                    })
                }
            }
            before.push(row.len() as u16);
            lines.push(Line { spots: row, before });
        }
        Donors {
            lines,
            stretch: if self.kind == Kind::Ramp { 2.1 } else { 1. },
        }
    }

    pub(super) fn restore(&self, f: &Field<'_>, print: Print) -> Option<Proposal> {
        let w = f.frame.w;
        let protect = match self.kind {
            Kind::Cloud => Some(print.contours(f)?),
            Kind::Ramp => None,
        };
        let bank = self.donors(f);
        let mut data = vec![0; f.gray.len()];
        let mut tone = vec![0; f.gray.len()];
        let mut unexplained = 0;
        let mut batch = [[0.; 4]; BATCH_SIZE];
        for (y, row) in f.gray.chunks_exact(w).enumerate() {
            let mut prior = 64.;
            for (x, &v) in row.iter().enumerate() {
                let i = y * w + x;
                if print.edge[i] > 0. || !f.allows(x, y) {
                    prior = 64.;
                    continue;
                }
                let ramp = self.kind == Kind::Ramp
                    && self.rows[y].is_some_and(|m| v.abs_diff(m) > 11)
                    && print.guide[i] <= 7.;
                let mut alpha = if ramp {
                    1.
                } else {
                    (-print.edge[i] * 0.5).min(1.)
                };
                if let Some(distance) = &protect {
                    alpha = alpha.min(distance[i] - 2.)
                }
                if alpha <= 0. {
                    if print.ink[i] != 0 {
                        return None;
                    }
                    prior = 64.;
                    continue;
                }
                let value = bank.predict(x as f64, y as f64, &mut prior, &mut batch)?;
                if print.distance[i] > 2. && f.mark[i] == 0 && f64::from(v) < value - 27. {
                    unexplained += 1;
                    if unexplained > 12 && unexplained * 200 > print.dark * 3 {
                        return None;
                    }
                }
                data[i] = 1;
                tone[i] = (f64::from(v) + f64::from(alpha) * (value - f64::from(v))).round() as u8;
            }
        }
        Some(Proposal {
            ink: print.ink,
            data,
            tone,
        })
    }
}

impl Donors {
    fn band(&self, y: f64, r: f64) -> &[Line] {
        let radius = r / self.stretch;
        let start = ((y - radius).max(0.) as usize / 3).min(self.lines.len());
        let end = (((y + radius) as usize / 3) + 1).min(self.lines.len());
        &self.lines[start..end]
    }
    fn predict(&self, x: f64, y: f64, prior: &mut f64, batch: &mut Batch) -> Option<f64> {
        // The previous pixel's nearest donor supplies an upper bound.
        // Three-row buckets avoid scanning distant paper for every pixel.
        let cap = (*prior + 1.01).min(64.);
        let mut near = cap * cap;
        let mut found = false;
        for line in self.band(y, cap) {
            let mid = line.partition(x);
            let line = &line.spots;
            for p in &line[mid.saturating_sub(2)..(mid + 2).min(line.len())] {
                let dx = p.x - x;
                let dy = (p.y - y) * self.stretch;
                let d = dx * dx + dy * dy;
                if d <= near {
                    found = true;
                    near = d
                }
            }
        }
        if !found {
            return None;
        }
        *prior = near.sqrt();
        let width = (near * 0.78).max(24.);
        let limit = width * 12.;
        let radius = limit.sqrt();
        let mut fit = Fit::default();
        let mut len = 0;
        for row in self.band(y, radius) {
            let start = row.partition(x - radius);
            for sample in &row.spots[start..] {
                let dx = sample.x - x;
                if dx > radius {
                    break;
                }
                let dy = sample.y - y;
                let dist = dx * dx + dy * dy * self.stretch * self.stretch;
                if dist <= limit {
                    batch[len] = [dx, dy, sample.value, sample.count * (-dist / width).exp()];
                    len += 1;
                    if len == batch.len() {
                        fit.add(batch);
                        len = 0;
                    }
                }
            }
        }
        fit.add(&batch[..len]);
        fit.predict(width, self.stretch > 1.)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batches_and_their_partial_tail_recover_a_symmetric_gradient() {
        // A nine-cell hole leaves 360 cloud donors. Dropping the last
        // partial batch breaks symmetry and moves the fitted centre.
        let gray = (0..63 * 63)
            .map(|i| 180 + (i % 63) as u8)
            .collect::<Vec<_>>();
        let field = Field::read(63, &gray, &gray, &[0], &[0, 0, 63, 63, 0, 0, 63, 63, 12]).unwrap();
        for kind in [Kind::Ramp, Kind::Cloud] {
            let paper = Paper {
                kind,
                rows: vec![None; 63],
                bank: (0..gray.len())
                    .map(|i| {
                        u8::from(!(18..45).contains(&(i % 63)) || !(18..45).contains(&(i / 63)))
                    })
                    .collect(),
            };
            let mut prior = 64.;
            let mut batch = [[f64::NAN; 4]; BATCH_SIZE];
            let value = paper
                .donors(&field)
                .predict(31., 31., &mut prior, &mut batch)
                .unwrap();
            assert_eq!(prior, 15.);
            assert!((value - 211.).abs() < 1e-10);
        }
    }

    #[test]
    fn centroids_match_sorted_search_across_holes_and_partial_cells() {
        for w in [36usize, 37, 38, 2048] {
            let gray = vec![225; w * 11];
            let field = Field::read(
                w,
                &gray,
                &gray,
                &[0],
                &[0, 0, w as u32, 11, 0, 0, w as u32, 11, 12],
            )
            .unwrap();
            let paper = Paper {
                kind: Kind::Ramp,
                rows: vec![None; 11],
                bank: (0..gray.len())
                    .map(|i| u8::from(i / w < 6 && (i % w / 3) % 5 != 1 && i % 4 != 0))
                    .collect(),
            };
            for line in paper.donors(&field).lines {
                for k in -12..4 * w as i32 {
                    let x = f64::from(k) / 4.;
                    assert_eq!(line.partition(x), line.spots.partition_point(|p| p.x < x));
                }
            }
        }
    }
}
