//! Two adjacent groups of type with a shared glow. Only extend a stroke
//! where both pigment families have independent support from the selection.
use super::{Band, Layer, palette_index, palette_tone};
use crate::{
    Component, Neighbors, Rect,
    brush_layers::{paint, points},
    components::{plane, scan},
    masks::distances,
    pattern::Frame,
    rgba::{Rgb, spread},
};

fn prominent(frame: Frame<'_>, selected: &[u8]) -> Option<[Rgb; 2]> {
    let mut bins = [0u32; 512];
    for (&on, p) in selected.iter().zip(frame.lines().flatten()) {
        if on != 0 {
            bins[palette_index(p)] += 1
        }
    }
    let mut ranked = bins
        .into_iter()
        .enumerate()
        .filter(|&(_, n)| f64::from(n) >= 0.035 * selected.len() as f64)
        .collect::<Vec<_>>();
    // Preserve ascending bin index when equal counts have similar shades.
    ranked.sort_by_key(|&(_, count)| std::cmp::Reverse(count));
    let mut colors = Vec::<Rgb>::with_capacity(2);
    for (key, _) in ranked {
        let tone = palette_tone(key);
        let [b, g, r] = tone;
        if b.max(g).max(r) - b.min(g).min(r) < 144 {
            continue;
        }
        if colors
            .iter()
            .any(|c| c.iter().zip(tone).all(|(&a, b)| a.abs_diff(b) <= 64))
        {
            continue;
        }
        if colors.len() == 2 {
            return None;
        }
        colors.push(tone);
    }
    let [a, b]: [Rgb; 2] = colors.try_into().ok()?;
    a.iter()
        .zip(b)
        .any(|(&x, y)| x.abs_diff(y) > 140)
        .then_some([a, b])
}

struct Stencil<'a> {
    layer: Layer<'a>,
    selected: &'a [u8],
    area: Rect,
    model_width: usize,
    valid: Rect,
}

