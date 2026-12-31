//! A white knockout can clip a fading bank of speed lines before the
//! detector's first stroke. Estimate only the broad gray wash. The width
//! comes from exposed stripes above the text, never the shape of the glyph.
use super::Field;

const PAD: usize = 4;

struct Side<'a> {
    f: &'a Field<'a>,
    ink: &'a [u8],
    data: &'a [u8],
    right: bool,
}

struct Row {
    edge: usize,
    bank: usize,
    span: usize,
    tone: u8,
}

fn middle<T: Ord + Copy>(values: &mut [T]) -> T {
    *values.select_nth_unstable(values.len() / 2).1
}

impl Side<'_> {
    // Always measure inwards, including a few untouched pixels beside
    // the OCR rectangle. Require the same clear margin on either side.
    fn at(&self, x: usize, y: usize) -> usize {
        let r = self.f.word;
        let px = if self.right {
            r.x + r.w + PAD - 1 - x
        } else {
            r.x + x - PAD
        };
        (r.y + y) * self.f.frame.w + px
    }

    fn row(&self, y: usize) -> Row {
        let end = PAD + self.f.word.w;
        let edge = (1..end)
            .find(|&x| self.data[self.at(x, y)] != 0)
            .unwrap_or(end);
        let mut bank = 0;
        let mut span = 0;
        let mut prev = 0;
        let mut levels = [0u8; 8];
        let mut n = 0;
        for x in (0..edge.min(PAD + self.f.word.w / 2)).rev() {
            let i = self.at(x, y);
            let v = self.f.gray[i];
            if v < 90 || self.data[i] != 0 || prev > x + 2 {
                break;
            }
            if v >= 248 {
                continue;
            }
            if span == 0 {
                bank = x;
            }
            prev = x;
            span += 1;
            if v >= 145 {
                levels[n] = v;
                n += 1;
            }
            if span == levels.len() {
                break;
            }
        }
        let tone = if n >= 3 { middle(&mut levels[..n]) } else { 0 };
        Row {
            edge,
            bank,
            span,
            tone,
        }
    }

    fn stripe(&self, x: usize, y: usize) -> bool {
        let i = self.at(x, y);
        let g = self.f.gray;
        let v = g[i];
        (122..=228).contains(&v)
            && self.data[i] == 0
            && g[i - 2].min(g[i + 2]) >= v + 10
            && g[i - 1].min(g[i + 1]) >= v - 21
            && u16::from(g[i - 2]) + u16::from(g[i + 2]) >= 2 * u16::from(v) + 48
    }

    // A single straight border or a flat gray panel is not evidence.
    // Require two parallel, independently exposed ridges at a stable edge.
    fn stripes(&self, rows: &[Row]) -> Option<usize> {
        let w = self.f.word.w;
        let exposed: Vec<_> = rows
            .iter()
            .enumerate()
            .filter(|(_, r)| {
                r.tone != 0
                    && r.edge < PAD + w
                    && r.edge > r.bank + 3
                    && r.span >= 6
                    && r.bank >= PAD + w.div_ceil(5)
            })
            .collect();
        if exposed.len() * 2 < self.f.em {
            return None;
        }
        let end = middle(&mut exposed.iter().map(|(_, r)| r.bank).collect::<Vec<_>>());
        if exposed
            .iter()
            .filter(|(_, r)| r.bank.abs_diff(end) <= 1)
            .count()
            * 10
            < 9 * exposed.len()
        {
            return None;
        }
        let mut ridges = (end.saturating_sub(self.f.em / 3).max(PAD)..=end).filter(|&x| {
            exposed.iter().filter(|&&(y, _)| self.stripe(x, y)).count() * 3 >= 2 * exposed.len()
        });
        let first = ridges.next()?;
        ridges.any(|x| x >= first + 3).then_some(end)
    }

    // Only the bright, unmarked one-pixel fringe of the existing mask can
    // be added. Do not displace another contour, even at a diagonal.
    fn fringe(&self, i: usize) -> bool {
        let w = self.f.frame.w;
        if self.f.gray[i] < 248 || self.f.mark[i] != 0 {
            return false;
        }
        let mut adjacent = false;
        for row in [i - w, i, i + w] {
            for j in row - 1..=row + 1 {
                if self.data[j] != 0 {
                    adjacent = true;
                } else if self.f.gray[j] < 140 || self.f.mark[j] != 0 {
                    return false;
                }
            }
        }
        // The detector may stop one pixel before the measured black core.
        let mut core = false;
        let mut marked = false;
        for y in 0..=2 * PAD {
            for x in 0..=2 * PAD {
                let j = i + y * w + x - PAD * w - PAD;
                if self.ink[j] == 0 {
                    continue;
                }
                let d = y.abs_diff(PAD).pow(2) + x.abs_diff(PAD).pow(2);
                core |= d <= PAD * PAD;
                marked |= d <= (PAD + 1).pow(2) && self.f.mark[j] != 0;
            }
        }
        adjacent && core && marked
    }

    // Compare the middle and the lower bank over many rows. A brief
    // interruption by a dark illustration must not set the fill colour.
    fn gradient(&self, rows: &[Row], end: usize) -> Option<(usize, usize)> {
        let donor = |r: &Row| {
            r.edge <= end && r.span >= 5 && r.edge <= r.bank + 4 && (180..=246).contains(&r.tone)
        };
        let first = rows.iter().position(donor)?;
        let last = rows.iter().rposition(donor)?;
        let em = self.f.em;
        if last < first + em {
            return None;
        }
        let split = (first + last) / 2;
        let mut mid: Vec<_> = rows[first..=split]
            .iter()
            .filter(|r| donor(r))
            .map(|r| r.tone)
            .collect();
        let mut tail: Vec<_> = rows[split + 1..=last]
            .iter()
            .filter(|r| donor(r) && r.edge + 3 <= end)
            .map(|r| r.tone)
            .collect();
        if mid.len() * 2 < em || tail.len() * 5 < 3 * em {
            return None;
        }
        // Use spatial halves, not separate light/dark samples. A periodic
        // screen can have both populations without any downward fade.
        mid.sort_unstable();
        tail.sort_unstable();
        (mid[mid.len() / 2] <= tail[tail.len() / 2] - 12
            && mid[3 * mid.len() / 4] <= tail[tail.len() / 4] - 4)
            .then_some((first, last))
    }

    fn proposal(&self, rows: &[Row], end: usize) -> Option<Vec<(usize, u8)>> {
        let (first, last) = self.gradient(rows, end)?;
        // Filter the row medians vertically before tapering them into white.
        let mut wash = vec![0; rows.len()];
        for (y, r) in rows.iter().enumerate() {
            if y + 2 < first
                || y > last + 3
                || r.edge > end + 1
                || r.edge < PAD
                || r.span == 0
                || r.edge > r.bank + 5
            {
                continue;
            }
            let mut levels = [0; 13];
            let mut n = 0;
            for q in &rows[y.saturating_sub(6)..(y + 7).min(rows.len())] {
                if q.tone > 0 && q.span >= 4 {
                    levels[n] = q.tone;
                    n += 1;
                }
            }
            if n >= 4 {
                wash[y] = (255 - middle(&mut levels[..n])).min(52);
            }
        }
        let mut edits = Vec::new();
        let mut extra = 0;
        for (y, r) in rows.iter().enumerate().filter(|(y, _)| wash[*y] != 0) {
            let window = &wash[y.saturating_sub(3)..(y + 4).min(rows.len())];
            let n = window.iter().filter(|&&v| v > 0).count();
            if n < 3 {
                continue;
            }
            let level = window.iter().map(|&v| f64::from(v)).sum::<f64>() / n as f64;
            let k = level * fade((y + 3 - first) as f64 / 4.) * fade((last + 3 - y) as f64 / 4.);
            let mut start = r.edge;
            while start > PAD && start > r.bank + 1 && self.fringe(self.at(start - 1, y)) {
                start -= 1;
            }
            for x in start..=end + 1 {
                let i = self.at(x, y);
                let outside = self.data[i] == 0;
                if outside && x >= r.edge {
                    continue;
                }
                let blend = if start > r.bank + 1 {
                    0.65 + 0.35 * fade(((x - start) as f64 + 0.1) / 3.5)
                } else {
                    1.
                };
                let t = ((end + 1 - x) as f64 + 0.5) / (0.38 * (end - PAD) as f64).max(5.);
                let tone = (255. - k * fade(t) * blend).round() as u8;
                if tone == 255 || (outside && tone >= self.f.gray[i]) {
                    continue;
                }
                edits.push((i, tone));
                extra += usize::from(outside);
            }
        }
        (edits.len() >= self.f.em && extra <= 2 * self.f.em).then_some(edits)
    }
}

