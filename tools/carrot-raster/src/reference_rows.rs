//! Fused edge replication, BGRA-to-RGB and reversible PNG filtering for
//! untagged opaque model frames. Resize and colour management stay upstream.
use crate::{Rect, rgba::Pixel};

type Rgb = [u8; 3];

#[inline]
fn rgb([b, g, r, _]: Pixel) -> Rgb {
    [r, g, b]
}

#[inline]
fn diff([b, g, r, _]: Pixel, [l, m, n, _]: Pixel) -> Rgb {
    [r.wrapping_sub(n), g.wrapping_sub(m), b.wrapping_sub(l)]
}

// For horizontal prediction the first column is literal. Replicating either
// edge contributes zero residuals. No full-width scratch bitmap is needed.
fn sub(row: &[Pixel], skip: usize, dst: &mut [Rgb]) {
    dst[0] = rgb(row[0]);
    dst[1..=skip].fill([0; 3]);
    let (body, right) = dst[skip + 1..].split_at_mut(row.len() - 1);
    for ((output, &value), &left) in body.iter_mut().zip(&row[1..]).zip(row) {
        *output = diff(value, left);
    }
    right.fill([0; 3]);
}

fn up(row: &[Pixel], prev: &[Pixel], skip: usize, dst: &mut [Rgb]) {
    let (left, tail) = dst.split_at_mut(skip);
    let (body, right) = tail.split_at_mut(row.len());
    for ((output, &value), &above) in body.iter_mut().zip(row).zip(prev) {
        *output = diff(value, above);
    }
    left.fill(body[0]);
    right.fill(body[body.len() - 1]);
}

// Choose only the predictor, never a quantized colour. A bounded probe is
// enough for neighbouring halftone and line-art rows. Horizontal prediction
// is preferable for the long repeated margins of narrow dialogue crops.
fn vertical(y: usize, src: &[Pixel], prev: &[Pixel], padding: usize) -> bool {
    let mut horizontal = 0;
    let mut vertical = if src[0] == prev[0] && src[src.len() - 1] == prev[src.len() - 1] {
        0
    } else {
        padding.min(12)
    };
    let step = 1 + src.len() / 64;
    for x in (1 + y % step..src.len()).step_by(step) {
        horizontal += usize::from(src[x] != src[x - 1]);
        vertical += usize::from(src[x] != prev[x]);
    }
    vertical < horizontal
}

pub fn reference_rows(width: usize, src: &[u8], layout: &[u32], rows: &mut [u8]) -> Option<usize> {
    let crop = Rect::read(layout)?;
    let stride = width.checked_mul(3)?.checked_add(1)?;
    let height = rows.len() / stride;
    if layout.len() != 4
        || !rows.len().is_multiple_of(stride)
        || !crop.inside(width, height)
        || width.checked_mul(height)? > 1024 * 1024
        || src.len() != crop.pixels()?.checked_mul(4)?
    {
        return None;
    }
    let input = src.as_chunks::<4>().0;
    if input.iter().any(|p| p[3] != 255) {
        return None;
    }
    let mut last = None;
    for (y, encoded) in rows.chunks_exact_mut(stride).enumerate() {
        let index = y.saturating_sub(crop.y).min(crop.h - 1) * crop.w;
        let (kind, body) = encoded.split_first_mut()?;
        if last == Some(index) {
            *kind = 2;
            body.fill(0);
            continue;
        }
        let dst = body.as_chunks_mut::<3>().0;
        let row = &input[index..index + crop.w];
        if let Some(previous) = last {
            let prev = &input[previous..previous + crop.w];
            if vertical(y, row, prev, width - crop.w) {
                *kind = 2;
                up(row, prev, crop.x, dst);
                last = Some(index);
                continue;
            }
        }
        *kind = 1;
        sub(row, crop.x, dst);
        last = Some(index);
    }
    Some(1)
}