impl Stencil<'_> {
    fn group(&self, tone: Rgb, mask: &mut [u8], face: &mut [u8]) -> Option<Component> {
        let Rect { w, h, .. } = self.area;
        for (i, p) in self.layer.frame.lines().flatten().enumerate() {
            mask[i] = u8::from(
                self.layer.high[i].saturating_sub(self.layer.low[i]) >= 92 && spread(p, tone) < 55,
            );
        }
        let mut matched = 0;
        let mut letters = 0;
        let mut span = Component {
            left: w,
            top: h,
            ..Component::default()
        };
        scan(mask, w, Neighbors::Eight, 12, |part, runs| {
            if !part.interior(w, h) {
                return None;
            }
            let count = points(runs)
                .map(|i| self.selected[i] as usize)
                .sum::<usize>();
            if (count as f64) < 0.06 * part.area as f64 {
                return None;
            }
            paint(face, runs);
            matched += count;
            letters += usize::from(part.area as f64 >= 0.002 * w as f64 * h as f64);
            span.left = span.left.min(part.left);
            span.right = span.right.max(part.right);
            span.top = span.top.min(part.top);
            span.bottom = span.bottom.max(part.bottom);
            span.area += part.area;
            Some(())
        })?;
        let n = span.area as f64;
        if n < 0.06 * face.len() as f64
            || n > 0.21 * face.len() as f64
            || (matched as f64) < 0.94 * n
            || letters < 3
            || (span.width() as f64) < 0.27 * w as f64
            || (span.height() as f64) < 0.48 * h as f64
        {
            return None;
        }
        Some(span)
    }
    fn groups(&self, face: &mut [u8]) -> Option<()> {
        let [a, b] = prominent(self.layer.frame, self.selected)?;
        let mut mask = plane(face.len())?;
        let first = self.group(a, &mut mask, face)?;
        let second = self.group(b, &mut mask, face)?;
        let (left, right) = if first.left < second.left {
            (first, second)
        } else {
            (second, first)
        };
        let w = self.area.w as f64;
        if (right.left as f64) < left.right as f64 - 0.04 * w
            || ((right.right - left.left) as f64) < 0.82 * w
        {
            return None;
        }
        Some(())
    }
    fn common_glow(&self, d: &[f32]) -> bool {
        let mut rim = Band::default();
        let mut far = Band::default();
        for (&v, &paper) in d.iter().zip(self.layer.low) {
            if v > 1. && v < 5. {
                rim.record(paper > 160)
            }
            if (12.0..18.0).contains(&v) {
                far.record(paper > 160)
            }
        }
        rim.count >= 80
            && far.count >= 80
            && rim.hits as f64 >= 0.52 * rim.count as f64
            && rim.share() - far.share() >= 0.22
    }

    fn backing(&self, i: usize, edge: f32, d: f32, missed: f32) -> bool {
        let lo = self.layer.low[i];
        let hi = self.layer.high[i];
        let chroma = hi.saturating_sub(lo);
        d <= 15.
            && (d <= 2.25 || chroma <= 72)
            && (missed <= 22. || (edge <= 4. && d <= 14. && hi < 180 && lo >= 36 && chroma < 52))
    }
    fn complete(&self, mut face: Vec<u8>, out: &mut [u8], core: &mut [u8]) -> Option<bool> {
        let Rect { w, h, .. } = self.area;
        let d = distances(&face, w)?;
        if !self.common_glow(&d) {
            return Some(false);
        }
        for (v, &on) in face.iter_mut().zip(self.selected) {
            if on != 0 {
                *v = 0
            }
        }
        if !face.contains(&1) {
            return Some(false);
        }
        let missed = distances(&face, w)?;
        let edge = distances(self.selected, w)?;
        let mut extra = 0;
        for i in 0..d.len() {
            if self.selected[i] != 0 || !self.backing(i, edge[i], d[i], missed[i]) {
                continue;
            }
            let x = self.area.x + i % w;
            let y = self.area.y + i / w;
            if self.valid.contains(x, y, 0) {
                out[y * self.model_width + x] = 1;
                extra += 1;
            }
        }
        if extra == 0 || extra as f64 > 0.08 * w as f64 * h as f64 {
            return Some(false);
        }
        // Taper the backing in model coordinates. The top and bottom
        // exclusion distances are measured on the smaller source crop.
        for (pixel, &v) in core.iter_mut().zip(out.iter()) {
            *pixel = u8::from(v == 0);
        }
        let margin = distances(core, self.model_width)?;
        core.copy_from_slice(out);
        for (i, &v) in d.iter().enumerate() {
            if v <= 4. {
                continue;
            }
            let y = i / w;
            let k = self.area.index(i, self.model_width);
            if margin[k] <= 3. || y + 5 >= h || y < 3 {
                core[k] = 0;
            }
        }
        Some(true)
    }
}

pub fn split(
    width: usize,
    pixels: &[u8],
    words: &[u32],
    levels: (&[u8], &[u8]),
    selected: &[u8],
    model: &[u8],
    result: &mut [u8],
) -> Option<usize> {
    let (low, high) = levels;
    let &[stride, mw, x, y, vx, vy, vw, vh] = words else {
        return None;
    };
    let mw = mw as usize;
    if mw == 0
        || !model.len().is_multiple_of(mw)
        || model.len() > 1_500_000
        || result.len() != 2 * model.len()
        || selected.len() > 300_000
        || selected.len() != low.len()
        || selected.len() != high.len()
    {
        return None;
    }
    let frame = Frame::view(pixels, stride as usize, width, selected.len())?;
    let area = Rect {
        x: x as usize,
        y: y as usize,
        w: width,
        h: frame.h,
    };
    let valid = Rect::read(&[vx, vy, vw, vh])?;
    if !area.inside(mw, model.len() / mw) || !valid.inside(mw, model.len() / mw) {
        return None;
    }
    let stencil = Stencil {
        layer: Layer { frame, low, high },
        selected,
        model_width: mw,
        area,
        valid,
    };
    let mut face = plane(selected.len())?;
    if stencil.groups(&mut face).is_none() {
        return Some(0);
    }
    let (out, core) = result.split_at_mut(model.len());
    out.copy_from_slice(model);
    stencil.complete(face, out, core).map(usize::from)
}
