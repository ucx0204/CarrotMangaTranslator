//! Separation of ink, paper, and dots for generated sound lettering.
//! The visible layer and the spelling guide have independent opacity.
use crate::{
    components::{Run, plane},
    counter_walk::walk,
    ink_distances,
    letter_grid::interiors,
    rgba::{Image, Pair, Pixel, percentile},
    sound_contour::depth,
    stroke::ink_pixels,
};

pub fn proof(w: usize, src: &[u8], template: &[u8], output: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if output.len() != src.len() || !(template.len() == 1 || template.len() == src.len()) {
        return None;
    }
    let dst = output.as_chunks_mut::<4>().0;
    let mut visible = 0usize;
    for (&[r, g, b, a], p) in image.pixels.iter().zip(dst.iter_mut()) {
        let mix = |v: u8| 255 - ((u16::from(255 - v) * u16::from(a) + 127) / 255) as u8;
        *p = [mix(r), mix(g), mix(b), 255];
        if p[0].min(p[1]).min(p[2]) < 178 {
            visible += 1;
        }
    }
    // If a white guide would disappear against the paper, use only
    // its opacity. This substitution must not affect the displayed layer.
    if template.len() == src.len() && visible * 5 < dst.len() {
        let letters = template.as_chunks::<4>().0;
        let solid = letters.iter().filter(|p| p[3] >= 128).count();
        if visible * 5 < solid {
            for (p, letter) in dst.iter_mut().zip(letters) {
                p[..3].fill(255 - letter[3]);
            }
        }
    }
    Some(1)
}

struct Border<'a> {
    pair: Pair<'a>,
    mask: &'a [u8],
    span: usize,
}

impl Border<'_> {
    fn rim(&self, i: usize, step: isize) -> u8 {
        let mut tone = 0;
        let mut removed = 0;
        let mut at = i;
        for _ in 0..self.span {
            let Some(j) = at.checked_add_signed(step) else {
                break;
            };
            let Some(&[_, v, _, _]) = self.pair.art.pixels.get(j) else {
                break;
            };
            at = j;
            if v <= tone && v <= 168 {
                continue;
            }
            tone = tone.max(v);
            if v >= 168 {
                removed = removed.max(v.saturating_sub(self.pair.paper[j][1]));
            }
        }
        if tone < 174 {
            0
        } else if removed > 45 {
            2
        } else {
            1
        }
    }
    fn owns(&self, runs: &[Run], size: usize) -> bool {
        let w = self.pair.art.width as isize;
        let mut ink = 0;
        let (mut edges, mut pale, mut changed) = (0, 0, 0);
        for i in ink_pixels(runs) {
            if self.pair.art.pixels[i][1] < 65 {
                ink += 1;
            }
            for delta in [1, -1, w, -w] {
                if self.mask[(i as isize + delta) as usize] != 0 {
                    continue;
                }
                let hit = self.rim(i, delta);
                edges += 1;
                if hit != 0 {
                    pale += 1;
                }
                if hit == 2 {
                    changed += 1;
                }
            }
        }
        ink as f64 > size as f64 * 0.74
            && pale as f64 >= edges as f64 * 0.615
            && changed as f64 >= edges as f64 * 0.53
    }
}

/// A dark stroke can remain unchanged while its white keyline vanishes.
/// Return only the mask of owned bodies, never the underlying drawing.
pub fn keyline(w: usize, src: &[u8], clean: &[u8], owned: &mut [u8]) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let n = pair.art.pixels.len();
    if owned.len() != n {
        return None;
    }
    let mut dark = 0usize;
    let mut rim = 0usize;
    for ((a, b), v) in pair.art.pixels.iter().zip(pair.paper).zip(owned.iter_mut()) {
        *v = u8::from(a[1] < 125);
        dark += *v as usize;
        if a[1] > 170 && a[1] - 50 > b[1] {
            rim += 1;
        }
    }
    let area = n as f64;
    if (dark as f64) < area * 0.37 || (rim as f64) < area * 0.035 || rim as f64 > area * 0.4 {
        return Some(0);
    }
    let mut active = owned.to_vec();
    let span = 2.max((w.min(pair.art.height) as f64 * 0.009).round() as usize);
    let border = Border {
        pair,
        mask: owned,
        span,
    };
    let mut selected = plane(n)?;
    let mut count = 0;
    let mut pixels = 0;
    interiors(
        &mut active,
        w,
        (area * 0.0015).ceil() as usize,
        |part, runs| {
            if count <= 24 && border.owns(runs, part.area) {
                for run in runs {
                    selected[run.range()].fill(255);
                }
                count += 1;
                pixels += part.area;
            }
        },
    )?;
    if !(2..=24).contains(&count) || !(0.043..=0.36).contains(&(pixels as f64 / area)) {
        return Some(0);
    }
    owned.copy_from_slice(&selected);
    Some(1)
}

