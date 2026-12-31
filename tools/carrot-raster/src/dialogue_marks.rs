//! Evidence left by dialog print after the normal model pass. The
//! segmentation policy remains in the caller. Read surviving ink on
//! the unmodified page so cuts through panel lines cannot create glyphs.
use crate::{
    Rect,
    rgba::{Image, Pixel},
    white_paper::Region,
};

struct Photo<'a> {
    before: Image<'a>,
    after: &'a [Pixel],
}

impl<'a> Photo<'a> {
    fn new(width: usize, src: &'a [u8], dst: &'a [u8]) -> Option<Self> {
        let before = Image::new(width, src)?;
        (src.len() == dst.len()).then_some(Self {
            before,
            after: dst.as_chunks::<4>().0,
        })
    }
    fn frame(&self, words: &[u32]) -> Option<Rect> {
        let area = Rect::read(words)?;
        area.inside(self.before.width, self.before.height)
            .then_some(area)
    }
    fn present(&self, area: Rect) -> bool {
        let mut count = 0;
        for y in area.rows() {
            let start = y * self.before.width + area.x;
            let range = start..start + area.w;
            let remaining = &self.after[range.clone()];
            for (a, b) in self.before.pixels[range].iter().zip(remaining) {
                if b[1] < 175 && a[1] < 202 {
                    count += 1;
                    if count >= 3 {
                        return true;
                    }
                }
            }
        }
        false
    }
}

pub fn retained_marks(width: usize, source: &[u8], output: &[u8], words: &[u32]) -> Option<usize> {
    let page = Photo::new(width, source, output)?;
    let frame = page.frame(words)?;
    (words.len() == 4).then(|| usize::from(page.present(frame)))
}

#[derive(Default)]
struct Chroma {
    bins: [usize; 14],
    cleared: usize,
    retained: usize,
}

impl Chroma {
    fn mark(&mut self, p: [u8; 4]) {
        let spread = p[0].max(p[1]).max(p[2]) - p[0].min(p[1]).min(p[2]);
        self.bins[13.min(spread as usize)] += 1;
        self.cleared += 1;
    }

    fn limit(&self) -> usize {
        let mut tail = self.bins[13];
        if tail as f64 > self.cleared as f64 * 0.03 {
            return 4;
        }
        let minimum = (self.cleared as f64 * 0.04).max(6.);
        for i in (5..=12).rev() {
            tail += self.bins[i];
            if tail as f64 >= minimum {
                return i;
            }
        }
        4
    }
}

pub fn measured_marks(
    width: usize,
    (source, output): (&[u8], &[u8]),
    (changed, protected): (&[u8], &[u8]),
    owned: &[u8],
    words: &[u32],
    layers: &mut [u8],
    stats: &mut [u32],
) -> Option<usize> {
    let page = Photo::new(width, source, output)?;
    let frame = page.frame(words)?;
    let n = frame.pixels()?;
    if words.len() != 5
        || words[4] > 1
        || changed.len() != page.after.len()
        || protected.len() != changed.len()
        || owned.len() != n
        || layers.len() != n * 2
        || stats.len() != 2
    {
        return None;
    }
    let blocked = words[4] != 0;
    let (ink, erased) = layers.split_at_mut(n);
    erased.fill(0);
    let mut chroma = Chroma::default();
    for (row, y) in frame.rows().enumerate() {
        let origin = y * width + frame.x;
        let local = row * frame.w;
        for x in 0..frame.w {
            let i = origin + x;
            let j = local + x;
            let original = page.before.pixels[i];
            ink[j] = u8::from(original[1] < 202);
            if ink[j] == 0 || owned[j] == 0 || (blocked && protected[i] != 0) {
                continue;
            }
            let after = page.after[i][1];
            chroma.retained += usize::from(after < 175);
            if original[1] < 155 && after > 225 && changed[i] != 0 {
                erased[j] = 1;
                chroma.mark(original);
            }
        }
    }
    if chroma.cleared < 32 || chroma.retained < 3 {
        return Some(0);
    }
    stats[0] = chroma.cleared as u32;
    stats[1] = chroma.limit() as u32;
    Some(1)
}

struct Join<'a> {
    a: Region<'a>,
    b: Region<'a>,
}

impl<'a> Join<'a> {
    fn read(page: &Photo, words: &[u32], owner: &'a [u8], peer: &'a [u8]) -> Option<Self> {
        if words.len() != 12 {
            return None;
        }
        let (w, h) = (page.before.width, page.before.height);
        Some(Self {
            a: Region::read(w, h, owner, &words[4..8])?,
            b: Region::read(w, h, peer, &words[8..])?,
        })
    }

    // Any dark portion of a shared mark may be attributed to just one
    // reading. Require surviving print on both sides of that partition.
    fn split(&self, page: &Photo, part: Rect, data: &[u8], stats: &mut [u32]) {
        let mut retained = 0;
        let mut own = 0;
        let mut other = 0;
        for (i, &active) in data.iter().enumerate() {
            if active == 0 {
                continue;
            }
            let x = part.x + i % part.w;
            let y = part.y + i / part.w;
            retained += u32::from(page.after[y * page.before.width + x][1] < 175);
            if self.a.contains(x, y) {
                own += 1;
            } else if self.b.contains(x, y) {
                other += 1;
            }
        }
        stats.copy_from_slice(&[retained, own, other]);
    }

    fn neighbours(&self, page: &Photo, box_: Rect, changed: &[u8]) -> usize {
        let mut hits = [0usize; 2];
        for y in box_.rows() {
            let start = y * page.before.width;
            for x in box_.x..box_.x + box_.w {
                let i = start + x;
                if changed[i] == 0 || page.before.pixels[i][1] >= 144 || page.after[i][1] <= 225 {
                    continue;
                }
                let a = self.a.contains(x, y);
                let b = self.b.contains(x, y);
                if a != b {
                    hits[usize::from(b)] += 1;
                }
            }
        }
        hits[0].min(hits[1])
    }
}

// The overlap test sees the actual retouch partitions, not a union of
// their bounding boxes. The host thresholds depend on the font estimate.
pub fn mark_partition(
    width: usize,
    (source, output): (&[u8], &[u8]),
    changed: &[u8],
    (owner, peer): (&[u8], &[u8]),
    part: &[u8],
    words: &[u32],
    stats: &mut [u32],
) -> Option<usize> {
    let page = Photo::new(width, source, output)?;
    if words.len() != 16 || stats.len() != 3 || changed.len() != page.after.len() {
        return None;
    }
    let patch = page.frame(words)?;
    if patch.pixels()? != part.len() {
        return None;
    }
    let around = page.frame(&words[12..])?;
    let join = Join::read(&page, &words[..12], owner, peer)?;
    join.split(&page, patch, part, stats);
    if stats[1] < 3 || stats[2] < 3 {
        return Some(0);
    }
    Some(join.neighbours(&page, around, changed))
}
