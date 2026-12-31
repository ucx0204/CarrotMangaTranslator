//! A gradient under shared dialogue must not flatten unregistered strokes.
//! Work on whole components before consulting the write or detector masks.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
    paper_detail::crop,
    paper_retry::neutral,
    white_paper::Region,
};

struct Drawing<'a> {
    bounds: Rect,
    data: &'a [u8],
    gray: &'a [u8],
    masks: Option<[Region<'a>; 3]>,
    em: f64,
}

impl Drawing<'_> {
    fn eligible(&self, i: usize) -> bool {
        if self.data[i] == 0 || self.gray[i] < 96 {
            return false;
        }
        let Some([owner, balloon, print]) = self.masks else {
            return true;
        };
        let x = self.bounds.x + i % self.bounds.w;
        let y = self.bounds.y + i / self.bounds.w;
        owner.contains(x, y) && balloon.contains(x, y) && !print.contains(x, y)
    }

    fn drawn(&self, part: Component, runs: &[Run]) -> bool {
        let span = part.width().max(part.height());
        if (span as f64) < 0.54 * self.em
            || part.area > 5 * span
            || part.width().min(part.height()) < 3
        {
            return false;
        }
        let mut dark = false;
        for run in runs {
            for i in run.range() {
                if !self.eligible(i) {
                    return false;
                }
                dark |= self.gray[i] < 202;
            }
        }
        dark
    }

    fn large(&self) -> Option<usize> {
        let mut ink = self
            .gray
            .iter()
            .map(|&g| u8::from(g < 235))
            .collect::<Vec<_>>();
        let mut count = 0;
        let mut large = false;
        let minimum = (0.54 * self.em).ceil() as usize;
        scan(
            &mut ink,
            self.bounds.w,
            Neighbors::Eight,
            minimum,
            |part, runs| {
                if self.drawn(part, runs) {
                    count += 1;
                    let (w, h) = (part.width(), part.height());
                    large |= w.max(h) as f64 >= 1.8 * self.em && w.min(h) as f64 >= 0.6 * self.em;
                }
                Some(())
            },
        )?;
        Some(usize::from(count >= 3 && large))
    }
}

/// The first check needs no layout detection. Only a candidate large
/// enough to matter is revisited with the owner, balloon and print masks.
pub fn paper_drawing(
    width: usize,
    page: &[u8],
    (data, pixels): (&[u8], &[u8]),
    (owner, balloon, print): (&[u8], &[u8], &[u8]),
    layout: &[u32],
    metrics: &[f64],
) -> Option<usize> {
    let &[em] = metrics else { return None };
    let bounds = Rect::read(layout)?;
    let n = bounds.pixels()?;
    if !(12.0..=65535.).contains(&em) || n > 90_000 || data.len() != n || pixels.len() != n * 3 {
        return None;
    }
    let view = crop(page, width, bounds)?;
    let height = page.len() / 4 / width;
    let masks = match layout.len() {
        4 => None,
        16 => Some([
            Region::read(width, height, owner, &layout[4..8])?,
            Region::read(width, height, balloon, &layout[8..12])?,
            Region::read(width, height, print, &layout[12..])?,
        ]),
        _ => return None,
    };
    for (&on, &[b, g, r]) in data.iter().zip(pixels.as_chunks::<3>().0) {
        if on != 0 && (b < 235 || b != g || g != r) {
            return Some(0);
        }
    }
    let mut gray = vec![0; n];
    if neutral(bounds.w, view, &[width as u32], &mut gray)? == 0 {
        return Some(0);
    }
    Drawing {
        bounds,
        data,
        gray: &gray,
        masks,
        em,
    }
    .large()
}
