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
struct Donors {
    lines: Vec<Vec<Spot>>,
    stretch: f64,
}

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
    fn add(&mut self, x: f64, y: f64, t: f64, f: f64) {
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
        let mut lines = Vec::new();
        for y in (0..f.frame.h - 2).step_by(3) {
            let mut row = vec![];
            for x in (0..w - 2).step_by(3) {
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
            lines.push(row);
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
                let value = bank.predict(x as f64, y as f64, &mut prior)?;
                if print.distance[i] > 2. && f.mark[i] == 0 && f64::from(v) < value - 27. {
                    unexplained += 1;
                }
                data[i] = 1;
                tone[i] = (f64::from(v) + f64::from(alpha) * (value - f64::from(v))).round() as u8;
            }
        }
        if unexplained > 12 && unexplained * 200 > print.dark * 3 {
            return None;
        }
        Some(Proposal {
            ink: print.ink,
            data,
            tone,
        })
    }
}

impl Donors {
    fn band(&self, y: f64, r: f64) -> &[Vec<Spot>] {
        let radius = r / self.stretch;
        let start = ((y - radius).max(0.) as usize / 3).min(self.lines.len());
        let end = (((y + radius) as usize / 3) + 1).min(self.lines.len());
        &self.lines[start..end]
    }
    fn predict(&self, x: f64, y: f64, prior: &mut f64) -> Option<f64> {
        // The previous pixel's nearest donor supplies an upper bound.
        // Three-row buckets avoid scanning distant paper for every pixel.
        let cap = (*prior + 1.01).min(64.);
        let mut near = cap * cap;
        let mut found = false;
        for line in self.band(y, cap) {
            let mid = line.partition_point(|p| p.x < x);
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
        for row in self.band(y, radius) {
            let start = row.partition_point(|p| p.x < x - radius);
            for sample in &row[start..] {
                let dx = sample.x - x;
                if dx > radius {
                    break;
                }
                let dy = sample.y - y;
                let dist = dx * dx + dy * dy * self.stretch * self.stretch;
                if dist <= limit {
                    fit.add(dx, dy, sample.value, sample.count * (-dist / width).exp())
                }
            }
        }
        fit.predict(width, self.stretch > 1.)
    }
}
