//! Last-resort repair for an outlined reading over a smooth gray scene.
//! The guide already contains the white keyline. Keep every pixel outside
//! that physical mask, even where a fitted contour continues farther.
use crate::components::plane;
use crate::{mask_bounds, masks::distances, rgba::Image, white_halo::range};

mod contours;
mod shade;
mod support;
const PAD: usize = 16;
const MAX_SELECTED: usize = 32_768;

struct Field {
    w: usize,
    h: usize,
    ink: Vec<u8>,
    light: Vec<u8>,
    clean: Vec<u8>,
    distance: Vec<f32>,
    level: f64,
}

impl Field {
    fn read(image: Image<'_>, mask: &[u8], area: crate::Rect) -> Option<Self> {
        let (w, h) = (area.w + 2 * PAD, area.h + 2 * PAD);
        if area.x < PAD
            || area.y < PAD
            || area.x + area.w + PAD > image.width
            || area.y + area.h + PAD > image.height
            || w * h > 100_000
        {
            return None;
        }
        let mut ink = plane(w * h)?;
        let mut light = plane(w * h)?;
        for y in 0..h {
            let start = (area.y - PAD + y) * image.width + area.x - PAD;
            let row = y * w..(y + 1) * w;
            ink[row.clone()].copy_from_slice(&mask[start..start + w]);
            for (v, p) in light[row].iter_mut().zip(&image.pixels[start..start + w]) {
                let (lo, hi) = range(p);
                if p[3] != 255 || hi - lo > 8 {
                    return None;
                }
                *v = p[1];
            }
        }
        let mut field = Self {
            w,
            h,
            distance: distances(&ink, w)?,
            ink,
            light,
            clean: plane(w * h)?,
            level: 0.,
        };
        field.level = field.smooth_surround()?;
        field.remove_ridges();
        Some(field)
    }

    // Busy screens can have almost the same average tone as a gradient.
    // Test local variation on exposed pixels, including the glyph counters.
    fn smooth_surround(&self) -> Option<f64> {
        let (mut selected, mut black, mut white) = (0, 0, 0);
        let mut samples = 0;
        let (mut rough, mut mid, mut dark, mut sum) = (0, 0, 0, 0usize);
        for (i, (&v, &dist)) in self.light.iter().zip(&self.distance).enumerate() {
            if self.ink[i] != 0 {
                selected += 1;
                black += usize::from(v < 105);
                white += usize::from(v >= 221);
                continue;
            }
            if dist > 8. || self.ink[i + 1] != 0 || self.ink[i + self.w] != 0 {
                continue;
            }
            let range = u16::from(v.abs_diff(self.light[i + 1]))
                + u16::from(v.abs_diff(self.light[i + self.w]));
            rough += usize::from(range > 18);
            mid += usize::from((90..=235).contains(&v));
            dark += usize::from(v < 70);
            samples += 1;
            sum += usize::from(v);
        }
        if !(400..=MAX_SELECTED).contains(&selected)
            || black * 10 < selected
            || white * 4 < selected
            || black + white < selected / 2
            || samples < 250
            || rough * 8 > samples
            || mid * 100 < samples * 88
            || dark * 40 > samples
        {
            return None;
        }
        Some(sum as f64 / samples as f64)
    }

    // Approximate the substrate on both sides of an exposed thin line.
    // This estimate is used as a boundary condition, never as a direct edit.
    fn remove_ridges(&mut self) {
        let w = self.w;
        for y in 3..self.h - 3 {
            for i in y * w + 3..(y + 1) * w - 3 {
                let v = self.light[i];
                let mut floor = v;
                for d in [1, w, w + 1, w - 1] {
                    if self.ink[i - d] | self.ink[i + d] | self.ink[i - 2 * d] | self.ink[i + 2 * d]
                        != 0
                    {
                        continue;
                    }
                    let donor = self.light[i - 2 * d].min(self.light[i + 2 * d]);
                    if donor > v.saturating_add(15) {
                        floor = floor.max(donor);
                    }
                }
                self.clean[i] = floor;
            }
        }
    }
}

/// Output bytes are staged for the ordinary paper verifier. An uncertain
/// scene, a large unsupported gap or an unmatched pair leaves output intact.
pub fn restore_scene_lines(
    width: usize,
    source: &[u8],
    mask: &[u8],
    output: &mut [u8],
) -> Option<usize> {
    let image = Image::new(width, source)?;
    if image.pixels.len() != mask.len() || mask.len() > 1_048_576 || output.len() != source.len() {
        return None;
    }
    let Some(bounds) = mask_bounds(mask, width, image.full())? else {
        return Some(0);
    };
    let Some(field) = Field::read(image, mask, bounds) else {
        return Some(0);
    };
    let Some(bridges) = field.pairs() else {
        return Some(0);
    };
    if !field.supported(&bridges) {
        return Some(0);
    }
    let Some(values) = field.restore(&bridges) else {
        return Some(0);
    };
    output.copy_from_slice(source);
    for y in 0..bounds.h {
        let line = (bounds.y + y) * width + bounds.x;
        let row = (PAD + y) * field.w + PAD;
        for x in 0..bounds.w {
            if field.ink[row + x] != 0 {
                let pos = 4 * (line + x);
                output[pos..pos + 3].fill(values[row + x]);
            }
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests;
