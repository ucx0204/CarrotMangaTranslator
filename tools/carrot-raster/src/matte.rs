//! Recover straight-alpha ink from the paper or green matte. Separation
//! is delayed until the caller confirms that the input matte is usable.
use crate::rgba::{Image, Pixel, spread};

pub fn measure(width: usize, src: &[u8], delta: &mut [u8], levels: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, src)?;
    if levels.len() != 5 || delta.len() != image.pixels.len() {
        return None;
    }
    let (paper, noise) = image.background();
    let mut counts = [0usize; 256];
    for (v, p) in delta.iter_mut().zip(image.pixels) {
        *v = spread(p, paper);
        counts[*v as usize] += 1;
    }
    let mut threshold = 255;
    let mut count = 0;
    while threshold > 0 {
        count += counts[threshold];
        if count as f64 > delta.len() as f64 * 0.005 {
            break;
        }
        threshold -= 1;
    }
    levels[..3].copy_from_slice(&paper);
    levels[3] = noise;
    levels[4] = threshold as u8;
    Some(1)
}

struct Matte<'a> {
    image: Image<'a>,
    delta: &'a [u8],
    paper: [u8; 3],
    green: f64,
    floor: u8,
    threshold: f64,
    invert: bool,
}

impl Matte<'_> {
    fn opacity(&self, i: usize) -> f64 {
        let d = self.delta[i];
        if d <= self.floor {
            return 0.;
        }
        if self.green > 96. {
            let [r, g, b, _] = self.image.pixels[i];
            let a = 1. - f64::from(g.saturating_sub(r.max(b))) / self.green;
            return if a < 0.12 { 0. } else { a };
        }
        let w = self.image.width;
        let x = i % w;
        if x > 0 && x + 1 < w && i >= w && i + w < self.delta.len() {
            let min = self.delta[i - w]
                .min(self.delta[i + w])
                .min(self.delta[i - 1])
                .min(self.delta[i + 1]);
            if f64::from(min) > self.threshold * 0.35 {
                return 1.;
            }
        }
        (f64::from(d) / self.threshold.max(16.)).min(1.)
    }
    fn extract(&self, out: &mut [Pixel]) {
        for (i, p) in out.iter_mut().enumerate() {
            let a = self.opacity(i);
            if a == 0. {
                *p = [0; 4];
                continue;
            }
            for (channel, value) in p[..3].iter_mut().enumerate() {
                let source = f64::from(self.image.pixels[i][channel]);
                let back = f64::from(self.paper[channel]);
                let v = ((source - back * (1. - a)) / a).round().clamp(0., 255.) as u8;
                *value = if self.invert { 255 - v } else { v };
            }
            p[3] = (255. * a).round() as u8;
        }
    }
    fn near(&self, layer: &[Pixel], x: usize, y: usize) -> bool {
        let w = self.image.width;
        let left = x.saturating_sub(3);
        let end = (x + 4).min(w);
        for row in y.saturating_sub(3)..(y + 4).min(self.image.height) {
            if layer[row * w + left..row * w + end]
                .iter()
                .any(|p| p[3] >= 128)
            {
                return true;
            }
        }
        false
    }
    fn validate(&self, layer: &mut [Pixel]) -> usize {
        let (w, h) = (self.image.width, self.image.height);
        let (mut visible, mut opaque) = (0, 0);
        for i in 0..layer.len() {
            let a = layer[i][3];
            if a == 0 {
                continue;
            }
            let (x, y) = (i % w, i / w);
            if self.green > 96. && a < 128 && !self.near(layer, x, y) {
                layer[i] = [0; 4];
                continue;
            }
            if x < 2 || y < 2 || x + 2 >= w || y + 2 >= h {
                return 2;
            }
            visible += 1;
            opaque += usize::from(a >= 128);
        }
        let n = layer.len() as f64;
        if (opaque as f64) < 12f64.max(n * 0.002) || visible as f64 > n * 0.7 {
            return 3;
        }
        1
    }
}

pub fn separate(
    width: usize,
    src: &[u8],
    delta: &[u8],
    design: &[u8],
    output: &mut [u8],
) -> Option<usize> {
    let image = Image::new(width, src)?;
    let &[r, g, b, noise, threshold, polarity] = design else {
        return None;
    };
    if delta.len() != image.pixels.len() || output.len() != src.len() {
        return None;
    }
    let matte = Matte {
        image,
        delta,
        paper: [r, g, b],
        green: f64::from(g) - f64::from(r.max(b)),
        floor: noise.saturating_add(3).clamp(7, 28),
        threshold: f64::from(threshold),
        invert: polarity != 0,
    };
    let dst = output.as_chunks_mut::<4>().0;
    matte.extract(dst);
    Some(matte.validate(dst))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transparent_paper_and_broken_row() {
        let paper = [255; 4 * 8 * 8];
        let mut delta = [11; 64];
        let mut levels = [0; 6];
        assert_eq!(measure(8, &paper, &mut delta, &mut levels[..5]), Some(1));
        assert_eq!(levels, [255, 255, 255, 0, 0, 0]);
        let mut dst = [31; 256];
        assert_eq!(separate(8, &paper, &delta[..63], &levels, &mut dst), None);
        assert_eq!(dst, [31; 256]);
        assert_eq!(separate(8, &paper, &delta, &levels, &mut dst), Some(3));
        assert_eq!(dst, [0; 256]);
    }
}
