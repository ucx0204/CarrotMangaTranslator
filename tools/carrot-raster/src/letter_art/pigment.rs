//! Pigment in reversed captions. Sort only far enough to identify the
//! brightest cores, retaining column order when brightness ties.
use super::Cell;
use crate::{
    rgba::{Channels, Pair, Pixel, spread},
    white_halo::range,
};

pub(crate) fn light(p: &Pixel) -> f64 {
    0.3 * f64::from(p[0]) + 0.5 * f64::from(p[1]) + 0.2 * f64::from(p[2])
}

fn lifted(p: &Pixel, paper: &Pixel) -> bool {
    if p[3] < 240 || paper[3] < 240 {
        return false;
    }
    let (lo, hi) = range(paper);
    hi - lo >= 65 && light(p) >= 198. && light(p) - light(paper) >= 51.
}

pub fn pale_pigment(
    w: usize,
    src: &[u8],
    clean: &[u8],
    spec: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let Cell { x, y, w: width, h } = Cell::read(spec)?;
    let &[_, _, _, _, slope] = spec else {
        return None;
    };
    if out.len() != 3 || !(-0.32..=0.32).contains(&slope) {
        return None;
    }
    let pair = Pair::read(w, src, clean)?;
    let pixels = pair.art.pixels;
    let mut samples = Vec::new();
    for u in x.round() as usize..w.min((x + width).ceil() as usize) {
        let top = y + (u as f64 - x - width / 2.) * slope;
        let bottom = pair.art.height.min((top + h).ceil() as usize);
        for v in top.round() as usize..bottom {
            let i = v * w + u;
            if lifted(&pixels[i], &pair.paper[i]) {
                samples.push(i as u32);
            }
        }
    }
    if (samples.len() as f64) < (width * h * 0.04).max(9.) {
        return Some(0);
    }
    let n = ((samples.len() as f64 * 0.26).ceil() as usize).max(5);
    samples.select_nth_unstable_by(n, |&a, &b| {
        let (a, b) = (a as usize, b as usize);
        light(&pixels[b])
            .total_cmp(&light(&pixels[a]))
            .then_with(|| (a % w).cmp(&(b % w)))
            .then(a.cmp(&b))
    });
    let mut colors = Channels::default();
    for &i in &samples[..n] {
        colors.add(&pixels[i as usize]);
    }
    let ink = colors.order(n / 2);
    let near = samples[..n]
        .iter()
        .filter(|&&i| spread(&pixels[i as usize], ink) < 24)
        .count();
    if (near as f64) < n as f64 * 0.68 {
        return Some(0);
    }
    out.copy_from_slice(&ink);
    Some(1)
}
