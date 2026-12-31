//! Keep antialiasing only on the verified paper side of a horizontal rule.
use crate::{
    components::plane, masks::distances, pattern::Frame, stroke::frames, vertical::spans,
    windows::Rect,
};
use std::ops::Range;

struct Gutter<'a> {
    page: Frame<'a>,
    bounds: Rect,
    caption: Rect,
    core: &'a [u8],
    bank: usize,
    starts: [usize; 2],
    distance: Vec<f32>,
    to_ink: Vec<f32>,
}

fn high(&[b, g, r, _]: &[u8; 4]) -> u8 {
    b.max(g).max(r)
}
fn low(&[b, g, r, _]: &[u8; 4]) -> u8 {
    b.min(g).min(r)
}

impl<'a> Gutter<'a> {
    fn read(width: usize, bitmap: &'a [u8], core: &'a [u8], plan: &[u32]) -> Option<Self> {
        let page = Frame::page(bitmap, width)?;
        let (b, r) = frames(*plan.get(2)? as usize, core.len(), plan)?;
        if !(13..=156).contains(&r.w)
            || !(13..=141).contains(&r.h)
            || b.w > r.w + 16
            || b.h > r.h + 16
            || !b.inside(width, page.h)
            || !r.inside(width, page.h)
        {
            return None;
        }
        let bank = ((r.w - 1) / 2).clamp(17, 41);
        if r.x < bank + 4 || r.x + r.w + bank + 4 >= width {
            return None;
        }
        let mut ink = plane(core.len())?;
        for (i, bit) in ink.iter_mut().enumerate() {
            *bit = u8::from(core[i] != 0 && high(page.at(b.index(i, width))) < 160);
        }
        Some(Self {
            page,
            bounds: b,
            caption: r,
            core,
            bank,
            starts: [r.x - bank - 3, r.x + r.w + 3],
            distance: distances(core, b.w)?,
            to_ink: distances(&ink, b.w)?,
        })
    }

    fn solid(&self, y: usize) -> bool {
        self.starts.iter().all(|&x| {
            let n = (x..x + self.bank)
                .filter(|&u| high(self.page.pixel(u, self.bounds.y + y)) < 65)
                .count();
            n as f64 >= self.bank as f64 * 0.84
        })
    }
    fn white(&self, rows: Range<usize>) -> bool {
        let span = 12.max(self.bank / 2);
        let area = (rows.len() * span) as f64;
        let starts = [self.starts[0] + self.bank - span, self.starts[1]];
        starts.iter().all(|&start| {
            let (mut white, mut bright) = (0usize, 0usize);
            for y in rows.clone() {
                for x in start..start + span {
                    let v = low(self.page.pixel(x, self.bounds.y + y));
                    white += usize::from(v > 249);
                    bright += usize::from(v >= 254);
                }
            }
            white as f64 >= 0.967 * area && bright as f64 >= 0.5 * area
        })
    }

    fn ink_on_paper(&self, rows: Range<usize>, out: &mut [u8]) -> bool {
        let (mut exposed, mut white, mut inside, mut dark) = (0usize, 0usize, 0usize, 0usize);
        let mut added = false;
        out.copy_from_slice(self.core);
        for y in rows {
            for x in 0..self.bounds.w {
                let i = y * self.bounds.w + x;
                let p = self.page.pixel(self.bounds.x + x, self.bounds.y + y);
                let (hi, lo) = (high(p), low(p));
                if self.distance[i] > 5. {
                    exposed += 1;
                    white += usize::from(lo > 247);
                }
                if self.core[i] != 0 {
                    inside += 1;
                    dark += usize::from(hi < 100);
                } else if f64::from(self.distance[i]) <= 6.2
                    && f64::from(self.to_ink[i]) <= 6.3
                    && hi < 255
                    && hi - lo <= 10
                {
                    out[i] = 1;
                    added = true;
                }
            }
        }
        exposed >= 45
            && white as f64 >= exposed as f64 * 0.976
            && inside >= 60
            && dark >= 16
            && added
    }

    fn knockout(&self, rule: Range<usize>, out: &mut [u8]) -> Option<()> {
        let mut mask = plane(out.len())?;
        let value = |i| low(self.page.at(self.bounds.index(i, self.page.w)));
        for (i, bit) in mask.iter_mut().enumerate() {
            *bit = u8::from(self.core[i] != 0 && value(i) > 130);
        }
        let reach = distances(&mask, self.bounds.w)?;
        for i in rule.start * self.bounds.w..rule.end * self.bounds.w {
            if self.distance[i] <= 2.25 && reach[i] <= 2.25 && value(i) > 55 {
                out[i] = 1;
            }
        }
        Some(())
    }

    fn faces(&self, rule: &Range<usize>) -> [Range<usize>; 2] {
        let bottom = rule.end - 1;
        let top = rule.start;
        let h = self.caption.h;
        [
            bottom + 4..self.bounds.h.min(bottom + h),
            (top + 1).saturating_sub(h)..top.saturating_sub(3),
        ]
    }
}

pub fn complete(
    width: usize,
    bitmap: &[u8],
    core: &[u8],
    plan: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    if out.len() != core.len() {
        return None;
    }
    let gutter = Gutter::read(width, bitmap, core, plan)?;
    for rule in spans(gutter.bounds.h, |y| gutter.solid(y)) {
        if !(2..=13).contains(&rule.len()) {
            continue;
        }
        for rows in gutter.faces(&rule) {
            if rows.len() >= 9 && gutter.white(rows.clone()) && gutter.ink_on_paper(rows, out) {
                gutter.knockout(rule, out)?;
                return Some(1);
            }
        }
    }
    Some(0)
}
