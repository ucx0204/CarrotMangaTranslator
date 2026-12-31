//! A dark outline can be attached to unrelated art even after the printed
//! faces have been cleared. Infer the two-dimensional screen from the crop,
//! then require evidence from every closed interior independently.
use crate::{
    Rect,
    brush_layers::{paint, points},
    components::{Neighbors, Run, plane, scan},
    masks::{distances, expand_chamfer},
    ownership::length,
    reviewed_sound::Snapshot,
    rgba::{Image, spread},
    screen,
};

fn eligible(rect: Rect) -> bool {
    rect.w.min(rect.h) >= 36
        && rect
            .pixels()
            .is_some_and(|n| (4_400..=400_000).contains(&n))
}

struct Face {
    gray: Vec<u8>,
    dots: Vec<u8>,
    inside: Vec<u8>,
    stroke: Vec<u8>,
    groups: Vec<Vec<Run>>,
}

// Filter out individual points in paper grain and long hatch segments.
fn dot_mask(gray: &[u8], w: usize) -> Option<Option<(Vec<u8>, usize)>> {
    let mut dark: Vec<_> = gray.iter().map(|&v| u8::from(v < 115)).collect();
    let mut mask = plane(gray.len())?;
    let (mut count, mut mass) = (0usize, 0usize);
    scan(&mut dark, w, Neighbors::Eight, 5, |b, runs| {
        let a = b.width().min(b.height());
        let c = b.width().max(b.height());
        if a >= 2 && c <= 7 && c as f64 <= 1.6 * a as f64 && b.area * 2 >= a * c {
            paint(&mut mask, runs);
            count += 1;
            mass += b.area;
        }
        Some(())
    })?;
    Some((count >= 40 && mass as f64 >= 0.016 * gray.len() as f64).then_some((mask, mass)))
}

fn period(gray: &[u8], w: usize, dots: &[u8]) -> Option<Option<f64>> {
    let bank = expand_chamfer(dots, w, 2.)?;
    let size = bank.iter().filter(|&&v| v != 0).count();
    let step = (size / 1300).max(1);
    let indices: Vec<_> = bank
        .iter()
        .enumerate()
        .filter_map(|(i, &v)| (v != 0).then_some(i as u32))
        .step_by(step)
        .collect();
    let mut result = [0.; 130 * 3];
    let count = screen::offsets(w, gray, &bank, &indices, &[180.], &mut result)?;
    let axes: Vec<_> = result.as_chunks::<3>().0[..count]
        .iter()
        .filter_map(|&[x, y, cost]| {
            let pitch = length(x, y);
            (cost <= 0.43 && pitch <= 12.).then_some((x, y, pitch))
        })
        .collect();
    let found = axes.iter().find(|&&(x, y, pitch)| {
        axes.iter()
            .any(|&(a, b, k)| (x * b - a * y).abs() > 0.7 * pitch * k)
    });
    Some(found.map(|s| s.2))
}

impl Face {
    fn measure(gray: Vec<u8>, w: usize) -> Option<Option<Self>> {
        let Some((dots, mass)) = dot_mask(&gray, w)? else {
            return Some(None);
        };
        let h = gray.len() / w;
        let mut bright: Vec<_> = gray
            .iter()
            .zip(&dots)
            .map(|(&v, &bit)| u8::from(v >= 124 || bit != 0))
            .collect();
        let mut groups = vec![];
        let mut sum = 0usize;
        let mut inside = plane(gray.len())?;
        scan(&mut bright, w, Neighbors::Eight, 180, |part, runs| {
            if part.margin(w, h) == 0 {
                return Some(());
            }
            let n = points(runs).filter(|&i| dots[i] != 0).count();
            if (n as f64) < 48f64.max(0.1 * part.area as f64) || n as f64 > 0.35 * part.area as f64
            {
                return Some(());
            }
            sum += n;
            paint(&mut inside, runs);
            groups.push(runs.to_vec());
            Some(())
        })?;
        if !(2..=24).contains(&groups.len()) || (sum as f64) < 0.93 * mass as f64 {
            return Some(None);
        }
        let Some(pitch) = period(&gray, w, &dots)? else {
            return Some(None);
        };
        let mut stroke = expand_chamfer(&inside, w, (1.4 * pitch).round().min(11.))?;
        for (i, v) in stroke.iter_mut().enumerate() {
            *v &= u8::from(inside[i] == 0 && gray[i] < 195);
        }
        Some(Some(Self {
            gray,
            dots,
            inside,
            stroke,
            groups,
        }))
    }

