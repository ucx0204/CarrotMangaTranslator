//! Evidence for light printing artifacts in a single dialogue window.
use crate::{Rect, pattern::Frame};

/// The reference scans a continuous strip with one protected row plus one
/// sample at either end, not a one-pixel border around each individual row.
pub fn distances(w: usize, ink: &[u8], out: &mut [u8]) -> Option<usize> {
    if w == 0 || ink.is_empty() || !ink.len().is_multiple_of(w) || out.len() != ink.len() {
        return None;
    }
    for (v, &a) in out.iter_mut().zip(ink) {
        *v = if a != 0 { 0 } else { 8 };
    }
    let range = w + 1..out.len().saturating_sub(w + 1);
    for i in range.clone() {
        if out[i] == 0 {
            continue;
        }
        let j = i - w;
        let near = out[i - 1].min(out[j]).min(out[j - 1]).min(out[j + 1]);
        out[i] = out[i].min(near + 1);
    }
    for i in range.rev() {
        if out[i] == 0 {
            continue;
        }
        let j = i + w;
        let near = out[i + 1].min(out[j]).min(out[j + 1]).min(out[j - 1]);
        out[i] = out[i].min(near + 1);
    }
    Some(1)
}

#[derive(Default, Copy, Clone)]
struct Band {
    near: u32,
    light: u32,
    far: u32,
    distant: u32,
}
impl Band {
    fn add(&mut self, d: u8, dark: bool) {
        if d > 2 {
            self.far += 1;
            self.distant += u32::from(dark);
        } else {
            self.near += 1;
            self.light += u32::from(dark);
        }
    }
    fn falls(self) -> bool {
        let near = f64::from(self.light) / f64::from(self.near);
        let far = f64::from(self.distant) / f64::from(self.far);
        self.light >= 8 && near > 0.015 && near >= 1.4 * far
    }
}

/// Returns one plus the measured noise, or zero for no trustworthy reading.
pub fn attenuation(stride: usize, bitmap: &[u8], d: &[u8], options: &[u32]) -> Option<usize> {
    let &[pitch, x, y, w, h, white_only] = options else {
        return None;
    };
    let pitch = pitch as usize;
    let word = Rect::read(&[x, y, w, h])?;
    let pixels = word.pixels()?;
    if pitch == 0
        || !d.len().is_multiple_of(pitch)
        || !word.inside(pitch, d.len() / pitch)
        || pixels > 64 << 20
        || white_only > 1
    {
        return None;
    }
    let page = Frame::view(bitmap, stride, word.w, pixels)?;
    let mut bands = [Band::default(); 4];
    let (mut bank, mut noise, mut small, mut large) = (0usize, 0, 0, 0);
    for (j, row) in page.lines().enumerate() {
        let base = (word.y + j) * pitch + word.x;
        for (i, &[b, g, r, _]) in row.iter().enumerate() {
            let distance = d[base + i];
            if distance == 0 {
                continue;
            }
            let g = b.min(g).min(r);
            if distance >= 7 && i.min(j) >= 11 && i + 11 < word.w && j + 11 < word.h {
                if g != 255 {
                    if white_only != 0 {
                        return Some(0);
                    }
                    noise += 1;
                }
                bank += 1;
            }
            if distance > 4 {
                continue;
            }
            if g < 206 {
                return Some(0);
            }
            let band = if word.h > word.w {
                4 * j / word.h
            } else {
                4 * i / word.w
            };
            bands[band].add(distance, g < 247);
            small += u32::from(g < 247);
            large += u32::from(g < 239);
        }
    }
    if bank as f64 > 300f64.max(0.025 * word.w as f64 * word.h as f64)
        && large * 4 <= small
        && bands.iter().filter(|b| b.falls()).count() >= 3
    {
        Some(noise + 1)
    } else {
        Some(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_scan_does_not_reset_at_each_column() {
        let mut ink = [0; 35];
        ink[13] = 1;
        let mut d = [0; 35];
        assert_eq!(distances(7, &ink, &mut d), Some(1));
        assert_eq!(d[14], 1);
        assert_eq!(d[15], 2);
        assert_eq!(d[7], 8);
        assert_eq!(d[27], 8);
        assert_eq!(distances(6, &ink, &mut d), None);
        assert_eq!(distances(7, &ink, &mut d[..34]), None);
    }
    #[test]
    fn rejects_inconsistent_word_offsets_before_reading() {
        let d = [0; 144];
        let page = [255; 4 * 64];
        assert_eq!(attenuation(8, &page, &d, &[12, 1, 1, 8, 8, 1]), Some(0));
        assert_eq!(attenuation(8, &page, &d, &[12, 5, 0, 8, 8, 1]), None);
        assert_eq!(attenuation(8, &page, &d, &[0, 0, 0, 8, 8, 1]), None);
        assert_eq!(attenuation(8, &page[..250], &d, &[12, 1, 1, 8, 8, 1]), None);
    }
}
