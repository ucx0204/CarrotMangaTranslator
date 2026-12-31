//! Byte-preserving crops and binary window combinations in page coordinates.
use crate::{
    Rect,
    components::MAX_PIXELS,
    windows::{mask_bounds, project_mask},
};

pub fn crop(stride: usize, src: &[u8], options: &[u32], dst: &mut [u8]) -> Option<usize> {
    let rect = Rect::read(options)?;
    let &[_, _, _, _, mode] = options else {
        return None;
    };
    let channels = match mode {
        0 | 1 => 1,
        4 => 4,
        _ => return None,
    };
    let pitch = stride.checked_mul(channels)?;
    if pitch == 0 || !src.len().is_multiple_of(pitch) || !rect.inside(stride, src.len() / pitch) {
        return None;
    }
    let bytes = rect.w * channels;
    let size = if mode == 0 {
        src.len()
    } else {
        rect.pixels()?.checked_mul(channels)?
    };
    if dst.len() != size {
        return None;
    }
    // Isolated masks are allocated zeroed on the host. The rest of a full
    // page need not be committed again just to copy a small local crop.
    for (i, y) in rect.rows().enumerate() {
        let start = y * pitch + rect.x * channels;
        let offset = if mode == 0 { start } else { i * bytes };
        dst[offset..offset + bytes].copy_from_slice(&src[start..start + bytes]);
    }
    Some(1)
}

pub fn intersect(
    w: usize,
    mask: &[u8],
    constraint: &[u8],
    options: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let a = Rect::read(options)?;
    let b = Rect::read(options.get(4..)?)?;
    if options.len() != 8
        || a.w != w
        || a.pixels()? != mask.len()
        || b.pixels()? != constraint.len()
        || out.len() != mask.len()
    {
        return None;
    }
    let Some(span) = a.intersection(b) else {
        return Some(0);
    };
    for y in span.rows() {
        let r = a.row(y, span);
        for ((&left, &right), v) in mask[r.clone()]
            .iter()
            .zip(&constraint[b.row(y, span)])
            .zip(&mut out[r])
        {
            *v = u8::from(left != 0 && right != 0);
        }
    }
    Some(1)
}

fn active(mask: &[u8], frame: Rect) -> Option<Option<Rect>> {
    if mask.len() != frame.pixels()? {
        return None;
    }
    let local = Rect {
        x: 0,
        y: 0,
        ..frame
    };
    Some(mask_bounds(mask, frame.w, local)?.map(|r| Rect {
        x: r.x + frame.x,
        y: r.y + frame.y,
        ..r
    }))
}
impl Rect {
    pub(crate) fn union(self, other: Rect) -> Self {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        let right = (self.x + self.w).max(other.x + other.w);
        let bottom = (self.y + self.h).max(other.y + other.h);
        Self {
            x,
            y,
            w: right - x,
            h: bottom - y,
        }
    }
}

pub fn union(
    w: usize,
    left: &[u8],
    right: &[u8],
    options: &[u32],
    out: &mut [u8],
    rect: &mut [u32],
) -> Option<usize> {
    let a = Rect::read(options)?;
    let b = Rect::read(options.get(4..)?)?;
    let frame = a.union(b);
    if options.len() != 8
        || rect.len() != 4
        || w != frame.w
        || out.len() != frame.pixels()?
        || out.len() > MAX_PIXELS
        || frame.x + frame.w > i32::MAX as usize
        || frame.y + frame.h > i32::MAX as usize
    {
        return None;
    }
    let bounds = match (active(left, a)?, active(right, b)?) {
        (Some(one), Some(two)) => one.union(two),
        (Some(r), None) | (None, Some(r)) => r,
        (None, None) => return Some(0),
    };
    let dst = out.get_mut(..bounds.pixels()?)?;
    dst.fill(0);
    if !project_mask(left, a, bounds, dst) || !project_mask(right, b, bounds, dst) {
        return None;
    }
    rect.copy_from_slice(&[
        bounds.x as u32,
        bounds.y as u32,
        bounds.w as u32,
        bounds.h as u32,
    ]);
    Some(1)
}

/// First pixel whose center is at or after the real-valued edge.
fn edge(v: f64, base: usize, len: usize) -> usize {
    ((v - 0.5).ceil() as usize).saturating_sub(base).min(len)
}

pub fn spans(
    w: usize,
    options: &[u32],
    render: &[f64],
    spans: &[f64],
    mask: &mut [u8],
) -> Option<usize> {
    let bounds = Rect::read(options)?;
    let &[_, _, _, _, direction] = options else {
        return None;
    };
    let &[x, y, width, height] = render else {
        return None;
    };
    let (strips, tail) = spans.as_chunks::<4>();
    if w != bounds.w
        || mask.len() != bounds.pixels()?
        || direction > 1
        || strips.is_empty()
        || !tail.is_empty()
        || render.iter().chain(spans).any(|v| !v.is_finite())
    {
        return None;
    }
    let mut any = false;
    for &[start, end, from, to] in strips {
        let (a, b, c, d) = if direction == 1 {
            (from, to, start, end)
        } else {
            (start, end, from, to)
        };
        let left = edge(x + a * width, bounds.x, w);
        let right = edge(x + b * width, bounds.x, w);
        let top = edge(y + c * height, bounds.y, bounds.h);
        let bottom = edge(y + d * height, bounds.y, bounds.h);
        if left >= right || top >= bottom {
            continue;
        }
        any = true;
        for row in top..bottom {
            mask[row * w + left..row * w + right].fill(1);
        }
    }
    Some(usize::from(any))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_crops_keep_fractional_alpha_and_reject_short_rows() {
        let a: Vec<u8> = (0..36).collect();
        let mut result = [0; 16];
        let rect = [1, 1, 2, 2, 4];
        assert_eq!(crop(3, &a, &rect, &mut result), Some(1));
        assert_eq!(result[..8], a[16..24]);
        assert_eq!(result[8..], a[28..]);
        assert_eq!(crop(3, &a[..35], &rect, &mut result), None);
        assert_eq!(crop(4, &a, &rect, &mut result), None);
        assert_eq!(crop(0, &a, &rect, &mut result), None);
    }

    #[test]
    fn pixels_at_exact_half_coordinates_are_included_once() {
        let mut result = [0; 12];
        let args = [4, 7, 4, 3, 0];
        let bounds = [4.5, 7.5, 4., 3.];
        let span = [0., 0.5, 0., 1.];
        assert_eq!(spans(4, &args, &bounds, &span, &mut result), Some(1));
        assert_eq!(result, [1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]);
        assert_eq!(spans(4, &args, &bounds, &span[..3], &mut result), None);
        assert_eq!(spans(4, &args, &bounds, &[f64::NAN; 4], &mut result), None);
    }
}
