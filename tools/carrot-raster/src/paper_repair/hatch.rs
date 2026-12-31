//! Follow the visible ends of oblique printing across a missing glyph.
//! The host supplies its trigonometric direction and Gaussian weights so
//! neither the system math library nor a rounded lookup changes a pixel.
use crate::{Rect, components::plane, rgba::Image, white_paper::Region};

const DELTAS: usize = 29;

struct Kernel<'a> {
    dx: f64,
    dy: f64,
    // Near and far levels, grain and stock. The latter two weights are
    // symmetric in the offset from the first visible sample.
    weights: &'a [[f64; 4]; DELTAS],
}

impl<'a> Kernel<'a> {
    fn read(params: &'a [f64]) -> Option<Self> {
        let &[dx, dy, ref tail @ ..] = params else {
            return None;
        };
        let (table, rest) = tail.as_chunks::<4>();
        if !(0.99999..=1.00001).contains(&(dx * dx + dy * dy))
            || !rest.is_empty()
            || !tail.iter().all(|w| (0.0..=1.0).contains(w))
        {
            return None;
        }
        Some(Self {
            dx,
            dy,
            weights: table.try_into().ok()?,
        })
    }
}

#[derive(Default)]
struct Mean {
    sum: f64,
    mass: f64,
}

impl Mean {
    fn add(&mut self, level: f64, weight: f64) {
        self.sum += weight * level;
        self.mass += weight;
    }

    fn above(self, minimum: f64) -> Option<f64> {
        (self.mass > minimum).then(|| self.sum / self.mass)
    }
}

struct Bank {
    first: usize,
    level: f64,
    grain: f64,
    slope: f64,
}

impl Bank {
    fn blend(&self, other: &Self) -> f64 {
        let gap = (self.first + other.first) as f64;
        let t = self.first as f64 / gap;
        let gradient = (other.level - self.level) / gap;
        let sign = gradient.signum();
        let limit = |slope: f64| sign * (3.0 * gradient.abs()).min((slope * sign).max(0.0));
        let eased = t * t * (3.0 - 2.0 * t);
        (1.0 - eased) * self.level
            + eased * other.level
            + t * (1.0 - t) * gap * ((1.0 - t) * limit(self.slope) - t * limit(-other.slope))
            + 0.65 * ((1.0 - t) * self.grain + t * other.grain)
    }
}

#[inline]
fn cubic(a: f64, b: f64, c: f64, d: f64, x: f64) -> f64 {
    b + 0.5 * x * (c - a + x * (2.0 * a - 5.0 * b + 4.0 * c - d + x * (3.0 * (b - c) + d - a)))
}

#[inline]
fn coverage(mask: &[u8], i: usize, w: usize, x: f64, y: f64) -> f64 {
    let row = |p| (1.0 - x) * f64::from(mask[p]) + x * f64::from(mask[p + 1]);
    (1.0 - y) * row(i) + y * row(i + w)
}

struct Hatch<'a> {
    w: usize,
    h: usize,
    gray: &'a [u8],
    clean: &'a [u8],
    obstacles: Option<&'a [u8]>,
    kernel: Kernel<'a>,
}