    fn erased(&self, f: &Snapshot<'_>) -> Option<bool> {
        let (mut saved, mut outline, mut cleared) = (0usize, 0usize, 0usize);
        let mut retained = plane(self.gray.len())?;
        for (i, bit) in retained.iter_mut().enumerate() {
            let z = f.after[i];
            let selected = f.selected(i);
            if z[3] != 255 || (!selected && spread(&f.before[i], [z[0], z[1], z[2]]) > 2) {
                return Some(false);
            }
            saved += usize::from(selected);
            if self.stroke[i] == 0 || self.gray[i] >= 115 {
                continue;
            }
            outline += 1;
            let change = i16::from(z[1]) - i16::from(self.gray[i]);
            cleared += usize::from(change >= 65);
            *bit = u8::from(change.abs() <= 6);
        }
        let area = self.gray.len() as f64;
        if saved as f64 >= 0.88 * area
            || outline as f64 <= 0.045 * area
            || (cleared as f64) < 0.76 * outline as f64
        {
            return Some(false);
        }
        let mut broad = false;
        scan(&mut retained, f.rect.w, Neighbors::Eight, 28, |b, _| {
            broad |= b.area as f64 >= 4.5 * b.width().max(b.height()) as f64;
            Some(())
        })?;
        Some(!broad && self.groups.iter().all(|group| self.erased_cell(f, group)))
    }

    fn erased_cell(&self, f: &Snapshot<'_>, group: &[Run]) -> bool {
        let (mut total, mut light, mut changed, mut retained) = (0usize, 0usize, 0usize, 0usize);
        for i in points(group) {
            if self.dots[i] == 0 {
                continue;
            }
            let v = f.after[i][1];
            let difference = i16::from(v) - i16::from(self.gray[i]);
            total += 1;
            light += usize::from(v >= 170);
            changed += usize::from(difference > 28);
            retained += usize::from(difference.abs() <= 10);
        }
        let total = total as f64;
        light as f64 >= 0.74 * total
            && changed as f64 >= 0.86 * total
            && retained as f64 <= 0.08 * total
    }

    fn separate(
        mut self,
        w: usize,
        peer: &[u8],
        model: &mut [u8],
        paste: &mut [u8],
    ) -> Option<usize> {
        for (a, b) in self.inside.iter_mut().zip(&self.stroke) {
            *a |= *b
        }
        let distance = distances(&self.inside, w)?;
        let mut same = peer.to_vec();
        let mut area = 0;
        let mut touches = false;
        scan(&mut same, w, Neighbors::Eight, 4, |b, runs| {
            touches |= points(runs).any(|i| distance[i] < 9.);
            area += b.area;
            Some(())
        })?;
        if touches || area < 24 {
            return Some(0);
        }
        for (i, &d) in distance.iter().enumerate() {
            model[i] = u8::from(d <= 1.);
            paste[i] = u8::from(d <= 2.5);
        }
        Some(1)
    }
}

pub fn saved(w: usize, before: &[u8], after: &[u8], mask: &[u8], rect: &[u32]) -> Option<usize> {
    let f = Snapshot::read(w, before, after, mask, rect)?;
    if !eligible(f.rect) {
        return Some(0);
    }
    let mut gray = Vec::with_capacity(f.before.len());
    for &[b, g, r, a] in f.before {
        if a != 255 || b != g || g != r {
            return Some(0);
        }
        gray.push(g)
    }
    let Some(face) = Face::measure(gray, f.rect.w)? else {
        return Some(0);
    };
    Some(usize::from(face.erased(&f)?))
}

pub fn separate(
    width: usize,
    page: &[u8],
    rect: &[u32],
    peer: &[u8],
    model: &mut [u8],
    paste: &mut [u8],
) -> Option<usize> {
    let image = Image::new(width, page)?;
    let b = Rect::read(rect)?;
    if rect.len() != 4
        || !b.inside(width, image.height)
        || b.pixels()? != peer.len()
        || model.len() != peer.len()
        || paste.len() != peer.len()
    {
        return None;
    }
    if !eligible(b) {
        return Some(0);
    }
    let mut gray = Vec::with_capacity(peer.len());
    for y in b.rows() {
        for &[lo, g, r, a] in &image.pixels[image.full().row(y, b)] {
            if a != 255 || lo != g || r != g {
                return Some(0);
            }
            gray.push(g);
        }
    }
    let Some(face) = Face::measure(gray, b.w)? else {
        return Some(0);
    };
    face.separate(b.w, peer, model, paste)
}
