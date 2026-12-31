//! Recover broken outlined effects. Compare the cropped contour to fully
//! selected strokes, and the ink and interior stock to nearby hollow type.
use crate::{
    Component, Neighbors, Rect, boundary_distances,
    components::{Run, scan},
    masks::distances,
    stroke::{contour, enclosed, ink_pixels, threshold},
};

struct Page<'a> {
    window: Rect,
    gray: &'a [u8],
    distance: Vec<f32>,
}

struct Partial {
    thickness: f64,
    rect: Rect,
    mask: Vec<u8>,
}

#[derive(Default)]
struct Outlines {
    anchors: Vec<f64>,
    partials: Vec<Partial>,
}

impl Outlines {
    fn measure(&mut self, page: &Page<'_>, part: Component, runs: &[Run]) -> Option<()> {
        let Rect {
            w: stride, h: rows, ..
        } = page.window;
        let rect = part.rect();
        let (w, h) = (rect.w, rect.h);
        if part.margin(stride, rows) <= 1
            || w.min(h) < 12
            || part.area as f64 > (w * h) as f64 * 0.45
        {
            return Some(());
        }
        let hits = ink_pixels(runs).filter(|&p| page.distance[p] < 4.).count();
        let ratio = hits as f64 / part.area as f64;
        if ratio < 0.27 {
            return Some(());
        }
        let data = rect.raster(runs, stride)?;
        let filled = enclosed(&data, w)?;
        let depth = distances(&data, w)?;
        let (mut interior, mut white, mut area, mut close, mut distant, mut edge) =
            (0, 0, 0, 0, 0, 0);
        for (i, &set) in filled.iter().enumerate() {
            if set == 0 {
                continue;
            }
            let p = rect.index(i, stride);
            area += 1;
            close += usize::from(page.distance[p] < 4.);
            distant += usize::from(page.distance[p] > 7.);
            if depth[i] > 1.5 {
                interior += 1;
                white += usize::from(page.gray[p] > 227);
            }
            edge += usize::from(contour(&filled, w, i));
        }
        if (interior as f64) < part.area as f64 * 0.75
            || (white as f64) < interior as f64 * 0.965
            || area as f64 > (w * h) as f64 * 0.49
        {
            return Some(());
        }
        let thickness = part.area as f64 / edge as f64;
        let coverage = close as f64 / area as f64;
        if ratio >= 0.97 && coverage >= 0.95 {
            self.anchors.push(thickness);
        } else if ratio <= 0.9 && coverage >= 0.32 && distant >= 80 {
            self.partials.push(Partial {
                thickness,
                rect,
                mask: filled,
            });
        }
        Some(())
    }

    fn unique(&self) -> Option<&Partial> {
        let mut eligible = self.partials.iter().filter(|partial| {
            let t = partial.thickness;
            self.anchors
                .iter()
                .filter(|&&a| a >= 0.55 * t && a <= 1.8 * t)
                .nth(1)
                .is_some()
        });
        let found = eligible.next()?;
        eligible.next().is_none().then_some(found)
    }
}

struct Hollow {
    rect: Rect,
    mask: Vec<u8>,
    near: f64,
    owned: f64,
    within: f64,
    near_selection: f64,
    rim: f64,
    pen: f64,
    paper: f64,
    spread: f64,
}

impl Hollow {
    fn matches(&self, a: &Self) -> bool {
        (a.rim - self.rim).abs() <= 0.38
            && (a.pen - self.pen).abs() <= 6.
            && (a.spread - self.spread).abs() <= 4.5
            && (a.paper - self.paper).abs() <= 5.
    }

    fn candidate(&self, anchors: &[&Self]) -> bool {
        self.owned < 0.88
            && self.within >= 1. / 3.
            && self.near_selection >= 0.66
            && self.near <= 23.0_f64.min(0.29 * self.rect.w.max(self.rect.h) as f64)
            && anchors.iter().filter(|a| self.matches(a)).nth(2).is_some()
    }
}

