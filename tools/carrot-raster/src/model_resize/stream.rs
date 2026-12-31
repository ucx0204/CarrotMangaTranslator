use super::{
    color::Color,
    filter::{Axis, MAX_TAPS},
    gray::Gray,
    lanes,
};
use crate::{Rect, page_codec};

const MAX_SIDE: usize = 8192;
const MAX_PIXELS: usize = 16 * 1024 * 1024;

fn full(width: usize, bytes: usize, channels: usize) -> Option<Rect> {
    if !(1..=MAX_SIDE).contains(&width) || !bytes.is_multiple_of(width * channels) {
        return None;
    }
    let h = bytes / (width * channels);
    (h > 0 && h <= MAX_SIDE && width * h <= MAX_PIXELS).then_some(Rect {
        x: 0,
        y: 0,
        w: width,
        h,
    })
}

struct Layout {
    read: Rect,
    write: Rect,
    stride: usize,
    pitch: usize,
}

impl Layout {
    fn new(width: usize, bytes: usize, plan: &[u32], len: usize) -> Option<Self> {
        let &[_, _, _, _, pitch, mode @ (1 | 3 | 4)] = plan else {
            return None;
        };
        let pitch = pitch as usize;
        let src = full(width, bytes, if mode == 4 { 3 } else { 4 })?;
        let dst = full(pitch, len, mode as usize)?;
        let crop = Rect::read(plan)?;
        let (read, write) = if mode == 4 {
            if !crop.inside(src.w, src.h) {
                return None;
            }
            (crop, dst)
        } else {
            if !crop.inside(dst.w, dst.h) {
                return None;
            }
            (src, crop)
        };
        if read.w < 8 || write.w < 4 || read.w * 3 > write.w * 4 || read.h > 6 * write.h {
            return None;
        }
        Some(Self {
            read,
            write,
            stride: width,
            pitch,
        })
    }
}

pub(super) fn resize(width: usize, src: &[u8], plan: &[u32], dst: &mut [u8]) -> Option<usize> {
    let layout = Layout::new(width, src.len(), plan, dst.len())?;
    let mode = plan[5];
    let mut mono = false;
    if mode != 4 {
        let channels = page_codec::channels(width, src)?;
        mono = channels == 1 && width >= 16 && layout.write.w >= 16;
        if channels == 0 || (mode == 1 && channels != 1) {
            return Some(0);
        }
    }
    // SAFETY: the sole caller checked AVX2 at run time. Layout verifies
    // strides, whole frames, the requested crop and the four-pixel minimum.
    unsafe {
        match mode {
            4 => render::<3, 4, false>(layout, src, dst),
            3 if mono => render::<4, 3, true>(layout, src, dst),
            3 => render::<4, 3, false>(layout, src, dst),
            _ if mono => render::<4, 1, true>(layout, src, dst),
            _ => render::<4, 1, false>(layout, src, dst),
        }
    }
}

// Always fill the padding from the resized result. Extending the source
// instead would change the filter weights at the boundary.
fn pack<const N: usize>(line: &[u8], dst: &mut [u8], crop: Rect) {
    let (before, rest) = dst.split_at_mut(crop.x * N);
    let (middle, after) = rest.split_at_mut(crop.w * N);
    if N == 3 {
        crate::packed_rgb::pack::<false>(line.as_chunks::<4>().0, middle.as_chunks_mut::<3>().0);
    } else {
        for (px, out) in line.as_chunks::<4>().0.iter().zip(middle.iter_mut()) {
            *out = px[0];
        }
    }
    for out in before.as_chunks_mut::<N>().0 {
        out.copy_from_slice(&middle[..N]);
    }
    for out in after.as_chunks_mut::<N>().0 {
        out.copy_from_slice(&middle[middle.len() - N..]);
    }
}

fn pack_gray<const N: usize>(line: &[u8], row: &mut [u8], crop: Rect) {
    let (left, rest) = row.split_at_mut(crop.x * N);
    let (body, right) = rest.split_at_mut(crop.w * N);
    left.fill(line[0]);
    right.fill(line[crop.w - 1]);
    if N == 1 {
        body.copy_from_slice(line);
    } else {
        for (v, px) in line.iter().zip(body.as_chunks_mut::<N>().0) {
            *px = [*v; N];
        }
    }
}

#[target_feature(enable = "avx2")]
unsafe fn render<const INPUT: usize, const OUTPUT: usize, const MONO: bool>(
    layout: Layout,
    src: &[u8],
    dst: &mut [u8],
) -> Option<usize> {
    let Layout {
        read,
        write,
        stride,
        pitch,
    } = layout;
    let x = Axis::new(read.w, write.w)?;
    let y = Axis::new(read.h, write.h)?;
    let mut gray = if MONO {
        Some(Gray::new(&x, read.w)?)
    } else {
        None
    };
    let color = if MONO {
        None
    } else {
        Color::<INPUT>::new(&x, read.w)
    };
    let coeff = if MONO || color.is_some() {
        Vec::new()
    } else {
        lanes::coefficients(&x, read.w, INPUT)?
    };
    let pitch = pitch * OUTPUT;
    let span = if MONO { write.w } else { write.w * 4 };
    let direct = OUTPUT == 4 || (MONO && OUTPUT == 1 && write.w == pitch);
    // For overlapping filters, keep each horizontal result only until
    // the last row using it. Sparse unit kernels may skip rows entirely.
    let mut scratch = vec![0u8; y.longest * span];
    let mut tags = [usize::MAX; MAX_TAPS];
    let mut line = if direct { Vec::new() } else { vec![0u8; span] };
    for (k, row) in y
        .entries
        .iter()
        .zip(dst.chunks_exact_mut(pitch).skip(write.y))
    {
        for j in k.start..k.start + k.n {
            let slot = j % y.longest;
            if tags[slot] == j {
                continue;
            }
            let offset = slot * span;
            let begin = ((j + read.y) * stride + read.x) * INPUT;
            let source = &src[begin..begin + read.w * INPUT];
            let dest = &mut scratch[offset..offset + span];
            if let Some(gray) = &mut gray {
                gray.across(source, dest)
            } else if let Some(color) = &color {
                // SAFETY: Color::new requires AVX-512F, BW and VBMI.
                unsafe { color.across(source, dest) }
            } else {
                lanes::across::<INPUT>(source, &coeff, dest)
            }
            tags[slot] = j;
        }
        let first = k.start % y.longest;
        if OUTPUT == 4 {
            lanes::down::<true>(y.taps(k), &scratch, first, row);
        } else if direct {
            lanes::down::<false>(y.taps(k), &scratch, first, row);
        } else {
            lanes::down::<false>(y.taps(k), &scratch, first, &mut line);
            if MONO {
                pack_gray::<OUTPUT>(&line, row, write);
            } else {
                pack::<OUTPUT>(&line, row, write);
            }
        }
    }
    if OUTPUT != 4 {
        let (top, rest) = dst.split_at_mut(write.y * pitch);
        let (body, bottom) = rest.split_at_mut(write.h * pitch);
        for row in top.chunks_exact_mut(pitch) {
            row.copy_from_slice(&body[..pitch]);
        }
        for row in bottom.chunks_exact_mut(pitch) {
            row.copy_from_slice(&body[body.len() - pitch..]);
        }
    }
    Some(1)
}
