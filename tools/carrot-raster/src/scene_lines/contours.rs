//! Look from each end of a gap separately. A weak tip may continue a
//! gradient, but it must not create a line without a matching far side.
use super::Field;

const MAX_TIPS: usize = 384;
const MAX_PAIRS: usize = 768;

#[derive(Clone, Copy)]
struct Ridge {
    x: f64,
    y: usize,
    mass: f64,
    sigma: f64,
    left: f64,
    right: f64,
    shade: f64,
}

#[derive(Clone, Copy)]
pub(super) struct Tip {
    pub(super) x: f64,
    pub(super) y: usize,
    pub(super) slope: f64,
    pub(super) mass: f64,
    pub(super) sigma: f64,
    pub(super) left: f64,
    pub(super) right: f64,
    pub(super) shade: f64,
    spread: f64,
    count: usize,
}

#[derive(Clone, Copy)]
pub(super) struct Join {
    pub(super) first: Tip,
    pub(super) last: Tip,
    pub(super) slope: f64,
    pub(super) transpose: bool,
    score: f64,
}

impl Join {
    pub(super) fn supported(&self) -> bool {
        self.score < 12.
            && ((self.last.y - self.first.y) as f64).hypot(self.last.x - self.first.x) >= 10.
    }
}

pub(super) struct View<'a> {
    src: &'a Field,
    pub(super) cols: usize,
    pub(super) rows: usize,
    transpose: bool,
}

