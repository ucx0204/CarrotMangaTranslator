use super::Field;
use crate::{
    components::{Component, Neighbors, Run, scan},
    masks::distances,
};

pub(super) struct Print {
    pub ink: Vec<u8>,
    pub dark: usize,
    pub distance: Vec<f32>,
    pub guide: Vec<f32>,
    pub edge: Vec<f32>,
}

impl Field<'_> {
    fn stroke(&self, c: Component, runs: &[Run]) -> Option<usize> {
        let (w, h) = (self.frame.w, self.frame.h);
        let word = self.word;
        let x = c.left + c.width() / 2;
        let y = c.top + c.height() / 2;
        let span = (9 * self.em / 4).max(word.w.min(word.h).min(58));
        let dash = c.width() * 5 < c.height() && c.height() <= 3 * self.em;
        if c.top < 2
            || c.left < 2
            || c.bottom + 2 > h
            || c.right + 2 > w
            || x + 1 < word.x
            || x > word.x + word.w
            || y + 1 < word.y
            || y > word.y + word.h
            || (!dash && c.width().max(c.height()) > span)
            || c.width() * c.height() > 20 * c.area
        {
            return None;
        }
        let (mut center, mut rim, mut light, mut seen) = (0, 0, 0, 0);
        for i in runs.iter().flat_map(|r| r.range()) {
            if !self.allows(i % w, i / w) {
                return None;
            }
            center += usize::from(self.gray[i] < 77);
            seen += usize::from(self.mark[i] != 0);
            for j in [i - 2, i + 2, i - 2 * w, i + 2 * w] {
                rim += usize::from(self.gray[j] >= 128);
                light += usize::from(self.gray[j] > 203);
            }
        }
        let packed = seen == c.area
            && 10 * light >= 4 * rim
            && rim >= c.area
            && c.width().max(c.height()) * 4 <= 5 * self.em
            && c.width().min(c.height()) * 2 >= self.em;
        (100 * seen >= 24 * c.area
            && 100 * center >= 23 * c.area
            && rim >= 4
            && (light * 2 >= rim || packed))
            .then_some(seen)
    }
}

impl Print {
    pub(super) fn locate(f: &Field<'_>) -> Option<Self> {
        let w = f.frame.w;
        let mut dark = 0;
        let mut seen = 0;
        let mut mask: Vec<_> = f.gray.iter().map(|&v| u8::from(v < 128)).collect();
        let mut ink = vec![0; mask.len()];
        scan(&mut mask, w, Neighbors::Eight, 3, |c, runs| {
            if let Some(hit) = f.stroke(c, runs) {
                for &r in runs {
                    ink[r.range()].fill(1);
                }
                seen += hit;
                dark += c.area;
            }
            Some(())
        })?;
        if dark < 52 || seen * 4 < dark * 3 {
            return None;
        }
        let distance = distances(&ink, w)?;
        let r = (f.em as f32 * 0.21 + 2.).ceil().clamp(5., 13.);
        let close = (f.em as f32 * 0.20 + 1.6).ceil().clamp(3., 10.);
        let mut total = 0;
        let mut missed = 0;
        // Use the detector for the light stroke as well. It is often
        // wider than the dark glyph, especially around small dots.
        let mut core = ink.clone();
        for (i, &selected) in f.mark.iter().enumerate() {
            if selected == 0 {
                continue;
            }
            if !f.allows(i % w, i / w) {
                return None;
            }
            total += 1;
            if distance[i] > close {
                missed += 1
            }
            if distance[i] <= (2.45 * r).min(22.) {
                core[i] = 1
            }
        }
        if missed * 100 > total * 9 {
            return None;
        }
        let guide = distances(&core, w)?;
        let edge = distance
            .iter()
            .zip(&guide)
            .map(|(&d, &p)| (d - r - 1.).min(p - 7.))
            .collect();
        Some(Self {
            ink,
            dark,
            distance,
            guide,
            edge,
        })
    }

    // A contour crossing the outside of the keyline is not part of the
    // lettering. Protect both its center and its anti-aliased edge.
    pub(super) fn contours(&self, f: &Field<'_>) -> Option<Vec<f32>> {
        let w = f.frame.w;
        let mut bits: Vec<_> = f
            .gray
            .iter()
            .enumerate()
            .map(|(i, &v)| u8::from(v < 169 && self.distance[i] >= 1.5 && f.mark[i] == 0))
            .collect();
        let mut lines = vec![0; bits.len()];
        scan(&mut bits, w, Neighbors::Eight, 7, |c, runs| {
            if c.width().max(c.height()) >= 7 || c.area >= 24 {
                for &r in runs {
                    lines[r.range()].fill(1);
                }
            }
            Some(())
        })?;
        distances(&lines, w)
    }
}
