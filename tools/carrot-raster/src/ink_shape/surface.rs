//! Read the interior print, keyline and possible raised edge in the same
//! closed-paper pass. Screen phase and hatch matching remain with the host.
use crate::{
    Component,
    components::{Run, plane},
    letter_grid::interiors,
    letter_islands::classify,
    rgba::{Image, Pixel, quantile},
    screen_sample::detail_row,
    sound_contour::binary_bins,
    stroke::ink_pixels,
};

mod dots;
mod relief;

struct Screen<'a> {
    a: &'a mut [f64],
    b: &'a mut [f64],
    area: usize,
    strength: u64,
    regions: usize,
}

impl Screen<'_> {
    fn add(&mut self, img: Image, part: Component, runs: &[Run]) {
        let (w, h) = (img.width, img.height);
        let mut local = 0u64;
        for run in runs {
            let span = run.range();
            let y = span.start / w;
            if y < 2 || y + 2 >= h {
                continue;
            }
            let start = span.start.max(y * w + 2);
            let end = span.end.min((y + 1) * w - 2);
            if start >= end {
                continue;
            }
            let x = start - y * w;
            let samples = detail_row::<0>(img, start, end - start, 2);
            for (((_, delta, _), a), b) in samples
                .zip(&mut self.a[x + y..])
                .zip(&mut self.b[x + h - y..])
            {
                let d = f64::from(delta) * 0.25;
                *a += d;
                *b += d;
                local += u64::from(delta.unsigned_abs());
            }
        }
        self.strength += local;
        self.area += part.area;
        self.regions += usize::from(local > part.area as u64 * 68);
    }

    fn eligible(&self, img: Image) -> bool {
        self.regions >= 2
            && self.area as f64 >= 0.065 * img.width as f64 * img.height as f64
            && self.strength >= self.area as u64 * 68
    }
}

#[derive(Default)]
struct Paper {
    thin: usize,
    thin_area: usize,
    weight: f64,
}

impl Paper {
    fn add(&mut self, part: Component, n: f64, density: f64, white: f64, perimeter: usize) {
        let size = part.area as f64;
        let perimeter = perimeter as f64;
        let compact = 4. * std::f64::consts::PI * size / (perimeter * perimeter);
        let area = (part.width() * part.height()) as f64;
        if compact < 0.25 && white > size * 0.25 {
            self.thin += 1;
            self.thin_area += part.area;
        }
        if size < n * 0.006 || (density < 0.2 && compact > 0.29 && size < n * 0.1) {
            return;
        }
        let ribbon = size < area * 0.46 && compact < 0.25;
        if white >= size * if ribbon { 0.385 } else { 0.75 } {
            self.weight += if size < area * 0.5 { size * 1.5 } else { size };
        }
    }

    fn hollow(&self, dark: f64, n: f64) -> bool {
        self.weight > n * 0.033
            || (dark < n * 0.16
                && self.thin >= 3
                && self.thin_area as f64 > (n * 0.012).max(dark * 0.15))
    }
}

struct Openings<'a> {
    rows: &'a mut [[u32; 4]],
    count: usize,
    area: usize,
}
impl Openings<'_> {
    fn add(&mut self, part: Component, light: usize) {
        let size = part.area as f64;
        let (w, h) = (part.width(), part.height());
        if (light as f64) < size * 0.54 || size < (w * h) as f64 * 0.51 {
            return;
        }
        if let Some(row) = self.rows.get_mut(self.count) {
            *row = [part.left as u32, part.top as u32, w as u32, h as u32];
        }
        self.area += part.area;
        self.count += 1;
    }
}

struct Study<'a> {
    screen: Screen<'a>,
    openings: Openings<'a>,
    relief: relief::Faces,
    paper: Paper,
    dots: dots::Paper,
    density: f64,
}

