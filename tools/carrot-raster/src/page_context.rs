//! Input preparation for reading a user's selection. All coordinates are
//! local to the already resized page or crop. No page ownership is kept.
use crate::{
    Rect,
    model_frame::opaque_pixels,
    rgba::{Image, Pixel},
    white_halo::range,
};
mod strokes;
pub use strokes::reading_strokes;

fn tint(overlay: u8) -> [u8; 256] {
    std::array::from_fn(|i| (i as f64 * (1. - 0.14) + f64::from(overlay) * 0.14).round() as u8)
}

/// The outline expands outwards. Intersecting that union with the page
/// leaves a single rectangular interior, even when a corner is clipped.
pub fn mark_reading(width: usize, plan: &[u32], pixels: &mut [u8]) -> Option<usize> {
    let &[_, _, _, _, thickness @ 1..=1024] = plan else {
        return None;
    };
    let r = Rect::read(plan)?;
    let height = Image::new(width, pixels)?.height;
    if !r.inside(width, height) {
        return None;
    }
    let growth = thickness as usize - 1;
    let left = r.x.saturating_sub(growth);
    let right = (r.x + r.w + growth).min(width);
    let top = r.y.saturating_sub(growth);
    let bottom = (r.y + r.h + growth).min(height);
    let edge = [143, 45, 255, 255];
    let blue = tint(255);
    let green = tint(218);
    let red = tint(0);
    for (y, line) in pixels
        .as_chunks_mut::<4>()
        .0
        .chunks_exact_mut(width)
        .enumerate()
        .take(bottom)
        .skip(top)
    {
        if y <= r.y || y + 1 >= r.y + r.h || r.w <= 2 {
            line[left..right].fill(edge);
            continue;
        }
        line[left..=r.x].fill(edge);
        line[r.x + r.w - 1..right].fill(edge);
        for p in &mut line[r.x + 1..r.x + r.w - 1] {
            *p = [
                blue[p[0] as usize],
                green[p[1] as usize],
                red[p[2] as usize],
                255,
            ];
        }
    }
    Some(1)
}

fn busy(row: &[Pixel]) -> bool {
    let mut last = 0;
    let mut changes = 0;
    for &[r, g, b, _] in row {
        let sum = u16::from(r) + u16::from(g) + u16::from(b);
        let tone = if sum < 192 {
            -1
        } else if sum > 576 {
            1
        } else {
            continue;
        };
        if last != 0 && last != tone {
            changes += 1;
            if changes == 4 {
                return true;
            }
        }
        last = tone;
    }
    false
}

fn dense(image: Image<'_>, r: Rect, at: usize, count: usize) -> bool {
    let rows = image.pixels.chunks_exact(image.width).skip(at).take(count);
    rows.filter(|row| busy(&row[r.x..r.x + r.w])).count() * 3 >= count * 2
}

fn printed_title(image: Image<'_>, r: Rect, pad: usize) -> bool {
    let inset = pad / 6;
    let mut dark = 0;
    let mut light = 0;
    let mut color = 0;
    let mut rows = 0;
    for y in r.rows() {
        let start = y * image.width + r.x;
        let mut run = 0;
        let mut strokes = 0;
        for (i, p) in image.pixels[start..start + r.w].iter().enumerate() {
            let (low, high) = range(p);
            dark += usize::from(high < 64);
            light += usize::from(low > 192);
            if high - low < 96 {
                run = 0;
                continue;
            }
            if i < inset || i + inset >= r.w {
                return false;
            }
            run += 1;
            color += 1;
            strokes += usize::from(run == inset);
        }
        rows += usize::from(strokes >= 2);
    }
    let area = r.w * r.h;
    dark * 32 >= area && light * 32 >= area && color * 8 >= area && rows * 3 >= r.h
}

/// Test the already projected box without allocating a second crop.
/// The host copies only the selected rows after a positive result.
pub fn title_reading(width: usize, src: &[u8], plan: &[u32]) -> Option<usize> {
    let image = Image::new(width, src)?;
    let r = Rect::read(plan)?;
    if plan.len() != 4 || !r.inside(width, image.height) {
        return None;
    }
    let pad =
        r.x.min(r.y)
            .min(width - r.x - r.w)
            .min(image.height - r.y - r.h);
    Some(usize::from(
        pad >= 6
            && opaque_pixels(image.pixels)
            && dense(image, r, 0, r.y)
            && dense(image, r, r.y, r.h.min(r.y.div_ceil(4)))
            && printed_title(image, r, pad),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn marking_rejects_partial_plans_before_mutating_and_clips_each_edge() {
        let mut pixels = [11; 4 * 7 * 6];
        for invalid in [
            &[0, 0, 8, 6, 4][..],
            &[0, 0, 7, 6, 0],
            &[2, 2, 2, 2],
            &[0, 0, 5, 3, 1025],
        ] {
            assert_eq!(mark_reading(7, invalid, &mut pixels), None);
            assert_eq!(pixels, [11; 4 * 7 * 6]);
        }
        assert_eq!(mark_reading(7, &[0, 2, 4, 3, 2], &mut pixels), Some(1));
        let rows = pixels.as_chunks::<4>().0;
        assert_eq!(rows[0], [11; 4]);
        assert_eq!(rows[7], [143, 45, 255, 255]);
        assert_eq!(rows[3 * 7 + 1], [45, 40, 9, 255]);
        assert_eq!(rows[5 * 7 + 4], [143, 45, 255, 255]);
        assert_eq!(rows[5 * 7 + 5], [11; 4]);
    }
    #[test]
    fn invalid_or_nonopaque_readings_decline_without_returning_stale_ink() {
        let mut data = [255; 4 * 25 * 27];
        let mut out = [31; 25 * 27];
        let plan = [6, 6, 12, 12, 8, 7, 2, 2];
        assert_eq!(title_reading(25, &data, &plan), None);
        assert_eq!(reading_strokes(25, &data, &plan[..4], &mut out), None);
        assert_eq!(reading_strokes(25, &data, &plan, &mut out[1..]), None);
        assert_eq!(out, [31; 25 * 27]);
        data[3] = 0;
        assert_eq!(reading_strokes(25, &data, &plan, &mut out), Some(0));
        assert_eq!(title_reading(25, &data, &plan[..4]), Some(0));
        assert_eq!(out, [31; 25 * 27]);
    }
}