impl Hatch<'_> {
    #[inline]
    fn tone(&self, i: usize, x: f64, y: f64) -> f64 {
        let row = |p: usize| {
            let v = &self.gray[p - 1..p + 3];
            cubic(
                f64::from(v[0]),
                f64::from(v[1]),
                f64::from(v[2]),
                f64::from(v[3]),
                x,
            )
        };
        cubic(
            row(i - self.w),
            row(i),
            row(i + self.w),
            row(i + 2 * self.w),
            y,
        )
        .clamp(0., 255.)
    }

    fn bank(&self, x: f64, y: f64, dx: f64, dy: f64) -> Option<Bank> {
        let (mut near, mut far) = (Mean::default(), Mean::default());
        let (mut grain, mut stock) = (Mean::default(), Mean::default());
        let mut first = 0;
        let mut blocked = 0;
        for distance in 1usize..=110 {
            let px = x + distance as f64 * dx;
            let py = y + distance as f64 * dy;
            // A cast to usize floors a non-negative coordinate. Negative
            // values saturate to zero and fail the one-pixel inset.
            let left = px as usize;
            let top = py as usize;
            if left < 1 || top < 1 || left + 2 >= self.w || top + 2 >= self.h {
                break;
            }
            let i = top * self.w + left;
            let fx = px - left as f64;
            let fy = py - top as f64;
            if let Some(risk) = self.obstacles
                && coverage(risk, i, self.w, fx, fy) > 0.72
            {
                blocked += 1;
                if blocked >= 4 {
                    break;
                }
            }
            if coverage(self.clean, i, self.w, fx, fy) <= 0.96 {
                continue;
            }
            if first == 0 {
                first = distance;
            }
            let delta = distance - first;
            if delta >= DELTAS {
                break;
            }
            let value = self.tone(i, fx, fy);
            let offsets = &self.kernel.weights[delta.abs_diff(first.min(18))];
            let weights = &self.kernel.weights[delta];
            near.add(value, weights[0]);
            far.add(value, weights[1]);
            grain.add(value, offsets[2]);
            stock.add(value, offsets[3]);
        }
        let level = near.above(1.1)?;
        let background = stock.above(0.0).unwrap_or(level);
        let variation = grain.above(0.7).unwrap_or(background) - background;
        let slope = (level - far.above(1.5).unwrap_or(level)) / 5.5;
        Some(Bank {
            first,
            level,
            grain: variation.clamp(-23.0, 23.0),
            slope: slope.clamp(-4.5, 4.5),
        })
    }

    fn level(&self, x: usize, y: usize) -> Option<u8> {
        let (dx, dy) = (self.kernel.dx, self.kernel.dy);
        let left = self.bank(x as f64, y as f64, -dx, -dy);
        let right = self.bank(x as f64, y as f64, dx, dy);
        let estimate = match (left, right) {
            (Some(a), Some(b)) => a.blend(&b),
            (Some(end), None) | (None, Some(end)) => end.level + 0.65 * end.grain,
            (None, None) => return None,
        };
        // Saturating conversion also clips estimates outside the byte range.
        Some(estimate.round() as u8)
    }
}

/// Restore a selected brush on a private copy of the source crop. Preserve
/// the prediction if a frame or a solid stroke hides both ends of a line.
pub fn brush(
    width: usize,
    planes: (&[u8], &[u8], &[u8]),
    selected: &[u8],
    rect: &[u32],
    params: &[f64],
    decoded: &[u8],
    out: &mut [u8],
) -> Option<usize> {
    let (gray, clean, obstacle) = planes;
    let area = Rect::read(rect)?;
    let img = Image::new(width, decoded)?;
    let n = area.pixels()?;
    if rect.len() != 4
        || !area.inside(width, img.height)
        || n > 1_000_000
        || [gray.len(), clean.len(), obstacle.len(), selected.len()] != [n; 4]
        || out.len() != decoded.len()
    {
        return None;
    }
    let sampler = Hatch {
        w: area.w,
        h: area.h,
        gray,
        clean,
        obstacles: Some(obstacle),
        kernel: Kernel::read(params)?,
    };
    for (i, &mark) in selected.iter().enumerate() {
        if mark != 0 {
            let p = area.index(i, width);
            let color = &mut out[4 * p..4 * p + 3];
            if let Some(v) = sampler.level(i % area.w, i / area.w) {
                color.fill(v);
            } else {
                color.copy_from_slice(&img.pixels[p][..3]);
            }
        }
    }
    Some(1)
}

struct Gaps<'a> {
    core: &'a [u8],
    frame: Rect,
    center: Rect,
    constraint: Region<'a>,
    text: [f64; 4],
    radius: usize,
}

