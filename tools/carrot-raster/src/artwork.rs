//! Classify display lettering from selected ink and the exposed drawing.
//! The strided and compact variants share all tone tests.
use crate::{
    Neighbors, Rect,
    components::{plane, scan},
    masks::distances,
    pattern::{Frame, weighted_luma},
    stroke::ink_pixels,
    windows::mask_bounds,
};

#[derive(Default)]
struct Tones {
    marked: usize,
    dark: usize,
    pale: usize,
    coloured: usize,
}

fn span([b, g, r, _]: [u8; 4]) -> u8 {
    b.max(g).max(r) - b.min(g).min(r)
}
fn level(p: &[u8; 4]) -> f64 {
    f64::from(weighted_luma(p)) / 256.
}

struct Artwork<'a> {
    frame: Frame<'a>,
    mask: &'a [u8],
}

impl<'a> Artwork<'a> {
    fn read(w: usize, stride: usize, page: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        if mask.len() > 16 << 20 {
            return None;
        }
        Some(Self {
            frame: Frame::view(page, stride, w, mask.len())?,
            mask,
        })
    }
    fn tones(&self) -> Tones {
        let mut stats = Tones::default();
        for (p, &on) in self.frame.lines().flatten().zip(self.mask) {
            stats.coloured += usize::from(span(*p) > 38);
            if on == 0 {
                continue;
            }
            let v = level(p);
            stats.marked += 1;
            stats.dark += usize::from(v < 105.);
            stats.pale += usize::from(v > 225.);
        }
        stats
    }

    fn two_tone(&self, rect: Rect) -> Option<bool> {
        let cols = rect.w.div_ceil(4);
        let rows = rect.h.div_ceil(4);
        let mut black = plane(cols * rows)?;
        let mut grey = plane(black.len())?;
        let (mut marked, mut coloured) = (0, 0);
        for i in 0..black.len() {
            let x = rect.x + 4 * (i % cols);
            let y = rect.y + 4 * (i / cols);
            let p = self.frame.pixel(x, y);
            let chroma = span(*p);
            let owned = self.mask[y * self.frame.w + x] != 0;
            marked += usize::from(owned);
            coloured += usize::from(owned && chroma > 14);
            let outside = !owned || chroma > 8;
            black[i] = u8::from(outside || p[1] > 31);
            grey[i] = u8::from(outside || !(55..=129).contains(&p[1]));
        }
        if marked < 4000 || coloured as f64 > 0.012 * marked as f64 {
            return Some(false);
        }
        let radius = 1.5f64.max(rect.w.min(rect.h) as f64 * 0.013 / 4.);
        let interior = |plane: &[u8]| {
            let field = distances(plane, cols)?;
            let n = field.iter().filter(|&&v| f64::from(v) > radius).count();
            Some(n as f64 / marked as f64)
        };
        Some(interior(&black)? > 0.105 && interior(&grey)? > 0.045)
    }

    fn textured(&self) -> Option<bool> {
        let distance = distances(self.mask, self.frame.w)?;
        let (mut n, mut midtones, mut total, mut square) = (0, 0, 0., 0.);
        for (p, d) in self.frame.lines().flatten().zip(distance) {
            if d <= 6. || d >= 27. {
                continue;
            }
            let v = level(p);
            n += 1;
            total += v;
            square += v * v;
            midtones += usize::from((55.0..=216.).contains(&v));
        }
        let count = n as f64;
        Some(
            n > 100
                && midtones as f64 > 0.1 * count
                && square / count - (total / count).powi(2) > 324.,
        )
    }
    fn illustrated(&self, rect: Rect, dense: bool) -> Option<bool> {
        let t = self.tones();
        let marked = t.marked as f64;
        let coverage = marked / (rect.w * rect.h) as f64;
        if t.marked < 10600
            || coverage <= 0.13
            || (coverage >= 0.91) != dense
            || t.coloured as f64 >= 0.07 * self.mask.len() as f64
            || t.dark as f64 <= 0.075 * marked
            || t.dark as f64 >= 0.76 * marked
            || t.pale as f64 <= 0.12 * marked
        {
            return Some(false);
        }
        self.textured()
    }
    fn strokes(&self, w: f64, h: f64, mask: &mut [u8]) -> Option<bool> {
        for ((on, p), &marked) in mask
            .iter_mut()
            .zip(self.frame.lines().flatten())
            .zip(self.mask)
        {
            *on = u8::from(marked != 0 && p[1] < 150);
        }
        let mut large = 0;
        scan(
            mask,
            self.frame.w,
            Neighbors::Eight,
            (0.002 * w * h).round() as usize,
            |part, _| {
                large += usize::from(
                    part.width() as f64 > 0.035 * w && part.height() as f64 > 0.085 * h,
                );
                Some(())
            },
        )?;
        Some((5..=40).contains(&large))
    }

