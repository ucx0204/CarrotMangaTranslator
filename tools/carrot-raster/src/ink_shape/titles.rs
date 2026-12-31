//! Separate title strokes using the compact paired-edge records. Keep the
//! scan order and accumulate each vote in the order of the source rays.
//! Only the groups used by the final layout need JS objects and RGB triples.
use crate::{
    letter_art::pigment::light,
    rgba::{Image, Pair, Pixel, spread},
    white_halo::range,
};

pub mod columns;
pub mod imprint;

const ROWS: u8 = 1;
const REVERSE: u8 = 2;
const WHITE: u8 = 4;
const ANCHORS: u8 = 8;
const VIBRANT: u8 = 16;
const THIN: u8 = 32;

struct Ray<'a> {
    ink: &'a Pixel,
    front: &'a Pixel,
    back: &'a Pixel,
    x: f64,
    y: f64,
    width: f64,
    weight: f64,
    hue: i32,
}

impl<'a> Ray<'a> {
    fn read(image: Image<'a>, [center, shape]: [u32; 2], weight: f64) -> Option<Self> {
        let i = center as usize;
        let ink = image.pixels.get(i)?;
        let span = (shape >> 8) as usize;
        let hue = (shape & 127) as i32 - 3;
        let w = image.width;
        let (pos, step, limit) = if shape & 128 == 0 {
            (i % w, 1, w)
        } else {
            (i / w, w, image.height)
        };
        let left = span / 2 + 2;
        let right = span - span / 2 + 2;
        if span < 3
            || hue > 35
            || pos < left
            || pos + right >= limit
            || !weight.is_finite()
            || weight <= 0.
            || weight > 2.
        {
            return None;
        }
        Some(Self {
            ink,
            front: &image.pixels[i - left * step],
            back: &image.pixels[i + right * step],
            x: (i % w) as f64,
            y: (i / w) as f64,
            width: span as f64,
            weight,
            hue,
        })
    }
}

fn colour(p: &Pixel) -> bool {
    let (lo, hi) = range(p);
    hi - lo >= 32
}

#[derive(Default)]
struct Strokes {
    mass: f64,
    width: f64,
}

impl Strokes {
    fn add(&mut self, r: &Ray) {
        self.mass += r.weight;
        self.width += r.width * r.weight;
    }
}

#[derive(Default)]
struct Votes {
    total: f64,
    changed: f64,
    rows: usize,
    bright: Strokes,
    dark: Strokes,
    ground: f64,
    white: f64,
    cores: f64,
    surrounding: f64,
    removed: f64,
    tinted: f64,
    vibrant: f64,
    erased: f64,
    thin: f64,
    gray: bool,
}

impl Votes {
    fn observe(&mut self, r: Ray, after: &Pixel, vertical: bool) -> u8 {
        let center = light(r.ink);
        let contrast = center - (light(r.front) + light(r.back)) / 2.;
        let paper = light(after);
        let (low, high) = range(r.ink);
        let delta = spread(r.ink, [after[0], after[1], after[2]]);
        let mut groups = 0;
        self.total += r.weight;

        // White anchors can survive a partial redraw. Judge them against
        // the complete original before restricting the remaining votes.
        if !vertical {
            if low >= 228 && colour(r.front) && colour(r.back) && contrast > 54. {
                groups |= ANCHORS;
                self.cores += r.weight;
                self.surrounding += (center - contrast) * r.weight;
                if center - paper >= 46. {
                    self.removed += r.weight;
                    if colour(after) {
                        self.tinted += r.weight;
                    }
                }
            }
            if high - low > 52 && contrast < -47. {
                groups |= VIBRANT;
                self.vibrant += r.weight;
                if delta > 35 {
                    self.erased += r.weight;
                }
            }
        }
        if delta <= 35 {
            return groups;
        }
        self.changed += r.weight;
        if (r.hue == -2 || r.hue >= 0) && delta > 38 {
            groups |= ROWS;
            self.rows += 1;
        }
        if center > 180. && contrast > 54. {
            groups |= REVERSE;
            self.bright.add(&r);
            self.ground += paper * r.weight;
            if !vertical && low >= 228 && center - paper >= 46. && colour(after) {
                groups |= WHITE;
                self.white += r.weight;
            }
        }
        if (center < 132. || (r.hue >= 0 && center < 185.)) && center - contrast > 197. {
            self.dark.add(&r);
        }
        if !vertical && center < 136. && contrast < -54. {
            groups |= THIN;
            self.thin += r.weight;
            self.gray |= r.hue == -3;
        }
        groups
    }

