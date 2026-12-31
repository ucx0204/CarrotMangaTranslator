//! Recover the white layer over a translucent speech balloon. The two
//! constant-opacity fits match the host's aligned-ink and dot-screen paths.
//! Only an independent, verified text mask enables the soft-paper fit.
use crate::{
    Rect,
    rgba::{Image, Pixel},
};
mod wash;

struct Panel<'a> {
    width: usize,
    word: Rect,
    frame: Rect,
    src: &'a [Pixel],
    image: &'a [Pixel],
    owner: &'a [u8],
}

struct Banks {
    hist: [u32; 256],
    selected: usize,
    black: usize,
    cleared: usize,
    lost: usize,
}

#[inline]
fn gray([b, g, r, a]: Pixel) -> bool {
    a == 255 && b.abs_diff(g) <= 5 && r.abs_diff(g) <= 5
}
#[inline]
fn lift(value: u8, opacity: u32) -> u8 {
    let v = u32::from(value);
    (v + ((255 - v) * opacity + 127) / 255) as u8
}

impl Panel<'_> {
    fn indices(&self, r: Rect) -> impl Iterator<Item = usize> {
        r.rows().flat_map(move |y| {
            let start = y * self.width + r.x;
            start..start + r.w
        })
    }

    fn banks(&self, pixels: &[Pixel]) -> Option<Banks> {
        let mut b = Banks {
            hist: [0; 256],
            selected: 0,
            black: 0,
            cleared: 0,
            lost: 0,
        };
        for i in self.indices(self.frame) {
            if !gray(self.src[i]) {
                return None;
            }
            let s = self.src[i][1];
            let d = self.image[i][1];
            if self.owner[i] != 0 {
                b.selected += 1;
                b.black += usize::from(s < 65);
                if s > 150 && d < 90 {
                    b.cleared += 1;
                    b.lost += usize::from(pixels[i][1] < 116);
                }
            } else if d <= 62 {
                let base = 255 - usize::from(d);
                let opacity = (255 * usize::from(s.saturating_sub(d)) + base / 2) / base;
                b.hist[opacity] += 1;
            }
        }
        Some(b)
    }

    // Black alone could be the balloon edge. Require the same transmission
    // on both sides, including exposed whites and midtones.
    fn aligned(&self, b: &Banks) -> Option<u32> {
        if b.selected < 1800 || b.black * 40 < b.selected || b.cleared * 100 < 8 * b.selected {
            return None;
        }
        let count = b.hist.iter().sum::<u32>();
        if count < 260 {
            return None;
        }
        let mut n = 0;
        let opacity = b.hist.iter().position(|v| {
            n += v;
            2 * n >= count
        })? as u32;
        if !(48..=210).contains(&opacity) {
            return None;
        }
        let mut total = 0;
        let mut matches = 0;
        let mut white = 0;
        let mut mid = 0;
        let mut left = 0;
        let mut right = 0;
        let center = self.frame.x + self.frame.w.div_ceil(2);
        for i in self.indices(self.frame) {
            if self.owner[i] != 0 {
                continue;
            }
            total += 1;
            let value = self.image[i][1];
            if lift(value, opacity).abs_diff(self.src[i][1]) > 20 {
                continue;
            }
            matches += 1;
            match value {
                216.. => white += 1,
                73.. => mid += 1,
                _ if i % self.width < center => left += 1,
                _ => right += 1,
            }
        }
        (matches * 10 >= 9 * total
            && 200 * white.min(mid) >= 11 * total
            && left.min(right) >= 40
            && left.min(right) * 25 >= total)
            .then_some(opacity)
    }
}

const TILE: usize = 12;
struct Vote {
    quarter: usize,
    gain: f64,
    density: f64,
}

#[derive(Default)]
struct Tone {
    sum: f64,
    squares: f64,
}
impl Tone {
    fn add(&mut self, pixel: u8) {
        let ink = f64::from(255 - pixel);
        self.sum += ink;
        self.squares += ink * ink;
    }
    fn variance(&self, n: f64) -> f64 {
        self.squares - self.sum * self.sum / n
    }
}

