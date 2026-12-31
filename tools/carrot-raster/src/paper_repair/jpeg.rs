//! Detect a consistently warm or cool cast on the dark ink of white
//! paper. Reuse the signed YCbCr offsets from the JPEG probe, including
//! clipped samples. This pass does not need per-pixel luminance storage.
use crate::{Rect, pattern::Frame};

const SIDE: usize = 33;
const TABLE: usize = SIDE * SIDE;

fn decodable([b, g, r, a]: [u8; 4], offsets: &[u8]) -> bool {
    let lo = b.min(g).min(r);
    let hi = b.max(g).max(r);
    if a != 255 || hi - lo > 16 {
        return false;
    }
    // A clipped highlight uses the same table as a clipped shadow,
    // with both colour differences negated.
    let sign = if hi == 255 { -1 } else { 1 };
    let g = i16::from(g);
    let index = |c| (16 + sign * (i16::from(c) - g)) as usize;
    let base = if hi == 255 || lo == 0 { TABLE } else { 0 };
    let delta = offsets[base + SIDE * index(r) + index(b)] as i8;
    delta != -127 && g + sign * i16::from(delta) >= 0
}

pub fn cast(
    width: usize,
    bitmap: &[u8],
    ink: &[u8],
    pixels: &[u8],
    data: &[u8],
    offsets: &[u8],
    plan: &[u32],
) -> Option<usize> {
    let page = Frame::page(bitmap, width)?;
    let frame = Rect::read(plan)?;
    let word = Rect::read(plan.get(4..)?)?;
    let n = frame.pixels()?;
    if plan.len() != 8
        || offsets.len() != 2 * TABLE
        || !frame.inside(width, page.h)
        || frame.intersection(word) != Some(word)
        || ink.len() != n
        || data.len() != n
        || pixels.len() != n.checked_mul(3)?
    {
        return None;
    }
    let (mut dark, mut distinct, mut warm, mut cold, mut halo) =
        (0usize, 0usize, 0usize, 0usize, 0usize);
    for y in word.rows() {
        let start = (y - frame.y) * frame.w + word.x - frame.x;
        for (i, x) in (start..).zip(word.x..word.x + word.w) {
            let &pixel = page.pixel(x, y);
            if !decodable(pixel, offsets)
                || (data[i] != 0 && pixels[3 * i..3 * i + 3].iter().any(|&v| v < 252))
            {
                return Some(0);
            }
            let [b, g, r, _] = pixel;
            if g < 150 && ink[i] == 1 {
                dark += 1;
                distinct += usize::from(r.abs_diff(b) >= 3);
                warm += usize::from(r > b);
                cold += usize::from(b > r);
            }
            halo += usize::from(data[i] == 0 && g < 247);
        }
    }
    if dark < 100
        || halo < 30
        || (warm.max(cold) as f64) < 0.85 * dark as f64
        || (distinct as f64) < 0.75 * dark as f64
    {
        Some(0)
    } else {
        Some(if warm > cold { 1 } else { 2 })
    }
}
