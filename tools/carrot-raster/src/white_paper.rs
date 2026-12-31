//! Assess the whole changed reading before allowing a white correction.
//! Old callers receive page indices. The fused stage can collect the same
//! candidates in a packed mask while it checks paper colour and neighbours.
use crate::{
    Rect,
    rgba::{Image, Pixel},
};

#[derive(Clone, Copy)]
pub(crate) struct Region<'a> {
    pub bounds: Rect,
    pub data: &'a [u8],
}
impl<'a> Region<'a> {
    pub fn read(width: usize, height: usize, data: &'a [u8], words: &[u32]) -> Option<Self> {
        let bounds = Rect::read(words)?;
        (bounds.inside(width, height) && bounds.pixels()? == data.len())
            .then_some(Self { bounds, data })
    }
    #[inline]
    pub fn contains(self, x: usize, y: usize) -> bool {
        let col = x.wrapping_sub(self.bounds.x);
        let row = y.wrapping_sub(self.bounds.y);
        col < self.bounds.w && row < self.bounds.h && self.data[row * self.bounds.w + col] != 0
    }
}

struct Reading<'a> {
    original: Image<'a>,
    result: &'a [Pixel],
    changed: &'a [u8],
    protected: Option<&'a [u8]>,
    owner: Region<'a>,
    measured: Option<Region<'a>>,
}

fn grey([b, g, r, a]: Pixel, low: u8) -> bool {
    a == 255 && b >= low && b == g && b == r
}

impl Reading<'_> {
    #[inline]
    fn active(&self, i: usize) -> bool {
        self.changed[i] != 0 && self.protected.is_none_or(|m| m[i] == 0)
    }
    fn muted(&self, i: usize, x: usize, y: usize) -> bool {
        self.measured.is_some_and(|m| m.contains(x, y))
            && grey(self.original.pixels[i], 250)
            && grey(self.result[i], 240)
    }
    fn surrounds(&self, x: usize, y: usize, target: u8) -> bool {
        let agrees = |u: usize, v: usize| {
            if !self.owner.contains(u, v) {
                return false;
            }
            let i = v * self.original.width + u;
            self.active(i) && self.result[i][0] == target && self.muted(i, u, v)
        };
        (y > 0 && agrees(x, y - 1) && agrees(x, y + 1))
            || (x > 0 && agrees(x - 1, y) && agrees(x + 1, y))
    }
    fn level(&self, i: usize, x: usize, y: usize) -> Option<usize> {
        let pixel @ [b, g, r, a] = self.result[i];
        let low = b.min(g).min(r);
        if a == 255 && low >= 245 && b.max(g).max(r) - low <= 2 {
            return Some(0);
        }
        let proof = self.measured?;
        if proof.contains(x, y)
            && grey(pixel, 240)
            && grey(self.original.pixels[i], 245)
            && (self.original.pixels[i][0] >= 250 || self.surrounds(x, y, b))
        {
            return Some(1);
        }
        None
    }
    // Every target is changed and non-white. Most readings have none.
    // This upper bound skips owner, protection and colour work on those
    // readings without weakening any of the evidence checks below.
    fn possible(&self, area: Rect, minimum: u32) -> bool {
        let mut active = 0u32;
        for y in area.rows() {
            let first = y * self.original.width + area.x;
            let span = first..first + area.w;
            let result = &self.result[span.clone()];
            for (&flag, &pixel) in self.changed[span].iter().zip(result) {
                active += u32::from((flag != 0) & (pixel != [255; 4]));
            }
            if active >= minimum {
                return true;
            }
        }
        false
    }
    fn candidates<const MIN: u32>(
        &self,
        word: Rect,
        mut record: impl FnMut(usize, usize, usize),
    ) -> usize {
        let Some(area) = word.intersection(self.owner.bounds) else {
            return 0;
        };
        if MIN != 0 && !self.possible(area, MIN) {
            return 0;
        }
        let mut stats = Evidence::default();
        let mut count = 0;
        for y in area.rows() {
            let start = y * self.original.width + area.x;
            let row = self.owner.bounds.row(y, area);
            for (dx, &bit) in self.owner.data[row].iter().enumerate() {
                if bit == 0 {
                    continue;
                }
                let i = start + dx;
                let before = self.original.pixels[i];
                stats.area += 1;
                stats.plain += usize::from(before == [255; 4]);
                stats.light += usize::from(before[1] >= 225);
                if !self.active(i) {
                    continue;
                }
                let Some(level) = self.level(i, area.x + dx, y) else {
                    return 0;
                };
                stats.dim += level;
                stats.ink += usize::from(before[1] < 140);
                if self.result[i] == [255; 4] {
                    continue;
                }
                stats.ghost += usize::from(before[1] < 140);
                record(count, area.x + dx, y);
                count += 1;
            }
        }
        if stats.accepted() { count } else { 0 }
    }
}

#[derive(Default)]
struct Evidence {
    area: usize,
    plain: usize,
    light: usize,
    dim: usize,
    ink: usize,
    ghost: usize,
}
impl Evidence {
    fn accepted(&self) -> bool {
        self.plain as f64 >= (0.4 * self.area as f64).max(0.54 * self.light as f64)
            && self.ink >= 72.max(20 * self.dim)
            && self.ghost as f64 >= 10f64.max(0.02 * self.ink as f64)
    }
}

pub fn paper_fringe(
    width: usize,
    (original, result): (&[u8], &[u8]),
    (changed, protected): (&[u8], &[u8]),
    (owner, measured): (&[u8], &[u8]),
    params: &[u32],
    targets: &mut [u32],
) -> Option<usize> {
    if targets.len() < Rect::read(params)?.pixels()? {
        return None;
    }
    visit_fringe::<0>(
        width,
        (original, result),
        (changed, protected),
        (owner, measured),
        params,
        |k, x, y| targets[k] = (y * width + x) as u32,
    )
}

pub(crate) fn visit_fringe<const MIN: u32>(
    width: usize,
    (original, result): (&[u8], &[u8]),
    (changed, protected): (&[u8], &[u8]),
    (owner, measured): (&[u8], &[u8]),
    params: &[u32],
    record: impl FnMut(usize, usize, usize),
) -> Option<usize> {
    let original = Image::new(width, original)?;
    let result = Image::new(width, result)?;
    let height = original.height;
    let word = Rect::read(params)?;
    if result.height != height
        || changed.len() != original.pixels.len()
        || !word.inside(width, height)
        || word.pixels()? > 180000
        || params.len() != 14
    {
        return None;
    }
    let owner = Region::read(width, height, owner, &params[4..8])?;
    let measured = match params[12] {
        0 => None,
        1 => Some(Region::read(width, height, measured, &params[8..12])?),
        _ => return None,
    };
    let protected = match params[13] {
        0 => None,
        1 if protected.len() == changed.len() => Some(protected),
        _ => return None,
    };
    Some(
        Reading {
            original,
            result: result.pixels,
            changed,
            protected,
            owner,
            measured,
        }
        .candidates::<MIN>(word, record),
    )
}
