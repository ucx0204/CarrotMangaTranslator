//! Subpixel stroke measurements used to select a lettering hand. Both
//! directional scans retain the source order and confidence of each ray.
use crate::{
    letter_edges::{Stroke, printed_strokes},
    rgba::{Histogram, Image, Rgb, percentile, spread},
};

const MAX_SAMPLES: usize = 1800;

struct Ray {
    center: usize,
    span: usize,
    step: usize,
    ink: Rgb,
    paper: Rgb,
    mass: u32,
}

struct Edge {
    slope: f64,
    jitter: f64,
    paired: bool,
}

impl Ray {
    fn read(img: Image, &[x, y, span, step, color, flank, weight]: &[f64; 7]) -> Option<Self> {
        let integer = |v: f64, max: usize| {
            (v >= 0. && v <= max as f64 && v.fract() == 0.).then_some(v as usize)
        };
        let rgb = |v: f64| -> Option<Rgb> {
            let [_, r, g, b] = (integer(v, 0xff_ffff)? as u32).to_be_bytes();
            Some([r, g, b])
        };
        if (step != 1. && step != img.width as f64) || span < 1. || !(0. ..=64.).contains(&weight) {
            return None;
        }
        Some(Self {
            center: integer(y, img.height - 1)? * img.width + integer(x, img.width - 1)?,
            span: integer(span, img.width.max(img.height))?,
            step: step as usize,
            ink: rgb(color)?,
            paper: rgb(flank)?,
            mass: (weight * 240.).round() as u32,
        })
    }

    fn from_stroke(img: Image, stroke: &Stroke) -> Self {
        let center = stroke.center as usize;
        let span = usize::from(stroke.span);
        let step = if stroke.vertical { img.width } else { 1 };
        let rgb = |i: usize| {
            let [r, g, b, _] = img.pixels[i];
            [r, g, b]
        };
        Self {
            center,
            span,
            step,
            ink: rgb(center),
            paper: rgb(center - (span / 2 + 2) * step),
            mass: (stroke.weight * 240.).round() as u32,
        }
    }

    // Walk toward the nearer crossing, retaining both distances to
    // interpolate the step between the last inside and first outside pixel.
    fn cross(&self, img: Image, at: usize, across: isize) -> Option<f64> {
        let difference = |i: usize| {
            let p = &img.pixels[i];
            i16::from(spread(p, self.ink)) - i16::from(spread(p, self.paper))
        };
        let mut last = difference(at);
        let positive = last > 0;
        let direction = if positive { -across } else { across };
        for d in 1..=10 {
            let v = difference(at.wrapping_add_signed(d * direction));
            if (v > 0) != positive {
                let t = d as f64 - f64::from(v) / f64::from(v - last);
                return Some(if positive { -t } else { t });
            }
            last = v;
        }
        None
    }

    fn paired(&self, img: Image, i: usize, across: isize) -> bool {
        let mut first = 0;
        let mut length = 0;
        for j in 2..=self.span.clamp(10, 11) {
            // At exactly ten pixels from an edge the eleventh tap can be
            // past the buffer. Packed RGB in the host reads zero there.
            let k = i.wrapping_add_signed(across * j as isize);
            let p = img.pixels.get(k).unwrap_or(&[0; 4]);
            if spread(p, self.ink) > 60 {
                if first != 0 {
                    break;
                }
                continue;
            }
            if first == 0 {
                first = j;
            }
            length += 1;
        }
        first <= 9 && length >= 3
    }

    fn side<const FULL: bool>(&self, img: Image, sign: isize) -> Option<Edge> {
        let i = if sign > 0 {
            self.center.checked_add(self.span.div_ceil(2) * self.step)?
        } else {
            self.center.checked_sub((self.span / 2) * self.step)?
        };
        let (x, y) = (i % img.width, i / img.width);
        if x < 10 || y < 10 || x + 10 >= img.width || y + 10 >= img.height {
            return None;
        }
        let across = self.step as isize * sign;
        let along = if self.step == 1 { img.width } else { 1 };
        let mid = self.cross(img, i, across)?;
        let left = self.cross(img, i - 5 * along, across)?;
        let right = self.cross(img, i + 5 * along, across)?;
        let slope = (right - left) * sign as f64 / 10.;
        if slope.abs() >= 1.25 || (mid - (left + right) * 0.5).abs() >= 4. {
            return None;
        }
        let l = self.cross(img, i - 2 * along, across)?;
        let r = self.cross(img, i + 2 * along, across)?;
        Some(Edge {
            slope,
            jitter: (mid - (l + r) * 0.5).abs(),
            paired: FULL && self.paired(img, i, across),
        })
    }
}

type Angles = [u32; 111];

fn dominant(angles: &Angles) -> [f64; 2] {
    let (mut peak, mut highest, mut total) = (0, 0., 0u32);
    for (i, &n) in angles.iter().enumerate() {
        total += n;
        let mut smoothed = 0.;
        for d in -12isize..=12 {
            if let Some(&count) = angles.get(i.wrapping_add_signed(d)) {
                smoothed += f64::from(count) * (1. - (d as f64 / 12.).abs());
            }
        }
        if smoothed > highest {
            peak = i;
            highest = smoothed;
        }
    }
    [peak as f64 - 55., highest / f64::from(total.max(1))]
}

struct Votes {
    width: Histogram,
    taper: Histogram,
    angles: [Angles; 2],
    total: u32,
    rough: u32,
    paired: u32,
    steep: u32,
}

