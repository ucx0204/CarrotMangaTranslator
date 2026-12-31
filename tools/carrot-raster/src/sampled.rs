//! Sparse, straight-alpha clone/heal operations. Coverage tiles arrive
//! in stroke order. The worker owns cancellation and the Poisson solver,
//! so this layer only borrows page buffers for bounded synchronous calls.
use crate::components::MAX_PIXELS;
const TILE: usize = 256;

struct Sample {
    x: usize,
    y: usize,
    dx: isize,
    dy: isize,
    opacity: f64,
    border: usize,
}
impl Sample {
    fn from(params: &[f64], width: usize, height: usize) -> Option<Self> {
        let &[x, y, dx, dy, opacity, heal] = params else {
            return None;
        };
        if ![x, y, dx, dy].iter().all(|v| v.fract() == 0.)
            || x < 0.
            || y < 0.
            || x >= width as f64
            || y >= height as f64
            || dx.abs() > width as f64
            || dy.abs() > height as f64
            || !(0.0..=1.).contains(&opacity)
            || (heal != 0. && heal != 1.)
        {
            return None;
        }
        Some(Self {
            x: x as usize,
            y: y as usize,
            dx: dx as isize,
            dy: dy as isize,
            opacity,
            border: heal as usize,
        })
    }

    fn index(&self, x: usize, y: usize, width: usize, height: usize) -> Option<usize> {
        if x < self.border
            || y < self.border
            || x >= width - self.border
            || y >= height - self.border
        {
            return None;
        }
        Some(y * width + x)
    }
}

fn pixels(width: usize, rgba: &[u8]) -> Option<usize> {
    let (data, padding) = rgba.as_chunks::<4>();
    if width == 0
        || !padding.is_empty()
        || data.is_empty()
        || data.len() > MAX_PIXELS
        || !data.len().is_multiple_of(width)
    {
        return None;
    }
    Some(data.len())
}

pub fn select(
    width: usize,
    destination: &[u8],
    source: &[u8],
    coverage: &[f32],
    params: &[f64],
    positions: &mut [i32],
    amounts: &mut [f32],
) -> Option<usize> {
    let n = pixels(width, destination)?;
    let height = n / width;
    let s = Sample::from(params, width, height)?;
    if source.len() != destination.len()
        || coverage.len() != TILE * TILE
        || positions.len() != amounts.len()
    {
        return None;
    }
    let mut count = 0;
    for (i, &amount) in coverage.iter().enumerate() {
        if amount <= 0. {
            continue;
        }
        if !amount.is_finite() {
            return None;
        }
        let x = s.x + i % TILE;
        let y = s.y + i / TILE;
        let Some(p) = s.index(x, y, width, height) else {
            continue;
        };
        let Some(q) = s.index(
            x.wrapping_add_signed(s.dx),
            y.wrapping_add_signed(s.dy),
            width,
            height,
        ) else {
            continue;
        };
        if source[4 * q + 3] == 0 || (s.border != 0 && destination[4 * p + 3] == 0) {
            continue;
        }
        *positions.get_mut(count)? = p as i32;
        amounts[count] = (f64::from(amount) * s.opacity) as f32;
        count += 1;
    }
    Some(count)
}

#[inline]
fn mix(current: u8, sampled: u8, correction: f64, alpha: f64, base: f64, combined: f64) -> u8 {
    if combined == 0. {
        return 0;
    }
    let c = (f64::from(sampled) + correction * 255.).clamp(0., 255.);
    ((c * alpha + f64::from(current) * base * (1. - alpha)) / combined).round() as u8
}

fn valid(positions: &[i32], n: usize) -> bool {
    positions.iter().all(|&p| (p as usize) < n)
}

