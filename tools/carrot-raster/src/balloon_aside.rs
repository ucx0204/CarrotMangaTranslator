//! Recover a short printed aside which crosses the *detected* edge of a
//! shared balloon. A second detector must see the actual strokes. The OCR
//! rectangle only restricts the search, it never becomes the paint mask.
mod rim;
#[cfg(test)]
mod tests;
use crate::{
    Rect,
    brush_layers::{paint, points},
    components::{Component, Neighbors, Run, scan},
};

struct Field<'a> {
    w: usize,
    h: usize,
    word: Rect,
    em: usize,
    gray: &'a [u8],
    print: &'a [u8],
    owner: &'a [u8],
    peers: &'a [u8],
}

#[derive(Default)]
struct Piece {
    hits: usize,
    black: usize,
    inside: usize,
    owned: usize,
    peer: bool,
}

#[derive(Default)]
struct Column {
    total: usize,
    matched: usize,
    ink: usize,
    owned: usize,
    strokes: usize,
    first: usize,
    end: usize,
}

impl Field<'_> {
    fn piece(&self, runs: &[Run]) -> Piece {
        let mut piece = Piece::default();
        for i in points(runs) {
            let x = i % self.w;
            let y = i / self.w;
            let r = self.word;
            piece.hits += usize::from(self.print[i] != 0);
            piece.black += usize::from(self.gray[i] < 90);
            piece.owned += usize::from(self.owner[i] != 0);
            piece.inside += usize::from(x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
            piece.peer |= self.peers[i] != 0;
        }
        piece
    }

    fn white_margin(&self, part: Component) -> bool {
        let field = part.padded(self.w, self.h, 3);
        let mut white = 0;
        let mut total = 0;
        for y in field.y..field.y + field.h {
            let start = y * self.w + field.x;
            for &v in &self.gray[start..start + field.w] {
                if v >= 191 {
                    total += 1;
                    white += usize::from(v >= 248);
                }
            }
        }
        total >= 16 && white * 3 >= 2 * total && total * 2 >= field.w * field.h
    }

    fn printed(&self, part: Component, p: &Piece) -> bool {
        let a = part.area;
        if p.peer
            || p.inside * 4 < a * 3
            || p.black * 10 < a
            || p.hits * 6 < a
            || !part.interior(self.w, self.h)
            || part.width().max(part.height()) * 4 > self.em * 5
        {
            return false;
        }
        // Small stop marks can be just one or two dark pixels. A long
        // punctuation rule or a contour joined to the panel cannot qualify.
        a >= 3 && self.white_margin(part)
    }

    fn select(&self, dst: &mut [u8]) -> Option<bool> {
        let mut dark: Vec<u8> = self.gray.iter().map(|&v| u8::from(v < 191)).collect();
        let mut line = Column {
            first: self.h,
            ..Column::default()
        };
        scan(&mut dark, self.w, Neighbors::Eight, 1, |part, runs| {
            let s = self.piece(runs);
            if s.hits == 0 {
                return Some(());
            }
            line.total += s.hits;
            if !self.printed(part, &s) {
                return Some(());
            }
            line.matched += s.hits;
            line.ink += part.area;
            line.owned += s.owned;
            if part.area >= 8 && part.width().max(part.height()) * 4 >= self.em {
                line.strokes += 1;
                line.first = line.first.min(part.top);
                line.end = line.end.max(part.bottom);
            }
            paint(dst, runs);
            Some(())
        })?;
        Some(
            line.strokes >= 3
                && line.end - line.first >= self.em * 2
                && line.ink >= 48
                && line.matched * 2 >= line.ink
                && line.matched * 6 >= line.total * 5
                && line.owned >= 6
                && line.ink - line.owned >= 12,
        )
    }

    fn fringe(&self, dst: &mut [u8]) {
        // Only original dark pixels can seed this pass. Bright fringes
        // cannot seed further expansion or win a tie against adjacent art.
        for i in 0..dst.len() {
            let g = self.gray[i];
            if !(191..255).contains(&g) || self.peers[i] != 0 {
                continue;
            }
            let (x, y) = (i % self.w, i / self.w);
            let (mut ink, mut other) = (5, 5);
            for v in y.saturating_sub(2)..(y + 3).min(self.h) {
                for u in x.saturating_sub(2)..(x + 3).min(self.w) {
                    let j = v * self.w + u;
                    if self.gray[j] >= 191 {
                        continue;
                    }
                    let d = u.abs_diff(x).pow(2) + v.abs_diff(y).pow(2);
                    if dst[j] == 1 {
                        ink = ink.min(d);
                    } else {
                        other = other.min(d);
                    }
                }
            }
            if ink < other {
                dst[i] = 1;
            }
        }
    }
}

pub fn select(
    width: usize,
    gray: &[u8],
    print: &[u8],
    owner: &[u8],
    peers: &[u8],
    params: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let n = gray.len();
    if width == 0
        || n == 0
        || !n.is_multiple_of(width)
        || n > 120_000
        || params.len() != 5
        || [print.len(), owner.len(), peers.len(), out.len()]
            .iter()
            .any(|&size| size != n)
    {
        return None;
    }
    let h = n / width;
    let word = Rect::read(params)?;
    let em = params[4] as usize;
    if word.x + word.w > width || word.y + word.h > h || !(9..=56).contains(&em) {
        return None;
    }
    let f = Field {
        w: width,
        h,
        em,
        word,
        gray,
        print,
        owner,
        peers,
    };
    out.fill(0);
    if !f.select(out)? {
        return Some(0);
    }
    f.fringe(out);
    // Status 2 uses nonzero gray values for the selected pixels. Zero
    // always means untouched, including protected and neighbouring ink.
    if let Some(tones) = rim::ramp(&f, out) {
        out.copy_from_slice(&tones);
        return Some(2);
    }
    Some(1)
}
