//! Baselines of title rows, reversed captions and sloping sound effects.
//! Coordinates are across, along the reading direction. Keep score and
//! bin arithmetic in the same order as the layout code for tied slopes.
use crate::rgba::Pair;
use std::ops::Range;

const STEPS: usize = 180;
const MAX_POINTS: usize = 262_144;
const FIELDS: usize = 6;

trait Point: Copy {
    fn coordinates(self) -> [f64; 3];
}

impl Point for [f64; 3] {
    fn coordinates(self) -> [f64; 3] {
        self
    }
}

// All erased marks have unit weight. Store just two short coordinates
// while trying the full set of slopes on a dense caption.
impl Point for [u16; 2] {
    fn coordinates(self) -> [f64; 3] {
        [f64::from(self[0]), f64::from(self[1]), 1.]
    }
}

struct Axes {
    extent: f64,
    along: f64,
    vertical: bool,
}

struct Fit {
    density: [f64; STEPS],
    slope: f64,
    score: f64,
}

impl Axes {
    fn new(width: usize, height: usize, vertical: bool) -> Self {
        let (extent, along) = if vertical {
            (width, height)
        } else {
            (height, width)
        };
        Self {
            extent: extent as f64,
            along: along as f64,
            vertical,
        }
    }

    #[inline]
    fn bin(&self, x: f64, y: f64, slope: f64) -> Option<usize> {
        let projected = (x - (y - self.along / 2.) * slope) * STEPS as f64 / self.extent;
        (0.0..STEPS as f64)
            .contains(&projected)
            .then_some(projected as usize)
    }

    fn projection(&self, points: &[impl Point], slope: f64) -> Fit {
        let mut hist = [0.; STEPS + 2];
        for p in points {
            let [x, y, weight] = p.coordinates();
            if let Some(i) = self.bin(x, y, slope) {
                hist[i + 1] += weight;
            }
        }
        let density = std::array::from_fn(|i| (hist[i] + hist[i + 1] + hist[i + 2]) / 3.);
        let score = density.iter().fold(0., |s, v| s + v * v);
        Fit {
            density,
            slope,
            score,
        }
    }

    fn line(&self, band: Range<usize>, y: &mut [f64], slope: f64) -> Option<[f64; FIELDS]> {
        let low = (y.len() as f64 * 0.02) as usize;
        let high = (y.len() as f64 * 0.98) as usize;
        let (front, last, _) = y.select_nth_unstable_by(high, f64::total_cmp);
        let last = self.along.min(*last + self.along * 0.023);
        let first =
            (*front.select_nth_unstable_by(low, f64::total_cmp).1 - self.along * 0.023).max(0.);
        let length = last - first;
        if length < self.along * 0.135 {
            return None;
        }
        let center = (band.start + band.end) as f64 * 0.5 * self.extent / STEPS as f64
            + (last + first - self.along) * 0.5 * slope;
        let size = (self.extent * 0.85)
            .min(band.len() as f64 * self.extent / STEPS as f64 + self.extent * 0.024);
        let edge = center - size / 2.;
        let capacity = length / size.sqrt();
        Some(if self.vertical {
            [edge, first, size, length, capacity, slope]
        } else {
            [first, edge, length, size, capacity, slope]
        })
    }

    fn detect(&self, points: &[impl Point], angle: i32, out: &mut [f64]) -> Option<usize> {
        if points.len() < 20 {
            return Some(0);
        }
        let mut best = self.projection(points, 0.);
        for i in -angle..=angle {
            if i != 0 {
                let trial = self.projection(points, f64::from(i) / 100.);
                if trial.score > best.score {
                    best = trial;
                }
            }
        }
        let mut bands = best.bands();
        if self.vertical {
            bands.reverse();
        }
        let mut owners = [usize::MAX; STEPS];
        let mut hits = vec![Vec::new(); bands.len()];
        for (i, band) in bands.iter().enumerate() {
            owners[band.clone()].fill(i);
        }
        for p in points {
            let [x, y, _] = p.coordinates();
            if let Some(bin) = self.bin(x, y, best.slope)
                && let Some(group) = hits.get_mut(owners[bin])
            {
                group.push(y);
            }
        }
        let threshold = (points.len() as f64 * 0.055).max(20.);
        let mut lines = Vec::new();
        for (band, mut group) in bands.into_iter().zip(hits) {
            if group.len() as f64 >= threshold
                && let Some(line) = self.line(band, &mut group, best.slope)
            {
                lines.push(line);
            }
        }
        out.get_mut(..lines.len() * FIELDS)?
            .copy_from_slice(lines.as_flattened());
        Some(lines.len())
    }
}