pub fn blend(
    width: usize,
    (destination, source): (&[u8], &[u8]),
    positions: &[i32],
    amounts: &[f32],
    correction: &[f32],
    config: &[i32],
    out: &mut [u8],
) -> Option<usize> {
    let n = pixels(width, destination)?;
    let &[shift, channel] = config else {
        return None;
    };
    let count = positions.len();
    if source.len() != destination.len()
        || count != amounts.len()
        || count.checked_mul(4)? != out.len()
        || !(-1..=2).contains(&channel)
        || (channel >= 0 && count != correction.len())
        || !valid(positions, n)
        || positions
            .iter()
            .any(|&i| (i as usize).wrapping_add_signed(shift as isize) >= n)
    {
        return None;
    }
    let dest = destination.as_chunks::<4>().0;
    let from = source.as_chunks::<4>().0;
    for (i, pixel) in out.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let p = positions[i] as usize;
        let to = dest[p];
        let src = from[p.wrapping_add_signed(shift as isize)];
        let a = f64::from(src[3]) / 255. * f64::from(amounts[i]);
        let da = f64::from(to[3]) / 255.;
        let combined = a + da * (1. - a);
        if channel < 0 {
            for k in 0..3 {
                pixel[k] = mix(to[k], src[k], 0., a, da, combined);
            }
        } else {
            let k = channel as usize;
            pixel[k] = mix(to[k], src[k], f64::from(correction[i]), a, da, combined);
        }
        if channel <= 0 {
            pixel[3] = (combined * 255.).round() as u8;
        }
    }
    Some(1)
}

pub fn apply(count: usize, positions: &[i32], patch: &[u8], page: &mut [u8]) -> Option<usize> {
    let (src, remainder) = patch.as_chunks::<4>();
    let (dst, padding) = page.as_chunks_mut::<4>();
    if !remainder.is_empty()
        || !padding.is_empty()
        || count != positions.len()
        || src.len() != count
        || !valid(positions, dst.len())
    {
        return None;
    }
    for (&p, pixel) in positions.iter().zip(src) {
        dst[p as usize] = *pixel;
    }
    Some(1)
}

pub fn changed(
    count: usize,
    positions: &[i32],
    patch: &[u8],
    page: &[u8],
    flag: &mut [u8],
) -> Option<usize> {
    let (src, remainder) = patch.as_chunks::<4>();
    let (dst, padding) = page.as_chunks::<4>();
    if !remainder.is_empty()
        || !padding.is_empty()
        || count != positions.len()
        || src.len() != count
        || flag.len() != 1
        || !valid(positions, dst.len())
    {
        return None;
    }
    flag[0] = u8::from(
        positions
            .iter()
            .zip(src)
            .any(|(&i, rgba)| dst[i as usize] != *rgba),
    );
    Some(1)
}

#[inline]
fn different(a: [u8; 4], b: [u8; 4]) -> bool {
    let premult = |v: u8, alpha: u8| (u16::from(v) * u16::from(alpha) + 127) / 255;
    a[3].abs_diff(b[3]) > 2 || (0..3).any(|k| premult(a[k], a[3]).abs_diff(premult(b[k], b[3])) > 2)
}

pub fn difference(
    level: usize,
    original: &[u8],
    page: &[u8],
    positions: &[i32],
    mask: &mut [u8],
) -> Option<usize> {
    let n = pixels(1, page)?;
    if n != mask.len() || page.len() != original.len() || !matches!(level, 1 | 255) {
        return None;
    }
    let src = original.as_chunks::<4>().0;
    let dst = page.as_chunks::<4>().0;
    let difference = |i| {
        if different(src[i], dst[i]) {
            level as u8
        } else {
            0
        }
    };
    if positions == [-1] {
        for (i, bit) in mask.iter_mut().enumerate() {
            *bit = difference(i);
        }
    } else {
        if !valid(positions, n) {
            return None;
        }
        for &p in positions {
            mask[p as usize] = difference(p as usize);
        }
    }
    Some(1)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bad_final_index_rejects_the_entire_write() {
        let mut page = [123; 8];
        assert_eq!(apply(2, &[0, 2], &[7; 8], &mut page), None);
        assert_eq!(page, [123; 8]);
        assert_eq!(
            blend(
                2,
                (&page, &page),
                &[0, 1],
                &[1., 1.],
                &[0.],
                &[1, -1],
                &mut [0; 8]
            ),
            None
        );
    }
    #[test]
    fn premultiplied_difference_ignores_invisible_color_but_tracks_alpha() {
        assert!(!different([0; 4], [255, 251, 248, 0]));
        assert!(!different([0; 4], [255, 255, 255, 2]));
        assert!(different([0; 4], [0, 0, 0, 3]));
        assert!(different([9, 22, 33, 127], [15, 22, 33, 127]));
    }
}
