//! Dominant 3-bit pigment and the widths of reversed counters. The first
//! occurrence of a tied pigment determines the caption colour.
use super::{BLANK, Pair, delta, light, pigment};

fn opening(pair: &Pair, i: usize, step: usize, radius: usize) -> u8 {
    let edge = |j: usize| light(&pair.art.pixels[j]) < 204 * 4 && delta(pair, j) >= 36;
    let Some(a) = (1..=radius).find(|&j| edge(i - j * step)) else {
        return 0;
    };
    let Some(b) = (1..=radius).find(|&j| edge(i + j * step)) else {
        return 0;
    };
    1 + u8::from((a + b) as f64 >= radius as f64 * 0.9)
}
fn counter(pair: &Pair, x: usize, y: usize, radius: usize) -> u8 {
    let image = pair.art;
    if x < radius || y < radius || x + radius >= image.width || y + radius >= image.height {
        return 0;
    }
    let i = y * image.width + x;
    let a = opening(pair, i, 1, radius);
    if a == 1 {
        return 1;
    }
    let b = opening(pair, i, image.width, radius);
    if b == 1 { 1 } else { a.max(b) }
}

#[derive(Default, Clone, Copy)]
struct Tone {
    count: u32,
    first: usize,
    channels: [u32; 3],
}

fn measure(pair: &Pair, y0: usize, h: usize, [from, to]: [f64; 2]) -> Option<[f64; 6]> {
    let w = pair.art.width;
    if !(from >= 0. && from < to && to <= w as f64) {
        return None;
    }
    let radius = 3usize.max(((h as f64).min(to - from) * 0.17).round() as usize);
    let mut bins = [Tone::default(); 512];
    let (mut accent, mut open, mut wide) = (0u32, 0u32, 0u32);
    for y in y0..y0 + h {
        for x in from as usize..to.ceil() as usize {
            let i = y * w + x;
            let p = &pair.art.pixels[i];
            let v = light(p);
            if v > 223 * 4 {
                let size = counter(pair, x, y, radius);
                open += u32::from(size > 0);
                wide += u32::from(size == 2);
            }
            if v > 203 * 4 || delta(pair, i) < 36 || pigment(p) == BLANK {
                continue;
            }
            let key =
                usize::from(p[0] >> 5) * 64 + usize::from(p[1] >> 5) * 8 + usize::from(p[2] >> 5);
            let bin = &mut bins[key];
            if bin.count == 0 {
                bin.first = i;
            }
            bin.count += 1;
            for (sum, &c) in bin.channels.iter_mut().zip(p) {
                *sum += u32::from(c);
            }
            accent += 1;
        }
    }
    if accent == 0 {
        return Some([0.; 6]);
    }
    let bin = bins
        .iter()
        .max_by_key(|bin| (bin.count, std::cmp::Reverse(bin.first)))?;
    let [r, g, b] = bin
        .channels
        .map(|n| (f64::from(n) / f64::from(bin.count)).round());
    let area = (to - from) * h as f64;
    Some([
        r,
        g,
        b,
        f64::from(accent) / area,
        f64::from(open) / area,
        f64::from(wide) / area,
    ])
}

pub fn inks(
    w: usize,
    src: &[u8],
    clean: &[u8],
    line: &[u32],
    windows: &[f64],
    out: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let &[y, h] = line else {
        return None;
    };
    let (y, h) = (y as usize, h as usize);
    let (areas, tail) = windows.as_chunks::<2>();
    let (tones, rest) = out.as_chunks_mut::<6>();
    if h == 0
        || h > pair.art.height
        || y > pair.art.height - h
        || !tail.is_empty()
        || !rest.is_empty()
        || areas.len() != tones.len()
        || !(1..=161).contains(&areas.len())
    {
        return None;
    }
    for (&area, dst) in areas.iter().zip(tones) {
        *dst = measure(&pair, y, h, area)?;
    }
    Some(areas.len())
}
