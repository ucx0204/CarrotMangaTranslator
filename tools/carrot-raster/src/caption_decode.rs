//! Validate a decoded caption without retaining per-pixel pairs or allocating
//! a new list of samples at each letter. Differences use half-tone units.
use crate::{flow::Size, pattern::Frame};

struct Caption<'a> {
    source: Frame<'a>,
    decoded: Frame<'a>,
    level: u8,
    mask: &'a [u8],
    levels: Option<&'a [u8]>,
}
#[derive(Default)]
struct Evidence {
    count: usize,
    agree: usize,
    ink: usize,
    erased: usize,
    left: usize,
    right: usize,
}

#[derive(Default)]
struct Section {
    count: usize,
    quiet: usize,
    low: usize,
}

impl Section {
    fn sample(&mut self, twice_delta: u16) {
        self.count += 1;
        self.quiet += usize::from(twice_delta < 34);
        self.low += usize::from(twice_delta < 56);
    }
    fn erased(&self) -> bool {
        self.count >= 12
            && self.quiet > self.count / 2
            && self.low > (0.65 * self.count as f64) as usize
    }
}

impl Caption<'_> {
    fn evidence(&self) -> Evidence {
        let mut stats = Evidence {
            left: self.source.w,
            ..Default::default()
        };
        for (i, &bit) in self.mask.iter().enumerate() {
            if bit == 0 {
                continue;
            }
            let x = i % self.source.w;
            stats.left = stats.left.min(x);
            stats.right = stats.right.max(x);
            stats.count += 1;
            let near = self.decoded.at(i)[..3]
                .iter()
                .all(|v| v.abs_diff(self.level) <= 25);
            stats.agree += usize::from(near);
            if self.source.at(i)[1].abs_diff(self.level) > 90 {
                stats.ink += 1;
                stats.erased += usize::from(near);
            }
        }
        stats
    }

    fn contrast(&self, x: usize, y: usize) -> Option<u16> {
        let mut bank = [0u8; 49];
        let mut n = 0;
        for v in y.saturating_sub(3)..self.source.h.min(y + 4) {
            for u in x.saturating_sub(3)..self.source.w.min(x + 4) {
                if self.source.pixel(u, v)[1].abs_diff(self.level) < 10 {
                    bank[n] = self.decoded.pixel(u, v)[1];
                    n += 1;
                }
            }
        }
        if n < 3 {
            return None;
        }
        bank[..n].sort_unstable();
        let middle = u16::from(bank[(n - 1) / 2]) + u16::from(bank[n / 2]);
        Some((2 * u16::from(self.decoded.pixel(x, y)[1])).abs_diff(middle))
    }

    fn erased(&self, stats: &Evidence) -> bool {
        let (w, h) = (self.source.w, self.source.h);
        if self.levels.is_some()
            || !(7..=75).contains(&h)
            || w < 5 * h
            || stats.right.saturating_sub(stats.left) < 74
        {
            return false;
        }
        let mut sections: [Section; 8] = Default::default();
        let span = stats.right - stats.left + 1;
        for (i, &bit) in self.mask.iter().enumerate() {
            if bit == 0 || self.source.at(i)[1].abs_diff(self.level) <= 115 {
                continue;
            }
            let x = i % w;
            if let Some(delta) = self.contrast(x, i / w) {
                sections[8 * (x - stats.left) / span].sample(delta);
            }
        }
        sections.iter().all(Section::erased)
    }

    fn restore(&self, pixels: &mut [u8]) -> usize {
        let stats = self.evidence();
        let restore = (stats.agree as f64) < 0.68 * stats.count as f64
            || self.levels.is_none() && (stats.erased as f64) < 0.68 * stats.ink as f64;
        if restore && ((stats.agree as f64) < 0.22 * stats.count as f64 || !self.erased(&stats)) {
            return 0;
        }
        let lo = self.level.saturating_sub(1);
        let hi = self.level.saturating_add(1);
        for (i, pixel) in pixels.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            if self.mask[i] == 0 {
                continue;
            }
            let source = self.source.at(i);
            if restore && source[1].abs_diff(self.level) <= 4 {
                pixel.copy_from_slice(&source[..3]);
            } else if let Some(levels) = self.levels {
                pixel.fill(levels[i]);
            } else {
                for (v, &predicted) in pixel.iter_mut().zip(self.decoded.at(i)) {
                    *v = predicted.clamp(lo, hi);
                }
            }
        }
        1
    }
}

pub fn refine(
    width: usize,
    source: &[u8],
    prediction: &[u8],
    mask: &[u8],
    levels: &[u8],
    plan: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let size = Size::from_plane(mask.len(), width)?;
    let &[stride, level, plate] = plan else {
        return None;
    };
    if out.len() != 3 * size.len() || plate > 1 || plate == 1 && levels.len() != size.len() {
        return None;
    }
    let caption = Caption {
        source: Frame::view(source, stride as usize, width, size.len())?,
        decoded: Frame::view(prediction, stride as usize, width, size.len())?,
        mask,
        level: u8::try_from(level).ok()?,
        levels: (plate == 1).then_some(levels),
    };
    Some(caption.restore(out))
}