impl Gaps<'_> {
    fn between(&self, i: usize, distance: f32) -> bool {
        if self.core[i] != 0 || distance > (2 * self.radius) as f32 {
            return false;
        }
        let w = self.frame.w;
        let x = self.frame.x + i % w;
        let y = self.frame.y + i / w;
        let [left, top, right, bottom] = self.text;
        if !self.center.contains(x, y, 0)
            || !self.constraint.contains(x, y)
            || x as f64 + 0.5 < left
            || y as f64 + 0.5 < top
            || x as f64 + 0.5 >= right
            || y as f64 + 0.5 >= bottom
        {
            return false;
        }
        let above = (1..=(i / w).min(4 * self.radius)).find(|&k| self.core[i - k * w] != 0);
        let Some(gap) = above else { return false };
        let end = (5 * self.radius - gap)
            .min(4 * self.radius)
            .min(self.frame.h - 1 - i / w);
        (1..=end).any(|k| self.core[i + k * w] != 0)
    }
}

/// Recover the knockout between glyphs only if the original owner's
/// window and the registered text box both support the bridge. As on the
/// host, a status of zero discards the whole scratch patch.
pub fn dialogue(
    width: usize,
    planes: (&[u8], &[f32], &[f32]),
    masks: (&[u8], &[u8], &[u8]),
    plan: &[u32],
    params: &[f64],
    allowed: &mut [u8],
    pixels: &mut [u8],
) -> Option<usize> {
    let (gray, distance, energy) = planes;
    let (core, constraint, balloon) = masks;
    let (&radius, words) = plan.split_first()?;
    if words.len() != 16 || !(1..=128).contains(&radius) {
        return None;
    }
    let frame = Rect::read(words)?;
    let n = frame.pixels()?;
    if frame.w != width
        || !frame.inside(65535, 65535)
        || n > 1_000_000
        || [
            gray.len(),
            distance.len(),
            energy.len(),
            core.len(),
            allowed.len(),
        ] != [n; 5]
        || pixels.len() != 3 * n
    {
        return None;
    }
    let (text, weights) = params.split_first_chunk::<4>()?;
    if !text.iter().all(|x| x.is_finite()) {
        return None;
    }
    let kernel = Kernel::read(weights)?;
    let gaps = Gaps {
        core,
        frame,
        center: Rect::read(&words[4..])?,
        constraint: Region::read(65535, 65535, constraint, &words[8..])?,
        text: *text,
        radius: radius as usize,
    };
    let balloon = Region::read(65535, 65535, balloon, &words[12..])?;
    let mut clean = plane(n)?;
    let mut bridges = plane(n)?;
    let margin = radius as f32;
    for i in 0..n {
        let bridge = gaps.between(i, distance[i]);
        bridges[i] = u8::from(bridge);
        clean[i] = u8::from(
            !bridge
                && distance[i] > margin + 1.
                && !(distance[i] <= margin + 4. && gray[i] >= 220 && energy[i] <= 19.),
        );
    }
    let sampler = Hatch {
        w: frame.w,
        h: frame.h,
        gray,
        clean: &clean,
        obstacles: None,
        kernel,
    };
    let (mut extra, mut changed) = (0, 0);
    pixels.fill(0);
    for i in 0..n {
        if allowed[i] == 0 && bridges[i] == 0 {
            continue;
        }
        let (x, y) = (i % width, i / width);
        if !balloon.contains(frame.x + x, frame.y + y) {
            return Some(0);
        }
        let Some(level) = sampler.level(x, y) else {
            return Some(0);
        };
        if allowed[i] == 0 {
            if gray[i] < 218 || level > gray[i] - 8 {
                continue;
            }
            extra += 1;
        }
        allowed[i] = 1;
        pixels[3 * i..3 * i + 3].fill(level);
        changed += 1;
    }
    Some(usize::from(extra as f64 <= changed as f64 * 0.035))
}