impl Fit {
    fn bands(&self) -> Vec<Range<usize>> {
        let cut = self.density.iter().copied().fold(0., f64::max) * 0.094;
        let mut runs: Vec<Range<usize>> = Vec::new();
        if cut == 0. {
            return runs;
        }
        let mut i = 0;
        while i < STEPS {
            if self.density[i] < cut {
                i += 1;
                continue;
            }
            let start = i;
            while i < STEPS && self.density[i] >= cut {
                i += 1;
            }
            if let Some(last) = runs.last_mut().filter(|last| start - last.end < 3) {
                last.end = i;
            } else {
                runs.push(start..i);
            }
        }
        runs.retain(|band| band.len() >= 5);
        runs
    }
}

pub fn title_lines(w: usize, spec: &[u32], samples: &[f64], out: &mut [f64]) -> Option<usize> {
    let &[height @ 1..=65535, vertical @ 0..=1, angle @ 0..=64] = spec else {
        return None;
    };
    if !(1..=65535).contains(&w) || samples.len() > MAX_POINTS * 3 {
        return None;
    }
    let (points, tail) = samples.as_chunks::<3>();
    if !tail.is_empty() || samples.iter().any(|v| !v.is_finite() || v.abs() > 1e9) {
        return None;
    }
    Axes::new(w, height as usize, vertical != 0).detect(points, angle as i32, out)
}

fn sound_centers(pair: &Pair, step: usize) -> Option<Vec<[u16; 2]>> {
    let mut points = Vec::new();
    let image = pair.art;
    for y in (0..image.height).step_by(step) {
        for x in (0..image.width).step_by(step) {
            let i = y * image.width + x;
            let value = image.pixels[i][1];
            if value < 112 && pair.paper[i][1] > value + 52 {
                if points.len() == MAX_POINTS {
                    return None;
                }
                points.push([x as u16, y as u16]);
            }
        }
    }
    Some(points)
}

fn caption_centers(pair: &Pair, start: usize) -> Option<Vec<[u16; 2]>> {
    let image = pair.art;
    let mut attached = vec![false; image.width];
    let mut points = Vec::new();
    for y in start.checked_sub(1)?..image.height {
        for (x, live) in attached.iter_mut().enumerate() {
            let i = y * image.width + x;
            let green = image.pixels[i][1];
            let [r, g, b, _] = pair.paper[i];
            if green < 168 || green - 70 < g {
                *live = false;
            } else if y < start || *live {
                // Reject tails connected to an already measured baseline.
                *live = true;
            } else if r.max(g).max(b) - r.min(g).min(b) > 75 {
                if points.len() == MAX_POINTS {
                    return None;
                }
                points.push([y as u16, x as u16]);
            }
        }
    }
    Some(points)
}

pub fn title_tracks(
    w: usize,
    src: &[u8],
    clean: &[u8],
    spec: &[u32],
    out: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let h = pair.art.height;
    match spec {
        [1, 0] => {
            let step = ((w.min(h) as f64 / 180.).round() as usize).max(2);
            let points = sound_centers(&pair, step)?;
            if ((points.len() * step * step) as f64) < (w * h) as f64 * 0.009 {
                return Some(0);
            }
            Axes::new(w, h, true).detect(&points, 46, out)
        }
        &[0, start] if (start as usize) <= h => {
            let points = caption_centers(&pair, start as usize)?;
            if (points.len() as f64) < w as f64 * 0.3 {
                return Some(0);
            }
            Axes::new(w, h, false).detect(&points, 30, out)
        }
        _ => None,
    }
}