impl Study<'_> {
    fn visit(&mut self, img: Image, clean: Option<&[Pixel]>, part: Component, runs: &[Run]) {
        let n = img.pixels.len() as f64;
        let size = part.area as f64;
        if size >= n * 0.004 {
            self.screen.add(img, part, runs);
        }
        if size >= n * 0.003 {
            self.dots.add(img.pixels.len(), part.area, runs);
        }
        // The active component is bounded by the dark green-channel
        // threshold. Each maximal run contributes two horizontal edges.
        let (mut white, mut light, mut perimeter) = (0, 0, 2 * runs.len());
        for i in ink_pixels(runs) {
            let value = img.pixels[i][1];
            white += usize::from(value > 235);
            light += usize::from(value > 220);
            perimeter += usize::from(img.pixels[i - img.width][1] < 125)
                + usize::from(img.pixels[i + img.width][1] < 125);
        }
        if size <= n * 0.045 {
            self.openings.add(part, light);
        }
        if size < n * 0.0015 {
            return;
        }
        if size >= n * 0.006 && white as f64 >= size * 0.53 {
            if size > n * 0.021
                && clean.is_some_and(|pixels| relief::attached(img, pixels, runs, perimeter))
            {
                return;
            }
            self.relief.add(img, runs);
        }
        self.paper
            .add(part, n, self.density, white as f64, perimeter);
    }
}

// The clean buffer is a single flag for missing (0) or identical (1)
// references. Only a distinct frame can identify attached artwork.
pub fn assess(
    w: usize,
    src: &[u8],
    clean: &[u8],
    axes: &mut [f64],
    openings: &mut [u32],
    dots: &mut [f64],
    stats: &mut [f64],
) -> Option<usize> {
    let img = Image::new(w, src)?;
    let n = img.pixels.len() as f64;
    let (check, background) = match clean {
        [0] => (None, None),
        [1] => (None, Some(img.pixels)),
        _ if clean.len() == src.len() => {
            let paper = clean.as_chunks::<4>().0;
            (Some(paper), Some(paper))
        }
        _ => return None,
    };
    let (rows, tail) = openings.as_chunks_mut::<4>();
    if !tail.is_empty() || axes.len() != 2 * (w + img.height) || stats.len() != 11 || n > 4_000_000.
    {
        return None;
    }
    let mut work = plane(img.pixels.len())?;
    let [color, dark] = classify::<true>(img, &mut work)?.map(f64::from);
    if color > n * 0.002 || dark < n * 0.008 || dark > n * 0.46 {
        return Some(0);
    }
    axes.fill(0.);
    let (a, b) = axes.split_at_mut(w + img.height);
    let mut study = Study {
        screen: Screen {
            a,
            b,
            area: 0,
            strength: 0,
            regions: 0,
        },
        openings: Openings {
            rows,
            count: 0,
            area: 0,
        },
        relief: relief::Faces::new(),
        paper: Paper::default(),
        dots: dots::Paper::new(background.is_some()),
        density: dark / n,
    };
    interiors(&mut work, w, (n * 0.0006).ceil() as usize, |part, runs| {
        study.visit(img, check, part, runs);
    })?;
    if study.openings.count > study.openings.rows.len() {
        return None;
    }
    let hollow = study.paper.hollow(dark, n);
    let width = if hollow || study.screen.eligible(img) {
        // Reuse the spent paper scan for the original ink histogram.
        for (m, p) in work.iter_mut().zip(img.pixels) {
            *m = u8::from(p[1] < 125) * 255;
        }
        let mut bins = [0; 768];
        binary_bins(w, &work, &mut bins)?;
        (quantile(&bins, 0.8) as f64 / 6.).min(42.5)
    } else {
        0.
    };
    let dot_count = study.dots.collect(w, background, dots)?;
    let [dx, dy, pen] = study.relief.measure();
    stats.copy_from_slice(&[
        study.density,
        f64::from(hollow),
        width,
        study.screen.strength as f64 * 0.25,
        study.screen.area as f64,
        study.screen.regions as f64,
        study.openings.area as f64,
        dot_count as f64,
        dx,
        dy,
        pen,
    ]);
    Some(study.openings.count + 1)
}