impl Panel<'_> {
    // A tile straddling the selection edge can still identify the dot
    // contrast when the generated screen has a different phase.
    fn tile(&self, x: usize, y: usize, possible: &mut usize) -> Option<Vote> {
        let mut before = Tone::default();
        let mut after = Tone::default();
        let mut count = 0;
        let mut ink = 0;
        for i in self.indices(Rect {
            x,
            y,
            w: TILE,
            h: TILE,
        }) {
            if self.owner[i] != 0 {
                continue;
            }
            count += 1;
            before.add(self.src[i][1]);
            after.add(self.image[i][1]);
            ink += usize::from(self.src[i][1] < 130);
        }
        let n = count as f64;
        if count == TILE * TILE
            || count * 100 < 36 * TILE * TILE
            || after.sum < 24.0 * n
            || before.sum < 8.0 * n
        {
            return None;
        }
        let variance = after.variance(n);
        if variance < 24.0 * 24.0 * n {
            return None;
        }
        *possible += 1;
        let mean = before.sum / after.sum;
        let spread = (before.variance(n).max(0.0) / variance).sqrt();
        if ink * 20 > count
            || !(0.13..=0.64).contains(&mean)
            || !(0.13..=0.67).contains(&spread)
            || (mean - spread).abs() >= 0.16
        {
            return None;
        }
        let f = self.frame;
        let quarter =
            usize::from(2 * (x - f.x) + TILE > f.w) + 2 * usize::from(2 * (y - f.y) + TILE > f.h);
        Some(Vote {
            quarter,
            gain: 0.65 * spread + 0.35 * mean,
            density: after.sum / n,
        })
    }

    fn screen(&self, b: &Banks) -> Option<u32> {
        let f = self.frame;
        if f.w.min(f.h) < 142
            || b.selected < 8200
            || (b.black as f64) < 0.065 * b.selected as f64
            || (b.lost as f64) < 0.032 * b.selected as f64
        {
            return None;
        }
        let mut possible = 0;
        let mut votes = Vec::new();
        for y in (f.y..=f.y + f.h - TILE).step_by(TILE) {
            for x in (f.x..=f.x + f.w - TILE).step_by(TILE) {
                if let Some(v) = self.tile(x, y, &mut possible) {
                    votes.push(v)
                }
            }
        }
        if votes.len() < 22 || votes.len() * 100 < 82 * possible {
            return None;
        }
        let mid = votes.len() / 2;
        let gain = votes
            .select_nth_unstable_by(mid, |a, b| a.gain.total_cmp(&b.gain))
            .1
            .gain;
        let mut quarters = [0usize; 4];
        let mut white = 0;
        let mut dark = 0;
        for v in &votes {
            if (v.gain - gain).abs() > 0.11 {
                continue;
            }
            quarters[v.quarter] += 1;
            white += usize::from(v.density < 64.0);
            dark += usize::from(v.density > 80.0);
        }
        let n = quarters.iter().sum::<usize>();
        ((n as f64) >= 0.55 * votes.len() as f64
            && quarters.iter().all(|&q| q >= 2)
            && white.min(dark) >= 5)
            .then(|| (255.0 * (1.0 - gain)).round() as u32)
    }
}

/// A rejected proposal never writes. Status 1 is a constant opacity, 2 a
/// verified soft wash. The alpha channel and all other blocks stay intact.
pub fn balloon_opacity(
    width: usize,
    original: &[u8],
    decoded: &[u8],
    owner: &[u8],
    core: &[u8],
    spec: &[u32],
    pixels: &mut [u8],
) -> Option<usize> {
    let src = Image::new(width, original)?;
    let h = src.height;
    let n = src.pixels.len();
    let b = Rect::read(spec)?;
    if spec.len() != 5
        || spec[4] > 1
        || !b.inside(width, h)
        || b.pixels()? > 360000
        || owner.len() != n
        || core.len() != n
        || pixels.len() != original.len()
        || decoded.len() != original.len()
    {
        return None;
    }
    if b.w.min(b.h) < 46 {
        return Some(0);
    }
    let x = b.x.saturating_sub(TILE);
    let y = b.y.saturating_sub(TILE);
    let frame = Rect {
        x,
        y,
        w: (b.x + b.w + TILE).min(width) - x,
        h: (b.y + b.h + TILE).min(h) - y,
    };
    let panel = Panel {
        width,
        word: b,
        frame,
        src: src.pixels,
        image: decoded.as_chunks::<4>().0,
        owner,
    };
    let dst = pixels.as_chunks_mut::<4>().0;
    let Some(banks) = panel.banks(dst) else {
        return Some(0);
    };
    if let Some(a) = panel.aligned(&banks).or_else(|| panel.screen(&banks)) {
        for i in panel.indices(b) {
            if owner[i] != 0 {
                dst[i][..3].fill(lift(panel.image[i][1], a));
            }
        }
        return Some(1);
    }
    if spec[4] == 1
        && banks.black * 40 >= banks.selected
        && banks.selected >= 2800
        && panel.restore_wash(core, dst)
    {
        return Some(2);
    }
    Some(0)
}