    fn falloff(&self, distance: &[f32], radius: f64) -> bool {
        let (mut inner, mut middle, mut outer) =
            (Band::default(), Band::default(), Band::default());
        for (&value, p) in distance.iter().zip(self.frame.lines().flatten()) {
            let d = f64::from(value);
            if d > 0. && d <= 0.29 * radius {
                inner.sample(p[1]);
            } else if d > 0.61 * radius && d <= 0.95 * radius {
                middle.sample(p[1]);
            } else if d > 1.58 * radius && d <= 2.35 * radius {
                outer.sample(p[1]);
            }
        }
        inner.n >= 400
            && middle.n >= 400
            && outer.n >= 400
            && inner.white() >= 0.7
            && inner.dark() < 0.065
            && middle.dark() > inner.dark() + 0.014
            && outer.dark() > middle.dark() + 0.025
            && outer.white() < inner.white() - 0.065
    }
    fn drawing(&self, distance: &[f32], radius: f64, work: &mut [u8]) -> Option<Vec<f32>> {
        for ((ink, p), &d) in work
            .iter_mut()
            .zip(self.frame.lines().flatten())
            .zip(distance)
        {
            *ink = u8::from(p[1] < 75 && d > 2.);
        }
        let mut marks = plane(work.len())?;
        scan(work, self.frame.w, Neighbors::Eight, 110, |_, runs| {
            let (mut outside, mut near) = (false, 0);
            for i in ink_pixels(runs) {
                let d = f64::from(distance[i]);
                outside |= d > radius + 8.;
                near += usize::from(d < radius);
            }
            if outside && near >= 5 {
                for r in runs {
                    marks[r.range()].fill(1);
                }
            }
            Some(())
        })?;
        distances(&marks, self.frame.w)
    }
}

#[derive(Default)]
struct Band {
    n: usize,
    pale: usize,
    ink: usize,
}
impl Band {
    fn sample(&mut self, v: u8) {
        self.n += 1;
        self.pale += usize::from(v > 244);
        self.ink += usize::from(v < 155);
    }
    fn dark(&self) -> f64 {
        self.ink as f64 / self.n as f64
    }
    fn white(&self) -> f64 {
        self.pale as f64 / self.n as f64
    }
}

pub fn classify(width: usize, page: &[u8], mask: &[u8], config: &[u32]) -> Option<usize> {
    let &[stride, mode] = config else {
        return None;
    };
    let art = Artwork::read(width, stride as usize, page, mask)?;
    let frame = Rect {
        x: 0,
        y: 0,
        w: width,
        h: art.frame.h,
    };
    let Some(bounds) = mask_bounds(mask, width, frame)? else {
        return Some(0);
    };
    let short = bounds.w.min(bounds.h);
    let long = bounds.w.max(bounds.h);
    let matched = match mode {
        0 | 1 => short >= 95 && long >= 180 && art.illustrated(bounds, mode == 1)?,
        2 => short >= 250 && art.two_tone(bounds)?,
        _ => return None,
    };
    Some(usize::from(matched))
}

pub fn wash(
    width: usize,
    page: &[u8],
    mask: &[u8],
    config: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let &[stride, w, h, radius] = config else {
        return None;
    };
    let art = Artwork::read(width, stride as usize, page, mask)?;
    if out.len() != mask.len()
        || mask.len() > 1_450_000
        || w as usize > width
        || h as usize > art.frame.h
    {
        return None;
    }
    let (w, h, r) = (f64::from(w), f64::from(h), f64::from(radius));
    let t = art.tones();
    let n = t.marked as f64;
    if n < 0.19 * w * h
        || n > 0.77 * w * h
        || (t.pale as f64) < 0.2 * n
        || t.coloured as f64 > 0.01 * n
    {
        return Some(0);
    }
    if !art.strokes(w, h, out)? {
        return Some(0);
    }
    let near = distances(mask, width)?;
    if !art.falloff(&near, r) {
        return Some(0);
    }
    let exposed = art.drawing(&near, r, out)?;
    for i in 0..out.len() {
        out[i] = u8::from(mask[i] != 0 || (f64::from(near[i]) < r && f64::from(exposed[i]) > 1.7));
    }
    Some(1)
}
