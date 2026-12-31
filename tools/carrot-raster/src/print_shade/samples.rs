use super::{Field, lettering::Print};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Ramp,
    Cloud,
}

pub(super) struct Paper {
    pub kind: Kind,
    pub rows: Vec<Option<u8>>,
    pub bank: Vec<u8>,
}

#[derive(Default)]
struct Check {
    rim: Vec<u8>,
    violent: usize,
    inner: usize,
    mids: usize,
    levels: Vec<u8>,
    residuals: Vec<u8>,
}

fn percentile(list: &[u8], n: usize) -> u8 {
    list[list.len() * n / 100]
}

impl Check {
    fn classify(mut self, f: &Field<'_>) -> Option<Kind> {
        let area = f.word.w * f.word.h;
        if self.rim.len() < 80
            || self.violent * 10 > self.rim.len()
            || self.inner * 40 > area
            || self.residuals.len() * 100 < area * 8
            || self.levels.len() * 100 < 54 * f.word.h
            || self.mids < 50
            || self.mids * 1000 < 45 * self.residuals.len()
        {
            return None;
        }
        self.residuals.sort_unstable();
        self.levels.sort_unstable();
        let noise = percentile(&self.residuals, 90);
        let span = percentile(&self.levels, 95) - percentile(&self.levels, 5);
        if noise <= 13 && (16..246).contains(&span) {
            return Some(Kind::Ramp);
        }
        // A fully printed, nearly constant gray balloon has almost no
        // vertical slope. Its keyline is still lighter than the paper.
        // Require agreement along most rows, not just one patch of gray.
        if span < 8 && noise < 6 {
            return ((160..237).contains(&percentile(&self.levels, 50))
                && self.mids * 5 >= self.residuals.len() * 4
                && self.levels.len() * 4 >= 3 * f.word.h)
                .then_some(Kind::Ramp);
        }
        self.rim.sort_unstable();
        (percentile(&self.rim, 5) > 174 && noise < 36 && self.violent * 20 < self.rim.len())
            .then_some(Kind::Cloud)
    }
}

// Estimate the opacity of each individual line before selecting a
// direction. Texture must not be mistaken for changing paper brightness.
impl Paper {
    pub(super) fn read(f: &Field<'_>, print: &Print) -> Option<Self> {
        let (w, h) = (f.frame.w, f.frame.h);
        let mut rows = vec![None; h];
        let mut bank = vec![0; f.gray.len()];
        let probe = (f.em * 46).div_ceil(100).clamp(8, 20);
        let word = f.word;
        let columns = word.x..word.x + word.w;
        let mut score = Check::default();
        let mut line = Vec::with_capacity(w);
        let g = f.gray;
        for (y, row) in rows.iter_mut().enumerate().skip(2).take(h - 4) {
            let center = word.rows().contains(&y);
            line.clear();
            for x in 2..w - 2 {
                let i = y * w + x;
                let d = print.edge[i];
                if d <= 0. || d > probe as f32 || !f.allows(x, y) {
                    continue;
                }
                let v = g[i];
                let dx = v.abs_diff(g[i - 1]).max(v.abs_diff(g[i + 1]));
                let dy = v.abs_diff(g[i - w]).max(v.abs_diff(g[i + w]));
                let e = dx.max(dy);
                if d < 6. {
                    score.rim.push(v);
                    score.violent += usize::from(e >= 9);
                }
                if e > 12 && center && columns.contains(&x) {
                    score.inner += 1
                }
                if e > 9
                    || dx > 6
                    || x + probe < word.x
                    || x >= columns.end + probe
                    || y + probe < word.y
                    || y >= word.y + word.h + probe
                {
                    continue;
                }
                line.push(v);
                bank[i] = 1;
            }
            if line.len() < 5 || 40 * line.len() < 3 * word.w {
                continue;
            }
            line.sort_unstable();
            let median = line[line.len() / 2];
            *row = Some(median);
            if center {
                score.levels.push(median);
                score.mids += line.iter().filter(|&&v| v < 237).count();
                score
                    .residuals
                    .extend(line.iter().map(|v| v.abs_diff(median)));
            }
        }
        Some(Self {
            kind: score.classify(f)?,
            rows,
            bank,
        })
    }
}
