//! Read-only checks for balloon retries. Compare projected patches with
//! the original pixel grid so a smaller crop cannot lose selected ink.
use crate::{Rect, pattern::Frame, stroke::frames};

pub fn neutral(width: usize, page: &[u8], config: &[u32], gray: &mut [u8]) -> Option<usize> {
    let (stride, spread) = match *config {
        [stride] => (stride, 0),
        [stride, spread] => (stride, u8::try_from(spread).ok()?),
        _ => return None,
    };
    let frame = Frame::view(page, stride as usize, width, gray.len())?;
    for (out, row) in gray.chunks_exact_mut(width).zip(frame.lines()) {
        if crate::dialogue::opaque_gray(row) {
            for (value, p) in out.iter_mut().zip(row) {
                *value = p[1];
            }
            continue;
        }
        // Preserve both the permitted colour spread and the exact written
        // prefix if a row ends in an invalid or transparent pixel.
        for (value, &[b, g, r, a]) in out.iter_mut().zip(row) {
            let low = b.min(g).min(r);
            if a != 255 || b.max(g).max(r) - low > spread {
                return Some(0);
            }
            *value = low;
        }
    }
    Some(1)
}

fn local(outer: Rect, inner: Rect) -> Option<Rect> {
    let word = Rect {
        x: inner.x.checked_sub(outer.x)?,
        y: inner.y.checked_sub(outer.y)?,
        ..inner
    };
    word.inside(outer.w, outer.h).then_some(word)
}

/// Zero means the original does not have enough white paper. Otherwise
/// return one plus the count so a clean patch can be distinguished.
pub fn shadow(stride: usize, page: &[u8], colors: &[u8], words: &[u32]) -> Option<usize> {
    let region = Rect::read(words)?;
    let selected = local(region, Rect::read(words.get(4..)?)?)?;
    let n = region.pixels()?;
    if n > 16 << 20 || colors.len() != 3 * n {
        return None;
    }
    let frame = Frame::view(page, stride, region.w, n)?;
    let channels = colors.as_chunks::<3>().0;
    let (mut white, mut darkened) = (0u32, 0u32);
    for (y, line) in selected.rows().zip(frame.lines().skip(selected.y)) {
        let begin = y * frame.w + selected.x;
        let colors = &channels[begin..begin + selected.w];
        // A single translucent sample vetoes the whole estimate. Reduce
        // alpha along the row so both counts can use a contiguous pass.
        let mut opacity = 255;
        for (&[blue, green, red, alpha], &[b, g, r]) in line[selected.x..].iter().zip(colors) {
            opacity &= alpha;
            // Each channel must have its upper five bits set.
            let bright = (blue & green & red) >= 248;
            white += u32::from(bright);
            darkened += u32::from(bright & (b.max(g).max(r) < 236));
        }
        if opacity != 255 {
            return Some(0);
        }
    }
    Some(if white as usize * 2 > selected.pixels()? {
        darkened as usize + 1
    } else {
        0
    })
}

pub fn loses_ink(
    stride: usize,
    page: &[u8],
    wide: &[u8],
    near: &[u8],
    words: &[u32],
) -> Option<usize> {
    let (bounds, r) = frames(*words.get(2)? as usize, wide.len(), words)?;
    if r.pixels()? != near.len() {
        return None;
    }
    let frame = Frame::view(page, stride, bounds.w, wide.len())?;
    for (i, &on) in wide.iter().enumerate() {
        if on == 0 {
            continue;
        }
        let x = bounds.x + i % bounds.w;
        let y = bounds.y + i / bounds.w;
        if r.contains(x, y, 0) && near[(y - r.y) * r.w + x - r.x] != 0 {
            continue;
        }
        let &[b, g, red, _] = frame.at(i);
        if b.min(g).min(red) < 245 {
            return Some(1);
        }
    }
    Some(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neutral_crop_stops_at_the_same_mixed_or_transparent_pixel() {
        let mut page = vec![255; 4 * (40 * 3 + 37)];
        let mut gray = [17; 37 * 4];
        page[4 * 37 + 3] = 0; // Stride padding is not part of the crop.
        page[4 * (40 + 18)] = 252;
        page[4 * (40 * 3 + 36) + 3] = 254;
        assert_eq!(neutral(37, &page, &[40], &mut gray), Some(0));
        assert!(gray[..55].iter().all(|&v| v == 255));
        assert!(gray[55..].iter().all(|&v| v == 17));
        assert_eq!(neutral(37, &page, &[40, 4], &mut gray), Some(0));
        assert_eq!(gray[55], 252);
        assert_eq!(gray[146..], [255, 17]);
        page[4 * (40 * 3 + 36) + 3] = 255;
        assert_eq!(neutral(37, &page, &[40, 4], &mut gray), Some(1));
        assert_eq!(gray[147], 255);
    }

    #[test]
    fn shadow_requires_a_strict_majority_and_three_dark_channels() {
        let mut page = [255; 4 * 30];
        let mut ink = [235; 3 * 30];
        let words = [7, 9, 10, 3, 8, 10, 8, 1];
        for x in 11..15 {
            page[4 * x + x % 3] = 247;
        }
        assert_eq!(shadow(10, &page, &ink, &words), Some(0));
        page[4 * 11 + 2] = 248;
        assert_eq!(shadow(10, &page, &ink, &words), Some(6));
        for c in 0..3 {
            ink[(15 + c) * 3 + c] = 236;
        }
        assert_eq!(shadow(10, &page, &ink, &words), Some(3));
        page[4 * 18 + 3] = 254;
        assert_eq!(shadow(10, &page, &ink, &words), Some(0));
    }

    #[test]
    fn shadow_counts_only_inside_the_reading() {
        let mut page = vec![255; 4 * (11 * 31 + 22)];
        let mut ink = vec![245; 3 * 22 * 12];
        let word = [8, 19, 22, 12, 10, 23, 8, 7];
        ink[0..3].fill(0);
        assert_eq!(shadow(31, &page, &ink, &word), Some(1));
        ink[(4 * 22 + 4) * 3..(4 * 22 + 5) * 3].fill(0);
        assert_eq!(shadow(31, &page, &ink, &word), Some(2));
        page[(4 * 31 + 4) * 4 + 3] = 254;
        assert_eq!(shadow(31, &page, &ink, &word), Some(0));
        assert_eq!(shadow(31, &page, &ink, &[0, 0, 22, 12, 19, 5, 6, 6]), None);
    }
}
