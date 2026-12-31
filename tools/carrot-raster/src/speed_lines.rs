//! Continue vertical pen lines through an erased background sound.
//! Protected art is never a source for interpolation or a paint target.
use crate::{masks::expand_chamfer, rgba::Rgb};

struct Scan<'a> {
    w: usize,
    gray: &'a [u8],
    ink: &'a [u8],
    open: &'a [u8],
    span: Vec<u8>,
}

impl Scan<'_> {
    fn close_short_gaps(&mut self) {
        for (i, &bit) in self.ink.iter().enumerate() {
            if bit == 0 {
                continue;
            }
            for k in 1..=4 {
                for j in [i.wrapping_sub(k * self.w), i + k * self.w] {
                    if j < self.open.len() && self.open[j] != 0 {
                        self.span[j] = 1;
                    }
                }
            }
        }
    }

    // Reject a sample bank that crosses a high-contrast illustration.
    fn bank(&self, mut at: usize, step: isize) -> Option<u8> {
        let mut values = [0u8; 9];
        let mut n = 0;
        while n < 9 && at < self.gray.len() && self.open[at] != 0 && self.span[at] == 0 {
            values[n] = self.gray[at];
            n += 1;
            at = at.wrapping_add_signed(step);
        }
        if n < 3 {
            return None;
        }
        values[..n].sort_unstable();
        let v = values[n / 2];
        if v > 244 {
            return Some(255);
        }
        let range = values[4 * n / 5] - values[n / 5];
        (f64::from(range) <= 25f64.max(f64::from(255 - v) * 0.6)).then_some(v)
    }

    fn fill_gaps(&self, data: &mut [u8], pixels: &mut [Rgb]) {
        let w = self.w;
        for start in 0..self.span.len() {
            if self.span[start] == 0 || (start >= w && self.span[start - w] != 0) {
                continue;
            }
            let mut end = start + w;
            while end < self.span.len() && self.span[end] != 0 {
                end += w
            }
            let above = self.bank(start.wrapping_sub(w), -(w as isize));
            let below = self.bank(end, w as isize);
            let a = f64::from(above.or(below).unwrap_or(255));
            let b = below.map_or(a, f64::from);
            for i in (start..end).step_by(w) {
                if self.open[i] == 0 || (self.ink[i] == 0 && self.gray[i] < 222) {
                    continue;
                }
                let t = (i - start + w) as f64 / (end - start + w) as f64;
                let tone = (a + (b - a) * t * t * (3. - 2. * t)).round() as u8;
                if tone != self.gray[i] {
                    data[i] = 1;
                    pixels[i] = [tone; 3];
                }
            }
        }
    }

    fn clear_fringe(&self, near: &[u8], data: &mut [u8], pixels: &mut [Rgb]) {
        for (i, &touch) in near.iter().enumerate() {
            if touch == 0
                || self.span[i] != 0
                || self.open[i] == 0
                || !(227..255).contains(&self.gray[i])
            {
                continue;
            }
            let isolated = (-4..=4).all(|k| {
                let j = i.wrapping_add_signed(k * self.w as isize);
                j >= self.open.len() || self.open[j] == 0 || self.ink[j] != 0 || self.gray[j] >= 216
            });
            if isolated {
                data[i] = 1;
                pixels[i] = [255; 3];
            }
        }
    }
}

pub fn restore(
    width: usize,
    gray: &[u8],
    ink: &[u8],
    open: &[u8],
    data: &mut [u8],
    pixels: &mut [u8],
) -> Option<usize> {
    let n = gray.len();
    if width < 70
        || n > 2_000_000
        || n / width < 70
        || !n.is_multiple_of(width)
        || ink.len() != n
        || open.len() != n
        || data.len() != n
        || pixels.len() != 3 * n
    {
        return None;
    }
    let near = expand_chamfer(ink, width, 5.25)?;
    let mut scan = Scan {
        w: width,
        gray,
        ink,
        open,
        span: ink.to_vec(),
    };
    scan.close_short_gaps();
    let output = pixels.as_chunks_mut::<3>().0;
    data.fill(0);
    output.fill([0; 3]);
    scan.fill_gaps(data, output);
    scan.clear_fringe(&near, data, output);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn short_mark_at_top_uses_only_the_bank_below() {
        let w = 79;
        let n = w * 71;
        let mut gray = vec![147; n];
        let mut open = vec![1; n];
        let mut ink = vec![0; n];
        let mut data = vec![0; n];
        let mut rgb = vec![12; 3 * n];
        for k in 0..5 {
            gray[k * w] = 0;
            ink[k * w] = 255;
        }
        open[2 * w] = 0;
        assert_eq!(restore(w, &gray, &ink, &open, &mut data, &mut rgb), Some(1));
        assert_eq!(data.iter().filter(|&&x| x == 1).count(), 4);
        assert_eq!(rgb[..3], [147; 3]);
        assert_eq!(rgb[6 * w..6 * w + 3], [0; 3]);
        assert_eq!(
            restore(w, &gray, &ink, &open, &mut data, &mut rgb[1..]),
            None
        );
    }
}