impl View<'_> {
    pub(super) fn at(&self, x: usize, y: usize) -> usize {
        if self.transpose {
            x * self.src.w + y
        } else {
            y * self.src.w + x
        }
    }

    fn valley(&self, x: usize, y: usize) -> Option<Ridge> {
        let level = |k| self.src.light[self.at(k, y)];
        let covered = |k| self.src.ink[self.at(k, y)] != 0;
        let v = level(x);
        if covered(x) || v > 174 || level(x - 1) < v || level(x + 1) <= v {
            return None;
        }
        let mut lo = x - 3;
        let mut hi = x + 3;
        while lo < x && covered(lo) {
            lo += 1
        }
        while hi > x && covered(hi) {
            hi -= 1
        }
        let (left, right) = (level(lo) as f64, level(hi) as f64);
        let shade = v as f64;
        if lo == x || hi == x || left.min(right) < shade + 9. || (left + right) * 0.5 - shade < 21.
        {
            return None;
        }
        let (mut mass, mut sx, mut sq) = (0., 0., 0.);
        for k in lo + 1..hi {
            if covered(k) {
                continue;
            }
            let base = left + (right - left) * (k - lo) as f64 / (hi - lo) as f64;
            let weight = (base - level(k) as f64 - 5.).max(0.);
            mass += weight;
            sx += weight * k as f64;
            sq += weight * k as f64 * k as f64;
        }
        if mass < 15. {
            return None;
        }
        let x = sx / mass;
        let sigma = (sq / mass - x * x).max(0.08).sqrt();
        (sigma <= 1.2).then_some(Ridge {
            x,
            y,
            mass,
            sigma,
            left,
            right,
            shade,
        })
    }

    fn trace(&self, axes: &[Vec<Ridge>], start: Ridge, dir: isize) -> Option<Tip> {
        let mut path = [start; 12];
        let mut n = 1;
        let mut slope = 0.;
        let mut gaps = 0;
        for k in 1..=11 {
            let delta = dir * k;
            let Some(row) = axes.get(start.y.wrapping_add_signed(delta)) else {
                break;
            };
            let expect = start.x + slope * delta as f64;
            let error = |p: &Ridge| (p.x - expect).abs();
            let limit = if k == 1 { 1.65 } else { 1.35 };
            if let Some(&next) = row
                .iter()
                .filter(|q| error(q) < limit)
                .min_by(|a, b| error(a).total_cmp(&error(b)))
            {
                path[n] = next;
                n += 1;
                slope = (next.x - start.x) / delta as f64;
            } else {
                gaps += 1;
                if gaps == 2 {
                    break;
                }
            }
        }
        if n < 3 {
            return None;
        }
        let path = &path[..n];
        let mean = |f: fn(&Ridge) -> f64| path.iter().map(f).sum::<f64>() / n as f64;
        let x = mean(|p| p.x);
        let y = mean(|p| p.y as f64);
        let mut xy = 0.;
        let mut yy = 0.;
        for p in path {
            let dy = p.y as f64 - y;
            xy += (p.x - x) * dy;
            yy += dy * dy;
        }
        let slope = xy / yy;
        let sum: f64 = path
            .iter()
            .map(|p| (p.x - x - slope * (p.y as f64 - y)).powi(2))
            .sum();
        let spread = (sum / n as f64).sqrt();
        if spread > 0.6 || slope.abs() > 1.39 {
            return None;
        }
        let x = x + slope * (start.y as f64 - y);
        if x < 3. || x > (self.cols - 4) as f64 {
            return None;
        }
        for step in 1..=5 {
            let delta = -dir * step;
            let r = start.y.wrapping_add_signed(delta);
            let c = (x + slope * delta as f64).round() as usize;
            if c >= self.cols || r >= self.rows {
                break;
            }
            if self.src.ink[self.at(c, r)] != 0 {
                return Some(Tip {
                    x,
                    y: start.y,
                    slope,
                    spread,
                    count: n,
                    mass: mean(|p| p.mass),
                    sigma: mean(|p| p.sigma),
                    left: mean(|p| p.left),
                    right: mean(|p| p.right),
                    shade: mean(|p| p.shade),
                });
            }
        }
        None
    }

    fn link(&self, a: Tip, b: Tip) -> Option<Join> {
        let gap = b.y.checked_sub(a.y)?;
        if !(5..=83).contains(&gap) {
            return None;
        }
        let slope = (b.x - a.x) / gap as f64;
        if slope.abs() > 1.12 {
            return None;
        }
        let turn = |v: f64| (v.atan() - slope.atan()).abs();
        let angle = turn(a.slope) + turn(b.slope);
        let weight = (a.mass / b.mass).ln().abs();
        if angle > 0.57 || weight > 1.35 || turn(a.slope).max(turn(b.slope)) > 0.435 {
            return None;
        }
        let (mut crossed, mut missed) = (0, 0);
        for k in 1..gap {
            let x = (a.x + slope * k as f64).round() as usize;
            let y = a.y + k;
            if self.src.ink[self.at(x, y)] != 0 {
                crossed += 1;
                continue;
            }
            if !(x - 1..=x + 1).any(|col| {
                let i = self.at(col, y);
                self.src.ink[i] == 0 && self.src.clean[i].saturating_sub(self.src.light[i]) > 18
            }) {
                missed += 1;
                if missed > 3 {
                    return None;
                }
            }
        }
        if crossed < 4 || (crossed as f64) < 0.43 * gap as f64 {
            return None;
        }
        let score = 0.16 * gap as f64
            + angle * 55.
            + missed as f64 * 4.
            + (a.spread + b.spread) * 4.
            + weight * 5.
            - (a.count + b.count) as f64 * 0.3;
        Some(Join {
            first: a,
            last: b,
            slope,
            score,
            transpose: self.transpose,
        })
    }

    fn joins(&self, proposals: &mut Vec<Join>) -> Option<()> {
        let mut axes = vec![Vec::new(); self.rows];
        let mut peaks = 0;
        for (y, row) in axes.iter_mut().enumerate().take(self.rows - 3).skip(3) {
            for x in 6..self.cols - 6 {
                if let Some(v) = self.valley(x, y) {
                    row.push(v);
                    peaks += 1;
                    if peaks > 4096 {
                        return None;
                    }
                }
            }
        }
        let (mut first, mut last) = (Vec::new(), Vec::new());
        for &p in axes.iter().flatten() {
            for (dir, ends) in [(-1, &mut first), (1, &mut last)] {
                if let Some(tip) = self.trace(&axes, p, dir) {
                    if ends.len() >= MAX_TIPS {
                        return None;
                    }
                    ends.push(tip);
                }
            }
        }
        for a in first {
            for &b in &last {
                if let Some(join) = self.link(a, b) {
                    if proposals.len() >= MAX_PAIRS {
                        return None;
                    }
                    proposals.push(join);
                }
            }
        }
        Some(())
    }
}

impl Field {
    pub(super) fn view(&self, transpose: bool) -> View<'_> {
        let (cols, rows) = if transpose {
            (self.h, self.w)
        } else {
            (self.w, self.h)
        };
        View {
            src: self,
            cols,
            rows,
            transpose,
        }
    }

    pub(super) fn pairs(&self) -> Option<Vec<Join>> {
        let mut candidates = Vec::new();
        for transpose in [false, true] {
            self.view(transpose).joins(&mut candidates)?;
        }
        candidates.sort_by(|a, b| a.score.total_cmp(&b.score));
        let mut taken = vec![false; self.light.len()];
        let mut chosen = Vec::new();
        for p in candidates {
            let view = self.view(p.transpose);
            let along = p.first.y + 1..p.last.y;
            let x = |y| (p.first.x + p.slope * (y - p.first.y) as f64).round() as usize;
            if along
                .clone()
                .filter(|&y| taken[view.at(x(y), y)])
                .take(2)
                .count()
                == 2
            {
                continue;
            }
            for y in along {
                for c in x(y) - 2..=x(y) + 2 {
                    taken[view.at(c, y)] = true
                }
            }
            if chosen.len() == 32 {
                return None;
            }
            chosen.push(p);
        }
        (!chosen.is_empty()).then_some(chosen)
    }
}