// The stroke layer carries straight RGBA. Paint the keyline against the
// existing opacity first. A hollow fill then uses distance from the inverse
// of the *original* stroke, with a pen cap measured on translated text.
pub fn print(w: usize, values: &[f64], layer: &mut [u8]) -> Option<usize> {
    let &[rim, tone, pen, hollow] = values else {
        return None;
    };
    if values.iter().any(|v| !v.is_finite()) || !matches!(hollow, 0.0 | 1.0) {
        return None;
    }
    let image = Image::new(w, layer)?;
    let alpha: Vec<_> = image.pixels.iter().map(|p| p[3]).collect();
    let mut d = depth(&alpha, w, false)?;
    let pixels = layer.as_chunks_mut::<4>().0;
    for ((p, &a), &distance) in pixels.iter_mut().zip(&alpha).zip(&d) {
        let opacity = a.max((255.0 * (rim + 0.5 - f64::from(distance) / 12.0)).round() as u8);
        if opacity != 0 {
            let v = (255.0 - ((255.0 - tone) * f64::from(a)) / f64::from(opacity)).round() as u8;
            *p = [v, v, v, opacity];
        }
    }
    if hollow == 1.0 {
        ink_distances(&alpha, w, true, &mut d);
        let mut widths = [0u32; 256];
        for (&a, &depth) in alpha.iter().zip(&d) {
            if a > 128 {
                widths[depth.min(255) as usize] += 1;
            }
        }
        let cap = pen.min(1.5f64.max(f64::from(percentile(&widths, 0.91)) / 20.0));
        for ((p, a), distance) in pixels.iter_mut().zip(alpha).zip(d) {
            if a == 0 {
                continue;
            }
            let amount = (f64::from(distance) / 12.0 - cap + 0.5).min(1.0);
            let value = p[0].max((tone + (255.0 - tone) * amount).round() as u8);
            p[..3].fill(value);
        }
    }
    Some(1)
}

#[derive(Default)]
struct Dots {
    lights: usize,
    area: usize,
    count: usize,
    shaded: usize,
}

impl Dots {
    fn capture(
        &mut self,
        indices: &[u32],
        guide: &[Pixel],
        pixels: &mut [Pixel],
        tones: &mut [u8],
    ) {
        let area = indices.len();
        let overlap = indices
            .iter()
            .filter(|&&i| guide[i as usize][1] < 128)
            .count();
        if (overlap as f64) < area as f64 * 0.76 {
            return;
        }
        self.lights += area;
        let dot = area >= 2 && area as f64 <= 20f64.max(pixels.len() as f64 * 0.0005);
        if dot {
            self.area += area;
            self.count += 1;
        }
        for &index in indices {
            let i = index as usize;
            if dot {
                tones[i] = pixels[i][1];
                if tones[i] < 234 {
                    self.shaded += 1;
                }
            }
            pixels[i][..3].fill(0);
        }
    }
    fn present(&self, n: usize) -> bool {
        self.area as f64 >= (n as f64 * 0.004).max(self.lights as f64 * 0.35)
            && self.count >= 12
            && self.shaded as f64 >= self.area as f64 * 0.055
    }
}

/// 0 means no transferable tones, even when the guide was normalised.
/// Complete the fallible traversal before modifying the caller's raw data.
pub fn separate(w: usize, guide: &[u8], raw: &mut [u8], tones: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, raw)?;
    let guide = Image::new(w, guide)?;
    let n = image.pixels.len();
    if tones.len() != n || guide.pixels.len() != n {
        return None;
    }
    let (paper, noise) = image.background();
    let white = *paper.iter().min()?;
    if white < 232 || noise > 10 {
        return Some(0);
    }
    let mut strokes = plane(n)?;
    for (&[r, g, b, _], m) in image.pixels.iter().zip(&mut strokes) {
        if r.max(g).max(b) - r.min(g).min(b) > 36 {
            return Some(0);
        }
        *m = u8::from(g < 154);
    }
    let mut queue = vec![0; n];
    let end = walk(w, &mut strokes, &mut queue)?;
    let pixels = raw.as_chunks_mut::<4>().0;
    if white < 248 {
        let mut lookup = [0u8; 256];
        for (x, v) in lookup.iter_mut().enumerate() {
            *v = (x as f64 * 255.0 / f64::from(white - 3)).round() as u8;
        }
        for p in pixels.iter_mut() {
            for v in &mut p[..3] {
                *v = lookup[*v as usize];
            }
        }
    }
    tones.fill(0);
    let mut stats = Dots::default();
    let mut i = 0;
    while i < end {
        let size = queue[i] as usize;
        i += 1;
        stats.capture(&queue[i..i + size], guide.pixels, pixels, tones);
        i += size;
    }
    Some(usize::from(stats.present(n)))
}

pub fn restore(w: usize, tones: &[u8], layer: &mut [u8]) -> Option<usize> {
    if Image::new(w, layer)?.pixels.len() != tones.len() {
        return None;
    }
    for (p, &value) in layer.as_chunks_mut::<4>().0.iter_mut().zip(tones) {
        if value != 0 && p[3] == 255 {
            p[..3].fill(value);
        }
    }
    Some(1)
}
