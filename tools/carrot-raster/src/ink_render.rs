//! Transfer the checked syllables on the proof sheet to their page poses.
//! Sample straight RGBA alpha directly to avoid another whole-sheet plane.
pub mod paint;
use crate::{
    flow::Size,
    rgba::{Image, Pixel, transparent},
};

type Impression = [f64; 10];

fn bounds(centre: f64, radius: f64, size: usize) -> std::ops::Range<usize> {
    ((centre - radius) as usize).min(size)..((centre + radius).ceil() as usize).min(size)
}

// An affine map reaches its extrema at the corners. Check the complete
// bilinear footprint of each destination tile before evaluating its taps.
fn blank(sheet: Image<'_>, pose: Impression, x0: usize, x1: usize, y0: usize, y1: usize) -> bool {
    let [cx, cy, w, h, dx, dy, left, top, sw, sh] = pose;
    let det = 1. - dx * dy;
    let x = (x0 as f64 + 0.25 - cx, x1 as f64 - 0.25 - cx);
    let y = (y0 as f64 + 0.25 - cy, y1 as f64 - 0.25 - cy);
    let footprint = |a: (f64, f64),
                     b: (f64, f64),
                     skew: f64,
                     size: f64,
                     origin: f64,
                     scale: f64,
                     limit: usize| {
        let (p, q) = (skew * b.0, skew * b.1);
        let map = |v: f64| origin + (v / det / size + 0.5) * scale - 0.5;
        let s = map(a.0 - p.max(q));
        let t = map(a.1 - p.min(q));
        (s.min(t) as usize).min(limit)..(t.max(s).floor() + 2.).min(limit as f64) as usize
    };
    let cols = footprint(x, y, dy, w, left, sw, sheet.width);
    let mut rows = footprint(y, x, dx, h, top, sh, sheet.height);
    // A very small or strongly sheared pose can span most of the
    // source. Direct taps have a bounded cost there.
    cols.len() * rows.len() <= 512
        && rows.all(|y| {
            transparent(&sheet.pixels[y * sheet.width + cols.start..y * sheet.width + cols.end])
        })
}

fn print(
    sheet: Image<'_>,
    target: Size,
    pose: Impression,
    visible: Option<&[u8]>,
    pixels: &mut [Pixel],
) {
    let [cx, cy, w, h, dx, dy, left, top, sw, sh] = pose;
    let det = 1. - dx * dy;
    let cols = bounds(cx, (w + h * dy.abs()) * 0.56, target.w);
    let rows = bounds(cy, (h + w * dx.abs()) * 0.56, target.h);
    let grid = Size {
        w: sheet.width,
        h: sheet.height,
    };
    const TILE: usize = 6;
    for y0 in rows.clone().step_by(TILE) {
        let y1 = (y0 + TILE).min(rows.end);
        for x0 in cols.clone().step_by(TILE) {
            let x1 = (x0 + TILE).min(cols.end);
            if blank(sheet, pose, x0, x1, y0, y1) {
                continue;
            }
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = y * target.w + x;
                    if visible.is_some_and(|v| v[i] == 0) {
                        continue;
                    }
                    let mut mass = 0.;
                    // Retain the four subpixel taps and their accumulation order.
                    for j in [0.25, 0.75] {
                        let a = x as f64 + j - cx;
                        for k in [0.25, 0.75] {
                            let b = y as f64 + k - cy;
                            let u = (a - dy * b) / det / w + 0.5;
                            let v = (b - dx * a) / det / h + 0.5;
                            if u.min(v) < -0.063 || u.max(v) > 1.063 {
                                continue;
                            }
                            mass +=
                                grid.sample_with(left + u * sw - 0.5, top + v * sh - 0.5, |i| {
                                    f64::from(sheet.pixels[i][3])
                                });
                        }
                    }
                    pixels[i][3] = pixels[i][3].max((mass * 0.25).round() as u8);
                }
            }
        }
    }
}

pub fn impressions(
    width: usize,
    src: &[u8],
    visible: &[u8],
    spec: &[u32],
    geometry: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let &[w, h, clipped] = spec else { return None };
    let sheet = Image::new(w as usize, src)?;
    let target = Size {
        w: width,
        h: Image::new(width, out)?.height,
    };
    let visible = match clipped {
        0 if visible.len() == 1 => None,
        1 if visible.len() == target.len() => Some(visible),
        _ => return None,
    };
    let (poses, tail) = geometry.as_chunks::<10>();
    if sheet.height != h as usize
        || !tail.is_empty()
        || poses.is_empty()
        || poses.len() > 256
        || poses.iter().any(|p| {
            p.iter().any(|v| !v.is_finite() || v.abs() > 1_000_000.)
                || p[2] < 0.001
                || p[3] < 0.001
                || p[8] <= 0.
                || p[9] <= 0.
                || (1. - p[4] * p[5]).abs() < 1e-9
        })
    {
        return None;
    }
    let (pixels, _) = out.as_chunks_mut::<4>();
    for &pose in poses {
        print(sheet, target, pose, visible, pixels);
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_incomplete_and_singular_poses_before_painting() {
        let spec = [9, 9, 0];
        let sheet = [255; 9 * 9 * 4];
        let mut out = [18; 9 * 9 * 4];
        let pose = [4., 4., 7., 7., 0., 0., 1., 1., 7., 7.];
        let mut batch = pose.repeat(2);
        batch[14] = 1.;
        batch[15] = 1.;
        assert_eq!(impressions(9, &sheet, &[0], &spec, &batch, &mut out), None);
        assert_eq!(
            impressions(9, &sheet, &[0], &spec, &batch[..19], &mut out),
            None
        );
        assert_eq!(
            impressions(9, &sheet, &[0], &[9, 9, 1], &pose, &mut out),
            None
        );
        assert_eq!(out, [18; 9 * 9 * 4]);
    }
}
