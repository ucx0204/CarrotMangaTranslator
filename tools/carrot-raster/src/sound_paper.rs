//! Separation of ink, paper, and dots for generated sound lettering.
//! The visible layer and the spelling guide have independent opacity.
mod coverage;
use crate::{
    OUTSIDE,
    components::{Run, plane},
    counter_walk::walk,
    letter_grid::interiors,
    rgba::{Image, Pair, Pixel, percentile, transparent},
    sound_contour::{depth, strengthen_edges},
    stroke::ink_pixels,
};
use coverage::Coverage;

pub fn proof(w: usize, src: &[u8], template: &[u8], output: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if output.len() != src.len() || !(template.len() == 1 || template.len() == src.len()) {
        return None;
    }
    let dst = output.as_chunks_mut::<4>().0;
    let mut visible = 0u32;
    for (source, target) in image.pixels.chunks(16).zip(dst.chunks_mut(16)) {
        if transparent(source) {
            target.fill([255; 4]);
            continue;
        }
        for (&[r, g, b, a], p) in source.iter().zip(target) {
            let mix = |v: u8| 255 - ((u16::from(255 - v) * u16::from(a) + 127) / 255) as u8;
            *p = [mix(r), mix(g), mix(b), 255];
            visible += u32::from(p[0].min(p[1]).min(p[2]) < 178);
        }
    }
    // If a white guide would disappear against the paper, use only
    // its opacity. This substitution must not affect the displayed layer.
    if template.len() == src.len() && visible * 5 < dst.len() as u32 {
        let letters = template.as_chunks::<4>().0;
        let solid = letters.iter().map(|p| u32::from(p[3] >= 128)).sum::<u32>();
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
    let mut dark = 0u32;
    let mut rim = 0u32;
    for ((a, b), v) in pair.art.pixels.iter().zip(pair.paper).zip(owned.iter_mut()) {
        *v = u8::from(a[1] < 125);
        dark += u32::from(*v);
        rim += u32::from((a[1] > 170) & (a[1].saturating_sub(b[1]) > 50));
    }
    let area = n as f64;
    if f64::from(dark) < area * 0.37 || f64::from(rim) < area * 0.035 || f64::from(rim) > area * 0.4
    {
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
    render(w, values, layer, None, |_, _, _| 255.)
}

/// Plain paper, a measured screen and a hatch all use the same outside
/// keyline and pen cap. Evaluate the chosen fill only on original ink.
pub(crate) fn render(
    w: usize,
    values: &[f64],
    layer: &mut [u8],
    pressure: Option<f64>,
    inner: impl Fn(usize, f64, f64) -> f64,
) -> Option<usize> {
    let &[rim, tone, pen, hollow] = values else {
        return None;
    };
    if values.iter().any(|v| !v.is_finite()) || !matches!(hollow, 0.0 | 1.0) {
        return None;
    }
    let image = Image::new(w, layer)?;
    if pressure.is_some() {
        crate::flow::Size::from_plane(image.pixels.len(), w)?;
    }
    let mut alpha: Vec<_> = image.pixels.iter().map(|p| p[3]).collect();
    if let Some(radius) = pressure {
        let d = depth(&alpha, w, false)?;
        strengthen_edges(w, &d, &[radius, (radius * 0.67).max(2.)], &mut alpha)?;
    }
    let cover = Coverage::new(w, alpha, rim);
    let mut d = vec![0; cover.mask().len()];
    cover.depth::<false>(&mut d);
    // Distances are integer twelfths. Compute the rim ramp and the common
    // fully opaque blends once per layer, preserving the original rounding.
    let mut ramp = [0u8; OUTSIDE as usize + 1];
    let limit = ((rim + 0.5) * 12.).ceil().clamp(0., f64::from(OUTSIDE)) as usize;
    for (i, dst) in ramp[..=limit].iter_mut().enumerate() {
        *dst = (255. * (rim + 0.5 - i as f64 / 12.)).round() as u8;
    }
    let full: [u8; 256] =
        std::array::from_fn(|j| (255. - ((255. - tone) * j as f64) / 255.).round() as u8);
    let pixels = layer.as_chunks_mut::<4>().0;
    cover.paint(pixels, &d, |_, p, a, distance| {
        let opacity = a.max(ramp[usize::from(distance)]);
        if opacity != 0 {
            let v = if opacity == 255 || a == 0 {
                full[usize::from(a)]
            } else {
                (255.0 - ((255.0 - tone) * f64::from(a)) / f64::from(opacity)).round() as u8
            };
            *p = [v, v, v, opacity];
        }
    });
    if hollow == 1.0 {
        cover.depth::<true>(&mut d);
        let mut widths = [0u32; 256];
        for (&a, &depth) in cover.mask().iter().zip(&d) {
            if a > 128 {
                widths[depth.min(255) as usize] += 1;
            }
        }
        let cap = pen.min(1.5f64.max(f64::from(percentile(&widths, 0.91)) / 20.0));
        cover.paint(pixels, &d, |i, p, a, distance| {
            if a == 0 {
                return;
            }
            let distance = f64::from(distance) / 12.;
            let amount = (distance - cap + 0.5).min(1.0);
            let fill = inner(i, distance, cap);
            let value = p[0].max((tone + (fill - tone) * amount).round() as u8);
            p[..3].fill(value);
        });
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
