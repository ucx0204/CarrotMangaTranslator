//! Match paper around disconnected ink. Inverse stroke distances are
//! local to a padded glyph. Measurements use original pixels throughout.
use crate::{
    Component, Neighbors,
    components::{Run, plane, scan},
    masks::boundary_distances,
    pattern::weighted_luma,
    rgba::{Channels, Image, Rgb},
    stroke::ink_pixels,
};

pub(crate) struct Matte<'a> {
    pub image: Image<'a>,
    pub mask: &'a [u8],
    pub dark: Vec<u8>,
    printed: usize,
    selected: usize,
}
pub(crate) struct Swatch {
    pub color: Rgb,
    pub pixels: Vec<usize>,
}
#[derive(Default)]
struct Paper {
    colors: Channels,
    samples: usize,
    outside: usize,
    outside_ink: usize,
}
impl Paper {
    fn color(self) -> Option<Rgb> {
        if self.samples < 12
            || (self.outside >= 12 && self.outside_ink as f64 > 0.09 * self.outside as f64)
        {
            return None;
        }
        let low = self.colors.at_fraction(0.08);
        let high = self.colors.at_fraction(0.92);
        let color = self.colors.median();
        if (0..3).any(|i| color[i] < 243 || color[i] - low[i] > 8 || high[i] - color[i] > 8) {
            return None;
        }
        Some(color)
    }
}

const PAD: usize = 24;

impl<'a> Matte<'a> {
    pub(crate) fn new(width: usize, src: &'a [u8], mask: &'a [u8]) -> Option<Self> {
        let image = Image::new(width, src)?;
        if image.pixels.len() != mask.len() || mask.len() > 4 << 20 {
            return None;
        }
        let mut dark = plane(mask.len())?;
        let (mut printed, mut selected) = (0, 0);
        for (i, (p, bit)) in image.pixels.iter().zip(&mut dark).enumerate() {
            *bit = u8::from(weighted_luma(p) < 218 * 256);
            if mask[i] != 0 {
                selected += 1;
                printed += usize::from(*bit)
            }
        }
        Some(Self {
            image,
            mask,
            dark,
            printed,
            selected,
        })
    }
    pub(crate) fn measure(
        &self,
        p: Component,
        runs: &[Run],
        selection: &[u8],
        exclude: &[u8],
    ) -> Option<Option<Swatch>> {
        let w = p.width() + 2 * PAD;
        let h = p.height() + 2 * PAD;
        let mut inverse = plane(w * h)?;
        inverse.fill(1);
        let width = self.image.width;
        for run in runs {
            let row = run.range();
            let y = row.start / width - p.top + PAD;
            let x = row.start % width - p.left + PAD;
            inverse[y * w + x..y * w + x + row.len()].fill(0);
        }
        let mut reach = vec![0.; inverse.len()];
        if !boundary_distances(&inverse, w, &mut reach) {
            return None;
        }
        let rect = p.padded(width, self.image.height, 11);
        let mut swatch = Paper::default();
        let mut pixels = Vec::new();
        for y in rect.rows() {
            for x in rect.x..rect.x + rect.w {
                let i = y * width + x;
                let cell = (y + PAD - p.top) * w + (x + PAD - p.left);
                let d = f64::from(reach[cell]);
                if d < 3.9 && (self.dark[i] == 0 || inverse[cell] == 0) {
                    pixels.push(i)
                }
                if d <= 5. || d >= 11. {
                    continue;
                }
                if selection[i] == 0 {
                    swatch.outside += 1;
                    swatch.outside_ink += usize::from(self.dark[i]);
                }
                if exclude[i] == 0 {
                    swatch.colors.add(&self.image.pixels[i]);
                    swatch.samples += 1;
                }
            }
        }
        Some(swatch.color().map(|color| Swatch { color, pixels }))
    }
}

#[derive(Default)]
struct Printed {
    colors: Channels,
    n: usize,
    covered: usize,
    letter: bool,
}
impl Printed {
    fn color(&self, printed: usize) -> Option<Rgb> {
        if !self.letter || self.n < 3 || (self.covered as f64) < 0.976 * printed as f64 {
            return None;
        }
        let high = self.colors.order(self.n - 1);
        let low = self.colors.order(0);
        if (0..3).any(|i| high[i] - low[i] > 3) {
            return None;
        }
        Some(self.colors.order(self.n / 2))
    }
}

pub fn separate(
    width: usize,
    src: &[u8],
    mask: &[u8],
    fill: &mut [u8],
    color: &mut [u8],
) -> Option<usize> {
    let f = Matte::new(width, src, mask)?;
    if fill.len() != mask.len() || color.len() != 3 {
        return None;
    }
    if f.printed < 8 || 2 * f.printed > f.selected {
        return Some(0);
    }
    let mut printed = Printed::default();
    let mut remaining = f.dark.clone();
    fill.fill(0);
    scan(&mut remaining, width, Neighbors::Eight, 3, |p, runs| {
        if !p.interior(width, f.image.height) {
            return Some(());
        }
        let owned = ink_pixels(runs).filter(|&i| mask[i] != 0).count();
        if (owned as f64) < 0.65 * p.area as f64 {
            return Some(());
        }
        let Some(sample) = f.measure(p, runs, mask, &f.dark)? else {
            return Some(());
        };
        for i in sample.pixels {
            fill[i] = 1
        }
        let [b, g, r] = sample.color;
        printed.colors.add(&[b, g, r, 255]);
        printed.n += 1;
        printed.covered += owned;
        printed.letter |= p.width() >= 5 && p.height() >= 6 && p.area >= 18;
        Some(())
    })?;
    let Some(result) = printed.color(f.printed) else {
        return Some(0);
    };
    color.copy_from_slice(&result);
    Some(1)
}