fn fade(x: f64) -> f64 {
    let x = x.clamp(0., 1.);
    x * x * (3. - 2. * x)
}

/// Sparse monochrome proposal. Zero keeps the original loose-print plan.
/// The caller must still apply all ownership and neighbour protections.
pub fn print_fade(
    width: usize,
    gray: &[u8],
    mark: &[u8],
    plan: &[u32],
    ink: &[u8],
    data: &[u8],
    tones: &mut [u8],
) -> Option<usize> {
    let f = Field::read(width, gray, mark, &[0], plan)?;
    if plan.len() != 9
        || [ink.len(), data.len(), tones.len()]
            .iter()
            .any(|&n| n != gray.len())
    {
        return None;
    }
    let r = f.word;
    if !(25..=72).contains(&f.em)
        || r.w < 20
        || r.w >= 2 * f.em
        || r.h < 3 * f.em
        || r.x < PAD
        || r.y < PAD
        || r.x + r.w + PAD > width
        || r.y + r.h + PAD > f.frame.h
    {
        return Some(0);
    }
    let mut support = 0;
    for (i, &v) in ink.iter().enumerate() {
        if v == 0 {
            continue;
        }
        if data[i] == 0 {
            return Some(0);
        }
        support += usize::from(mark[i] != 0 && gray[i] < 145);
    }
    if support < 3 * f.em {
        return Some(0);
    }
    let probe = |right| {
        let side = Side {
            f: &f,
            ink,
            data,
            right,
        };
        let rows: Vec<_> = (0..r.h).map(|y| side.row(y)).collect();
        let end = side.stripes(&rows)?;
        Some((side, rows, end))
    };
    // Require a single exposed edge before considering its gradient.
    let ((Some(bank), None) | (None, Some(bank))) = (probe(false), probe(true)) else {
        return Some(0);
    };
    let (side, rows, end) = bank;
    let Some(edits) = side.proposal(&rows, end) else {
        return Some(0);
    };
    tones.fill(0);
    for (i, tone) in edits {
        tones[i] = tone;
    }
    Some(1)
}

#[cfg(test)]
mod tests;
