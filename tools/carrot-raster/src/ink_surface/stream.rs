//! Read PNG predictors and horizontal taps in source order. Retain only
//! rows still reachable by a vertical filter, even when enlarging a
//! small reference into a much larger model guide.
use super::horizontal::Horizontal;
use crate::{
    Rect,
    ink_shape::bitmap,
    model_resize::{filter::Axis, lanes},
    rgba::{Channels, Image, Pixel, transparent},
    scanlines,
};

fn paper(canvas: Image<'_>, frame: Rect) -> Pixel {
    let mut colors = Channels::default();
    canvas.for_border_in(frame, |p| colors.add(p));
    let [r, g, b] = colors.median();
    [r, g, b, 255]
}

fn pad(dst: &mut [u8], pitch: usize, frame: Rect, fill: Pixel) {
    let (top, body) = dst.as_chunks_mut::<4>().0.split_at_mut(frame.y * pitch);
    let (body, bottom) = body.split_at_mut(frame.h * pitch);
    top.fill(fill);
    bottom.fill(fill);
    for row in body.chunks_exact_mut(pitch) {
        row[..frame.x].fill(fill);
        row[frame.x + frame.w..].fill(fill);
    }
}

#[target_feature(enable = "avx2")]
pub(super) fn fit(
    width: usize,
    rows: &[u8],
    layout: &[u32],
    margin: &mut [u8],
    dst: &mut [u8],
) -> Option<usize> {
    let &[_, _, _, _, pitch, shared @ (0 | 1)] = layout else {
        return None;
    };
    let pitch = pitch as usize;
    let frame = Rect::read(layout)?;
    let pixel: &mut Pixel = margin.try_into().ok()?;
    let canvas = Image::new(pitch, dst)?;
    if !(4..=8192).contains(&width)
        || frame.w < 4
        || !frame.inside(pitch, canvas.height)
        || (shared == 1 && pixel[3] != 255)
    {
        return None;
    }
    let stride = width * 3 + 1;
    let height = rows.len() / stride;
    if !rows.len().is_multiple_of(stride)
        || height > 8192
        || width * height > 16 << 20
        || rows.chunks_exact(stride).any(|r| r[0] > 4)
    {
        return None;
    }
    let x = Axis::new(width, frame.w)?;
    let y = Axis::new(height, frame.h)?;
    let mut input = Source::new(rows, width, false);
    draw(&mut input, &x, &y, frame, pitch, dst)?;
    if shared == 0 {
        *pixel = paper(Image::new(pitch, dst)?, frame);
    }
    pad(dst, pitch, frame, *pixel);
    Some(1)
}

#[target_feature(enable = "avx2")]
pub(super) fn layer(width: usize, bytes: &[u8], shape: &[u32], dst: &mut [u8]) -> Option<usize> {
    let &[pitch] = shape else { return None };
    let pitch = pitch as usize;
    let image = Image::new(width, bytes)?;
    let frame = Image::new(pitch, dst)?.full();
    if pitch < 4 {
        return None;
    }
    let x = Axis::for_layer(width, pitch)?;
    let y = Axis::for_layer(image.height, frame.h)?;
    let mut input = Source::new(bytes, width, true);
    draw(&mut input, &x, &y, frame, pitch, dst)?;
    Some(1)
}

struct Source<'a> {
    width: usize,
    layer: bool,
    rows: std::slice::ChunksExact<'a, u8>,
    before: Vec<u8>,
    line: Vec<u8>,
}
impl<'a> Source<'a> {
    fn new(data: &'a [u8], width: usize, layer: bool) -> Self {
        let stride = if layer { width * 4 } else { width * 3 + 1 };
        Self {
            width,
            layer,
            rows: data.chunks_exact(stride),
            before: if layer {
                Vec::new()
            } else {
                vec![0; 4 * width]
            },
            line: vec![0; 4 * width],
        }
    }
    // An empty slice is a fully transparent row. Hidden straight RGB
    // contributes nothing after premultiplication.
    fn next(&mut self, index: usize) -> Option<&[u8]> {
        let row = self.rows.next()?;
        if self.layer {
            if transparent(row.as_chunks::<4>().0) {
                return Some(&[]);
            }
            bitmap::premultiply(self.width, row, &mut self.line)?;
            Some(&self.line)
        } else {
            let prev = if index == 0 {
                &[][..]
            } else {
                &self.before[..]
            };
            scanlines::restore::<3, 4>(row[0], &row[1..], prev, &mut self.line);
            std::mem::swap(&mut self.line, &mut self.before);
            Some(&self.before)
        }
    }
}

// Trimming zero taps can move the start of a filter backwards just
// after an exact pixel centre. Retain the whole reachable interval.
fn retained_rows(y: &Axis) -> usize {
    let mut end = 0;
    let mut n = 0;
    for k in &y.entries {
        end = end.max(k.start + k.n);
        n = n.max(end - k.start);
    }
    n
}

#[target_feature(enable = "avx2")]
fn draw(
    input: &mut Source<'_>,
    x: &Axis,
    y: &Axis,
    frame: Rect,
    pitch: usize,
    dst: &mut [u8],
) -> Option<()> {
    let plan = Horizontal::new(x, input.width)?;
    let span = 4 * frame.w;
    let retained = retained_rows(y);
    let mut scratch = vec![0; retained * span];
    let mut next = 0;
    let rows = dst.chunks_exact_mut(pitch * 4).skip(frame.y);
    for (k, out) in y.entries.iter().zip(rows) {
        while next < k.start + k.n {
            let row = input.next(next)?;
            let offset = (next % retained) * span;
            let buf = &mut scratch[offset..offset + span];
            if row.is_empty() {
                buf.fill(0)
            } else {
                plan.apply(row, buf)
            }
            next += 1;
        }
        let line = &mut out[4 * frame.x..4 * frame.x + span];
        lanes::down::<false>(y.taps(k), &scratch, k.start % retained, line);
        if input.layer {
            // Lanczos has negative lobes. The host clamps alpha to the largest
            // premultiplied colour only after the second pass.
            for [b, g, r, a] in line.as_chunks_mut::<4>().0 {
                *a = (*a).max(*r).max(*g).max(*b);
            }
        }
    }
    Some(())
}