impl Votes {
    fn new() -> Self {
        Self {
            width: [0; 256],
            taper: [0; 256],
            angles: [[0; 111]; 2],
            total: 0,
            rough: 0,
            paired: 0,
            steep: 0,
        }
    }

    fn record<const FULL: bool>(&mut self, img: Image, ray: Ray) -> Option<bool> {
        let sides = [ray.side::<FULL>(img, -1), ray.side::<FULL>(img, 1)];
        let mass = ray.mass;
        self.total += mass;
        for edge in sides.iter().flatten() {
            if edge.jitter > 0.52 {
                self.rough += mass;
            }
            if FULL {
                let degrees = edge.slope.atan() * 180. / std::f64::consts::PI;
                // A half-degree tie is host math. Defer that instance so a
                // last-bit difference in atan can never change a vote.
                if (degrees.fract().abs() - 0.5).abs() < 1e-10 {
                    return None;
                }
                let angle = degrees.round() as i32;
                let index = if ray.step == 1 {
                    55 - angle
                } else {
                    55 + angle
                };
                self.angles[usize::from(ray.step == 1)][index as usize] += mass;
                if edge.paired {
                    self.paired += mass;
                }
                if angle.abs() >= 21 {
                    self.steep += mass;
                }
            }
        }
        let [Some(left), Some(right)] = sides else {
            return Some(false);
        };
        let slope = (left.slope + right.slope) * 0.5;
        let scale = 1. + slope * slope;
        let spread = (left.slope - right.slope).abs() / scale;
        if spread <= 0.72 {
            let actual = ray.span as f64 / scale.sqrt();
            self.taper[(spread * 255.).round() as usize] += mass;
            self.width[actual.round().min(255.) as usize] += mass;
        }
        Some(left.paired && right.paired)
    }

    fn fraction(&self, n: u32) -> f64 {
        f64::from(n) * 0.5 / f64::from(self.total)
    }
    fn width(&self) -> f64 {
        f64::from(percentile(&self.width, 0.5))
    }
    fn spread(&self, q: f64) -> f64 {
        f64::from(percentile(&self.taper, q)) / 255.
    }
}

/// The caller keeps each original ray object. A byte flag links paired
/// rays to the input order without round-tripping the full palette.
pub fn measure(
    width: usize,
    src: &[u8],
    samples: &[f64],
    outlined: &mut [u8],
    out: &mut [f64],
) -> Option<usize> {
    let img = Image::new(width, src)?;
    let (rays, extra) = samples.as_chunks::<7>();
    if !extra.is_empty()
        || rays.len() > MAX_SAMPLES
        || outlined.len() != rays.len()
        || out.len() != 10
    {
        return None;
    }
    let mut votes = Votes::new();
    for (row, bit) in rays.iter().zip(outlined) {
        *bit = u8::from(votes.record::<true>(img, Ray::read(img, row)?)?);
    }
    if votes.total == 0 {
        return None;
    }
    out[..2].copy_from_slice(&dominant(&votes.angles[0]));
    out[2..4].copy_from_slice(&dominant(&votes.angles[1]));
    out[4..].copy_from_slice(&[
        votes.width(),
        votes.spread(0.5),
        votes.spread(0.85),
        votes.fraction(votes.rough),
        votes.fraction(votes.paired),
        votes.fraction(votes.steep),
    ]);
    Some(1)
}

// A consistent inner shadow on both axes distinguishes printed relief
// from a directional scene gradient. Include even the unsampled strokes.
fn rim(img: Image, strokes: &[Stroke]) -> f64 {
    let mut axes = [[0i32; 2]; 2];
    for stroke in strokes {
        let span = usize::from(stroke.span);
        if !(10..=56).contains(&span) {
            continue;
        }
        let step = if stroke.vertical { img.width } else { 1 };
        let i = stroke.center as usize;
        let d = ((span - 1) as f64 * 0.41).round() as usize;
        let left = img.pixels[i - step * (d + 1 - span % 2)][1];
        let right = img.pixels[i + d * step][1];
        if left.max(right).saturating_sub(img.pixels[i][1]) > 25 {
            continue;
        }
        let [n, delta] = &mut axes[usize::from(stroke.vertical)];
        *n += 1;
        *delta +=
            i32::from(left.saturating_sub(right) > 11) - i32::from(right.saturating_sub(left) > 11);
    }
    let [a, b] = axes.map(|[n, delta]| {
        if n < 60 {
            0.
        } else {
            f64::from(delta) / f64::from(n)
        }
    });
    if a.min(b) > 0.14 {
        (a.min(b) * 1.21).min(0.48)
    } else {
        0.
    }
}

pub fn printed(width: usize, src: &[u8], mask: &[u8], out: &mut [f64]) -> Option<usize> {
    let img = Image::new(width, src)?;
    if mask.len() != img.pixels.len() || out.len() != 2 {
        return None;
    }
    let Some(strokes) = printed_strokes(img, mask) else {
        return Some(0);
    };
    if strokes.len() < 96 {
        return Some(0);
    }
    let step = strokes.len().div_ceil(MAX_SAMPLES);
    let mut votes = Votes::new();
    for stroke in strokes.iter().step_by(step) {
        votes.record::<false>(img, Ray::from_stroke(img, stroke))?;
    }
    if votes.fraction(votes.rough) >= 0.074 || votes.spread(0.85) >= 0.56 {
        return Some(0);
    }
    out.copy_from_slice(&[votes.width(), rim(img, &strokes)]);
    Some(1)
}
