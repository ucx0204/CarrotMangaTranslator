//! Terminal Japanese dashes often fall outside the detector's final glyph.
//! Check a single candidate, its surrounding paper and the pitch of the
//! preceding characters in reading order, for either orientation.
use crate::{
    components::{Component, Neighbors, plane, scan},
    pattern::rows,
};

struct Strip<'a> {
    across: usize,
    along: usize,
    vertical: bool,
    page: &'a [u8],
    pitch: usize,
    selected: &'a [u8],
}

impl Strip<'_> {
    fn point(&self, u: usize, v: usize) -> (usize, usize) {
        if self.vertical { (u, v) } else { (v, u) }
    }
    fn index(&self, u: usize, v: usize) -> usize {
        if self.vertical {
            v * self.across + u
        } else {
            u * self.along + v
        }
    }
    fn tone(&self, u: usize, v: usize) -> u8 {
        let (x, y) = self.point(u, v);
        let p = y * self.pitch + 4 * x;
        self.page[p].max(self.page[p + 1]).max(self.page[p + 2])
    }
    fn candidate(&self) -> Option<Option<Component>> {
        let mut work = plane(self.selected.len())?;
        for (v, row) in work.chunks_exact_mut(self.across).enumerate() {
            for (u, cell) in row.iter_mut().enumerate() {
                *cell = u8::from(self.tone(u, v) < 180);
            }
        }
        let (mut dash, mut count) = (None, 0);
        scan(&mut work, self.across, Neighbors::Eight, 20, |part, _| {
            let w = part.width();
            let h = part.height();
            if w <= 4
                && h >= 21.max(8 * w)
                && part.area as f64 >= 0.79 * w as f64 * h as f64
                && part.top as f64 >= 0.48 * self.along as f64
                && part.bottom + 3 <= self.along
                && part.left >= 4
                && part.right + 4 <= self.across
            {
                dash = Some(part);
                count += 1;
            }
            Some(())
        })?;
        Some(dash.filter(|_| count == 1))
    }
    fn paper(&self, dash: Component, owned: &[u8]) -> bool {
        let (mut bright, mut total) = (0, 0);
        for v in dash.top - 4..(dash.bottom + 4).min(self.along) {
            for u in dash.left - 4..dash.right + 4 {
                if owned[self.index(u, v)] == 0 {
                    return false;
                }
                if u + 1 >= dash.left && u <= dash.right && v + 1 >= dash.top && v <= dash.bottom {
                    continue;
                }
                let level = self.tone(u, v);
                if level < 231 {
                    return false;
                }
                bright += usize::from(level >= 244);
                total += 1;
            }
        }
        bright as f64 >= 0.94 * total as f64
    }
    fn anchors(&self, end: usize) -> Vec<Band> {
        let mut bands = Vec::<Band>::new();
        for v in 0..end {
            for u in 0..self.across {
                if self.tone(u, v) >= 180 {
                    continue;
                }
                if bands.last().is_none_or(|b| v > b.bottom + 3) {
                    bands.push(Band {
                        top: v,
                        left: u,
                        ..Band::default()
                    });
                }
                let Some(current) = bands.last_mut() else {
                    continue;
                };
                current.bottom = v;
                current.left = current.left.min(u);
                current.right = current.right.max(u);
                current.count += 1;
                current.selected += usize::from(self.selected[self.index(u, v)] != 0);
            }
        }
        bands.retain(|b| b.bottom - b.top >= 5);
        bands
    }
}

#[derive(Default)]
struct Band {
    top: usize,
    bottom: usize,
    left: usize,
    right: usize,
    count: usize,
    selected: usize,
}
impl Band {
    fn width(&self) -> f64 {
        (self.right + 1 - self.left) as f64
    }
    fn aligned(&self, axis: f64) -> bool {
        self.count >= 18
            && self.selected as f64 >= 0.55 * self.count as f64
            && axis >= self.left as f64 + 0.29 * self.width()
            && axis <= self.left as f64 + 0.71 * self.width()
    }
}

fn matches(dash: Component, anchors: &[Band]) -> bool {
    let [.., a, b, c] = anchors else {
        return false;
    };
    let axis = dash.left as f64 + dash.width() as f64 / 2.;
    let min = a.width().min(b.width()).min(c.width());
    let max = a.width().max(b.width()).max(c.width());
    let pitch = (c.top + c.bottom - a.top - a.bottom) as f64 / 4.;
    let em = [a, b, c]
        .iter()
        .map(|s| s.bottom + 1 - s.top)
        .sum::<usize>() as f64
        / 3.;
    min >= 0.35 * em
        && max <= 1.65 * em
        && min >= 0.35 * max
        && dash.height() as f64 >= 0.55 * em
        && dash.height() as f64 <= 3.2 * pitch
        && (dash.top - c.bottom - 1) as f64 <= 0.42 * pitch
        && [a, b, c].iter().all(|s| s.aligned(axis))
}

pub fn register(
    width: usize,
    page: &[u8],
    selected: &[u8],
    owned: &[u8],
    layout: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let &[stride] = layout else {
        return None;
    };
    if selected.len() != owned.len() || out.len() != selected.len() {
        return None;
    }
    let (height, pitch) = rows(page, stride as usize, width, out.len())?;
    let (across, along) = (width.min(height), width.max(height));
    if across < 8 || (along as f64) < 2.7 * across as f64 || along > 660 {
        return Some(0);
    }
    let strip = Strip {
        across,
        along,
        vertical: height > width,
        page,
        pitch,
        selected,
    };
    let Some(dash) = strip.candidate()? else {
        return Some(0);
    };
    if !strip.paper(dash, owned) || !matches(dash, &strip.anchors(dash.top)) {
        return Some(0);
    }
    out.fill(0);
    for v in dash.top..dash.bottom {
        for u in dash.left..dash.right {
            out[strip.index(u, v)] = u8::from(strip.tone(u, v) < 180);
        }
    }
    Some(1)
}
