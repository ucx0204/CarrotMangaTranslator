//! Keep a measured colour cast for lightly tinted stock. Only pixels that
//! changed during repair and left the measured colour envelope are adjusted.
use crate::{
    pattern::rounded_luma,
    rgba::{Pixel, gray_block},
    white_halo::range,
};
const BANDS: usize = 16;
const WORDS: usize = 10;

struct Band {
    count: u32,
    blue: i64,
    red: i64,
    squares: u64,
    low: [i32; 3],
    high: [i32; 3],
}
fn offsets(&[b, g, r, _]: &Pixel) -> [i32; 3] {
    let [b, g, r] = [b, g, r].map(i32::from);
    [b - g, r - g, r - b]
}
impl Band {
    fn empty() -> Self {
        Self {
            count: 0,
            blue: 0,
            red: 0,
            squares: 0,
            low: [255; 3],
            high: [-255; 3],
        }
    }
    fn add(&mut self, p: &Pixel) {
        let delta = offsets(p);
        self.count += 1;
        self.blue += i64::from(delta[0]);
        self.red += i64::from(delta[1]);
        self.squares += (delta[0] * delta[0] + delta[1] * delta[1]) as u64;
        for (i, v) in delta.into_iter().enumerate() {
            self.low[i] = self.low[i].min(v);
            self.high[i] = self.high[i].max(v);
        }
    }
    fn write(&self, words: &mut [f64]) {
        words[0] = f64::from(self.count);
        words[1] = self.blue as f64;
        words[2] = self.red as f64;
        words[3] = self.squares as f64;
        words[4..7].copy_from_slice(&self.low.map(f64::from));
        words[7..10].copy_from_slice(&self.high.map(f64::from));
    }
}

pub fn measure(count: usize, source: &[u8], out: &mut [f64]) -> Option<usize> {
    let (pixels, tail) = source.as_chunks::<4>();
    if !tail.is_empty()
        || count != pixels.len()
        || count > u32::MAX as usize
        || out.len() != WORDS * BANDS
    {
        return None;
    }
    // Alpha is only a veto for a colour scan. Compare channel pairs
    // in blocks on monochrome pages, including transparent pixels.
    if pixels.chunks(256).all(gray_block) {
        return Some(1);
    }
    let mut bands: [Band; BANDS] = std::array::from_fn(|_| Band::empty());
    for p in pixels {
        let (lo, hi) = range(p);
        if p[3] != 255 || hi - lo > 24 {
            return Some(0);
        }
        bands[usize::from(rounded_luma(p) >> 4)].add(p);
    }
    for (b, words) in bands.iter().zip(out.as_chunks_mut::<WORDS>().0) {
        b.write(words)
    }
    Some(2)
}

#[derive(Clone, Copy, Default)]
struct Cast {
    low: [f64; 3],
    high: [f64; 3],
    offset: [f64; 3],
    up: f64,
    down: f64,
}
impl Cast {
    fn read(words: &[f64]) -> Option<Self> {
        let &[n, b, r, _, a0, a1, a2, z0, z1, z2] = words else {
            return None;
        };
        if n < 1.
            || words.iter().any(|v| !v.is_finite())
            || b.abs() > n * 255.
            || r.abs() > n * 255.
        {
            return None;
        }
        let (blue, red) = (b / n, r / n);
        let g = -(29. * blue + 77. * red) / 256.;
        let offset = [g + blue, g, g + red];
        let up = offset.into_iter().fold(0., f64::max);
        let down = -offset.into_iter().fold(0., f64::min);
        Some(Self {
            low: [a0, a1, a2],
            high: [z0, z1, z2],
            offset,
            up,
            down,
        })
    }
    fn allows(self, p: &Pixel) -> bool {
        offsets(p)
            .into_iter()
            .enumerate()
            .all(|(c, d)| f64::from(d) >= self.low[c] - 1. && f64::from(d) <= self.high[c] + 1.)
    }
    fn correct(self, p: &mut Pixel, level: u8) {
        let y = f64::from(level);
        let mut scale = 1f64;
        if self.up > 0. {
            scale = scale.min((255. - y) / self.up)
        }
        if self.down > 0. {
            scale = scale.min(y / self.down)
        }
        for (c, d) in self.offset.into_iter().enumerate() {
            p[c] = (y + scale * d).round() as u8;
        }
    }
}

pub fn constrain(count: usize, src: &[u8], palette: &[f64], out: &mut [u8]) -> Option<usize> {
    if count.checked_mul(4)? != src.len() || out.len() != src.len() {
        return None;
    }
    let gray = palette == [0.];
    let mut casts = [Cast::default(); BANDS];
    if !gray {
        if palette.len() != BANDS * WORDS {
            return None;
        }
        for (c, words) in casts.iter_mut().zip(palette.as_chunks::<WORDS>().0) {
            *c = Cast::read(words)?;
        }
    }
    // A neutral destination or an untouched block needs no colour correction.
    let mut changed = false;
    let source = src.as_chunks::<4>().0;
    let target = out.as_chunks_mut::<4>().0;
    for (before, after) in source.chunks(256).zip(target.chunks_mut(256)) {
        if (gray && gray_block(after)) || before == after {
            continue;
        }
        for (a, b) in before.iter().zip(after) {
            if a[..3] == b[..3] {
                continue;
            }
            let level = rounded_luma(b);
            if gray {
                if b[0] == b[1] && b[1] == b[2] {
                    continue;
                }
                b[..3].fill(level);
            } else {
                let cast = casts[usize::from(level >> 4)];
                if cast.allows(b) {
                    continue;
                }
                cast.correct(b, level);
            }
            changed = true;
        }
    }
    Some(usize::from(changed))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_recolour_changed_samples_in_a_partial_block() {
        let before = vec![[96, 45, 72, 245]; 513];
        let mut after = before.clone();
        after[512] = [60, 67, 71, 113];
        let shade = rounded_luma(&after[512]);
        assert_eq!(
            constrain(
                before.len(),
                before.as_flattened(),
                &[0.],
                after.as_flattened_mut()
            ),
            Some(1)
        );
        assert_eq!(after[..512], before[..512]);
        assert_eq!(after[512], [shade, shade, shade, 113]);
        assert_eq!(
            constrain(
                before.len(),
                before.as_flattened(),
                &[0.],
                after.as_flattened_mut()
            ),
            Some(0)
        );
    }
    #[test]
    fn alpha_veto_depends_on_colour_even_across_partial_blocks() {
        let mut src = vec![[128u8, 128, 128, 255]; 513];
        let mut bands = [0.; WORDS * BANDS];
        src[0][3] = 0;
        assert_eq!(measure(src.len(), src.as_flattened(), &mut bands), Some(1));
        src[512][0] += 1;
        assert_eq!(measure(src.len(), src.as_flattened(), &mut bands), Some(0));
        src[0][3] = 255;
        assert_eq!(measure(src.len(), src.as_flattened(), &mut bands), Some(2));
        assert_eq!(bands[8 * WORDS], 513.);
        assert_eq!(bands[8 * WORDS + 1], 1.);
    }
    #[test]
    fn invalid_band_must_not_leave_a_partial_colour_change() {
        let mut words = [1.; WORDS * BANDS];
        words[(BANDS - 1) * WORDS] = 0.;
        let mut dest = [96, 32, 15, 127];
        assert_eq!(constrain(1, &[0; 4], &words, &mut dest), None);
        assert_eq!(dest, [96, 32, 15, 127]);
    }
}
