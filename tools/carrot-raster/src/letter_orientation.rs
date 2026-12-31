//! Compare pooled ink and choose the original orientation before a
//! model result reaches the compositing step.
use crate::rgba::{Image, Pixel};

struct Contrast {
    cols: usize,
    values: Vec<f64>,
    energy: f64,
}
impl Contrast {
    fn pool(src: Image, block: usize) -> Self {
        let (w, h) = (src.width, src.height);
        let cols = w.div_ceil(block);
        let rows = h.div_ceil(block);
        let mut values = vec![0.; cols * rows];
        let mut sum = 0.;
        let columns = (0..w)
            .map(|x| ((x as f64 + 0.5) * cols as f64 / w as f64) as usize)
            .collect::<Vec<_>>();
        for (y, line) in src.pixels.chunks_exact(w).enumerate() {
            let offset = ((y as f64 + 0.5) * rows as f64 / h as f64) as usize * cols;
            for (p, &x) in line.iter().zip(&columns) {
                let v = f64::from(255 - p[1]);
                values[offset + x] += v;
                sum += v;
            }
        }
        let mean = sum / values.len() as f64;
        let mut energy = 0.;
        for v in &mut values {
            *v -= mean;
            energy += (*v) * (*v);
        }
        Self {
            cols,
            values,
            energy,
        }
    }
    fn related(&self, model: &Self) -> bool {
        let norm = (self.energy * model.energy).sqrt();
        if norm == 0. || model.energy < self.energy * 0.14 || model.energy > self.energy * 5. {
            return false;
        }
        let dot = self
            .values
            .iter()
            .zip(&model.values)
            .fold(0., |sum, (&x, &y)| sum + x * y);
        dot > norm * 0.68
    }
    fn orientation(&self, model: &Self) -> usize {
        let norm = (self.energy * model.energy).sqrt();
        if norm == 0. {
            return 0;
        }
        let mut votes = [0.; 4];
        let cols = self.cols;
        let last = self.values.len() - 1;
        for (i, &value) in self.values.iter().enumerate() {
            let j = i / cols * cols + (cols - 1 - i % cols);
            for (v, k) in votes.iter_mut().zip([i, j, last - j, last - i]) {
                *v += value * model.values[k];
            }
        }
        let mut mode = 0;
        for i in 1..4 {
            if votes[i] > votes[mode] {
                mode = i;
            }
        }
        let peak = votes[mode];
        if mode == 0 || peak < norm * 0.515 {
            return 0;
        }
        votes[mode] = 0.;
        let next = votes.into_iter().fold(0., f64::max);
        if peak - next > norm * 0.19 { mode } else { 0 }
    }
}

fn variation(src: &[Pixel], i: usize, width: usize) -> u16 {
    let v = src[i][1];
    u16::from(v.abs_diff(src[i + 1][1])) + u16::from(v.abs_diff(src[i + width][1]))
}

pub fn detail(width: usize, guide: &[u8], model: &[u8]) -> Option<usize> {
    if guide.len() != model.len() {
        return None;
    }
    let a = Image::new(width, guide)?;
    let b = Image::new(width, model)?;
    let (mut strong, mut pairs) = (0, 0);
    for i in 0..a.pixels.len().saturating_sub(width + 1) {
        if variation(a.pixels, i, width) >= 65 {
            strong += 1;
            pairs += usize::from(variation(b.pixels, i, width) > 30);
        }
    }
    if pairs as f64 > 24f64.max(strong as f64 * 0.1) {
        return Some(1);
    }
    Some(usize::from(
        strong > 72 && Contrast::pool(a, 16).related(&Contrast::pool(b, 16)),
    ))
}

pub fn orientation(width: usize, guide: &[u8], model: &[u8]) -> Option<usize> {
    if guide.len() != model.len() {
        return None;
    }
    let a = Contrast::pool(Image::new(width, guide)?, 8);
    let b = Contrast::pool(Image::new(width, model)?, 8);
    Some(a.orientation(&b))
}

pub fn reflect(width: usize, source: &[u8], config: &[u8], out: &mut [u8]) -> Option<usize> {
    let &[mode] = config else {
        return None;
    };
    if !(1..=3).contains(&mode) || source.len() != out.len() {
        return None;
    }
    let image = Image::new(width, source)?;
    let dest = out.as_chunks_mut::<4>().0;
    for (y, row) in dest.chunks_exact_mut(width).enumerate() {
        let index = if mode & 2 != 0 {
            image.height - 1 - y
        } else {
            y
        } * width;
        let src = &image.pixels[index..index + width];
        if mode & 1 != 0 {
            for (q, &p) in row.iter_mut().zip(src.iter().rev()) {
                *q = p;
            }
        } else {
            row.copy_from_slice(src);
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_reflections_are_involutions_with_alpha() {
        let input = (0..12 * 13 * 4).map(|v| v as u8).collect::<Vec<_>>();
        let mut temp = vec![0; input.len()];
        let mut output = temp.clone();
        for mode in 1..=3 {
            assert_eq!(reflect(12, &input, &[mode], &mut temp), Some(1));
            assert_eq!(reflect(12, &temp, &[mode], &mut output), Some(1));
            assert_eq!(input, output);
        }
    }
}