    fn reverse(&self, vertical: bool) -> u8 {
        let weight = self.bright.mass;
        if weight < 18f64.max(self.total * 0.22) {
            return 0;
        }
        if self.dark.mass >= weight * 0.66
            && self.dark.width / self.dark.mass < self.bright.width / weight * 0.84
        {
            return 0;
        }
        if !vertical
            && weight >= 0.48 * self.total
            && self.cores >= 42f64.max(self.total * 0.5)
            && self.surrounding >= 134. * self.cores
            && self.removed >= 0.95 * self.cores
            && self.tinted >= 0.76 * self.cores
        {
            return ANCHORS;
        }
        if self.ground < weight * 134. {
            return REVERSE;
        }
        if !vertical && self.white >= 42f64.max(self.total * 0.32).max(self.changed * 0.76) {
            return WHITE;
        }
        0
    }

    fn choose(&self, vertical: bool, n: usize) -> u8 {
        let mut chosen = self.reverse(vertical);
        if self.rows as f64 >= 90f64.max(n as f64 * 0.09) {
            chosen |= ROWS;
        }
        if !vertical {
            if self.erased >= 42f64.max(self.vibrant * 0.34) && self.erased <= self.vibrant * 0.84 {
                chosen |= VIBRANT;
            } else if self.thin >= 50. && self.gray {
                chosen |= THIN;
            }
        }
        chosen
    }
}

fn paired_records<'a>(records: &'a [u32], weights: &[f64]) -> Option<&'a [[u32; 2]]> {
    let (rays, tail) = records.as_chunks::<2>();
    (tail.is_empty() && rays.len() == weights.len() && (1..=12000).contains(&rays.len()))
        .then_some(rays)
}

pub fn survey(
    width: usize,
    src: &[u8],
    clean: &[u8],
    direction: &[u8],
    records: &[u32],
    weights: &[f64],
    labels: &mut [u8],
) -> Option<usize> {
    let pair = Pair::read(width, src, clean)?;
    let &[axis @ 0..=1] = direction else {
        return None;
    };
    let rays = paired_records(records, weights)?;
    if rays.len() != labels.len() {
        return None;
    }
    let mut votes = Votes::default();
    for ((dst, &record), &weight) in labels.iter_mut().zip(rays).zip(weights) {
        let ray = Ray::read(pair.art, record, weight)?;
        *dst = votes.observe(ray, &pair.paper[record[0] as usize], axis != 0);
    }
    Some(usize::from(votes.choose(axis != 0, labels.len())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_each_center_span_and_flank_before_reading() {
        let src = [236; 16 * 16 * 4];
        let image = Image::new(16, &src).unwrap();
        let valid = 8 << 8 | 1;
        let middle = 8 * 16 + 8;
        assert!(Ray::read(image, [middle, valid], 1.).is_some());
        assert!(Ray::read(image, [middle, valid | 128], 2.).is_some());
        for record in [
            [256, valid],
            [middle, 2 << 8],
            [middle, valid | 63],
            [8 * 16 + 5, valid],
            [8 * 16 + 10, valid],
            [5 * 16 + 8, valid | 128],
            [10 * 16 + 8, valid | 128],
            [middle, u32::MAX],
        ] {
            assert!(Ray::read(image, record, 1.).is_none());
        }
        for bad in [f64::NAN, f64::INFINITY, 0., -0.1, 2.1] {
            assert!(Ray::read(image, [middle, valid], bad).is_none());
        }
    }
    #[test]
    fn thresholds_apply_to_all_original_samples() {
        let votes = Votes {
            rows: 90,
            total: 100.,
            bright: Strokes {
                mass: 48.,
                width: 240.,
            },
            cores: 50.,
            surrounding: 6700.,
            removed: 47.5,
            tinted: 38.,
            thin: 51.,
            gray: true,
            ..Votes::default()
        };
        assert_eq!(votes.choose(false, 1000), ANCHORS | ROWS | THIN);
        assert_eq!(votes.choose(true, 1001), REVERSE);
        let partial = Votes {
            erased: 42.,
            vibrant: 50.,
            ..votes
        };
        assert_eq!(partial.choose(false, 1001), ANCHORS | VIBRANT);
    }
}