fn measure_hollow(
    page: &Page<'_>,
    selected: Rect,
    p: Component,
    runs: &[Run],
    strokes: &mut Vec<Hollow>,
) -> Option<()> {
    let r = p.rect();
    let stride = page.window.w;
    if r.w.min(r.h) < 9 || r.w.max(r.h) > 180 || p.margin(stride, page.window.h) <= 1 {
        return Some(());
    }
    let data = r.raster(runs, stride)?;
    let mask = enclosed(&data, r.w)?;
    let area = mask.iter().filter(|&&v| v != 0).count();
    if p.area as f64 > 0.52 * area as f64 || area as f64 > 0.73 * r.w as f64 * r.h as f64 {
        return Some(());
    }
    let margin = 16.min(area.div_ceil(r.w.max(r.h)));
    let mut inside = vec![0.; mask.len()];
    boundary_distances(&mask, r.w, &mut inside).then_some(())?;
    let (mut near, mut owned, mut within, mut shoulder) = (f64::INFINITY, 0, 0, 0);
    let (mut rim, mut ink, mut squares, mut samples, mut white, mut paper) = (0, 0., 0., 0, 0, 0.);
    for (i, &set) in mask.iter().enumerate() {
        if set == 0 {
            continue;
        }
        let index = r.index(i, stride);
        let x = page.window.x + index % stride;
        let y = page.window.y + index / stride;
        within += usize::from(selected.contains(x, y, 0));
        shoulder += usize::from(selected.contains(x, y, margin));
        let d = f64::from(page.distance[index]);
        near = near.min(d);
        owned += usize::from(d <= 1.4);
        rim += usize::from(contour(&mask, r.w, i));
        let level = f64::from(page.gray[index]);
        if data[i] != 0 {
            ink += level;
            squares += level * level;
        } else if f64::from(inside[i]) >= 4.2 {
            samples += 1;
            white += usize::from(level > 229.);
            paper += level;
        }
    }
    if samples < 20 || (white as f64) < 0.87 * samples as f64 {
        return Some(());
    }
    let pen = ink / p.area as f64;
    strokes.push(Hollow {
        rect: r,
        mask,
        near,
        owned: owned as f64 / area as f64,
        within: within as f64 / area as f64,
        near_selection: shoulder as f64 / area as f64,
        rim: p.area as f64 / rim as f64,
        pen,
        paper: paper / samples as f64,
        spread: (squares / p.area as f64 - pen * pen).max(0.).sqrt(),
    });
    Some(())
}

fn companions(page: &Page<'_>, selection: Rect, out: &mut [u8]) -> Option<bool> {
    if selection.w.min(selection.h) < 55 || page.gray.len() > 580_000 {
        return Some(false);
    }
    let mut dark = threshold(page.gray, 112)?;
    let mut strokes = Vec::new();
    scan(
        &mut dark,
        page.window.w,
        Neighbors::Eight,
        64,
        |part, runs| measure_hollow(page, selection, part, runs, &mut strokes),
    )?;
    let anchors: Vec<_> = strokes.iter().filter(|p| p.owned >= 0.91).collect();
    if anchors.len() < 3 {
        return Some(false);
    }
    let marked: Vec<_> = strokes
        .iter()
        .filter(|p| p.candidate(&anchors))
        .take(4)
        .collect();
    if marked.len() > 3 || marked.iter().filter(|p| p.owned < 0.1).count() != 1 {
        return Some(false);
    }
    for p in marked {
        p.rect.merge(&p.mask, out, page.window.w);
    }
    Some(true)
}

// Return the full window for companion marks alone. A clipped shape,
// including a union with marks, has tight bounds in the host protocol.
pub fn recover(
    width: usize,
    gray: &[u8],
    owned: &[u8],
    words: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let window = Rect::read(words)?;
    if window.w != width
        || window.pixels()? != gray.len()
        || gray.len() > 1_500_000
        || gray.len() != owned.len()
        || gray.len() != out.len()
    {
        return None;
    }
    let source = match words.len() {
        4 => None,
        8 => Some(Rect::read(&words[4..])?),
        _ => return None,
    };
    let page = Page {
        window,
        gray,
        distance: distances(owned, width)?,
    };
    let mut outlines = Outlines::default();
    let mut ink = threshold(gray, 145)?;
    scan(&mut ink, width, Neighbors::Eight, 100, |p, runs| {
        outlines.measure(&page, p, runs)
    })?;
    out.fill(0);
    let extras = if let Some(s) = source {
        companions(&page, s, out)?
    } else {
        false
    };
    if let Some(stroke) = outlines.unique() {
        stroke.rect.merge(&stroke.mask, out, width);
        Some(2)
    } else {
        Some(usize::from(extras))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ambiguous_partial_group_is_ignored() {
        let candidate = || Partial {
            rect: Rect {
                x: 2,
                y: 4,
                w: 8,
                h: 20,
            },
            thickness: 2.,
            mask: vec![1; 160],
        };
        let mut outlines = Outlines {
            anchors: vec![1.1, 3.6],
            partials: vec![candidate()],
        };
        assert!(outlines.unique().is_some());
        outlines.partials.push(candidate());
        assert!(outlines.unique().is_none());
    }
}
