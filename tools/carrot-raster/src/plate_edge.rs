//! Diamond stock can meet a thin ink stroke. Measure the four rails
//! independently and trace the direction of any crossing pen before
//! covering the narrow white border.
use crate::{diamond::Field, ownership::length, press::Kernel};

struct Pen<'a> {
    directions: &'a [[f64; 2]],
    tone: Vec<f32>,
    width: usize,
}
impl<'a> Pen<'a> {
    fn new(gray: &[u8], w: usize, config: &'a [f64]) -> Option<Self> {
        if config.len() != 51 || config[3..].iter().any(|v| !v.is_finite() || v.abs() > 1.) {
            return None;
        }
        let kernel = Kernel::decode(&config[..3])?;
        let samples = gray.iter().map(|&v| v as f32).collect::<Vec<_>>();
        let mut tone = vec![0.; gray.len()];
        kernel.apply(w, &samples, &mut tone)?;
        Some(Self {
            directions: config[3..].as_chunks::<2>().0,
            tone,
            width: w,
        })
    }
    fn sample(&self, x: f64, y: f64) -> f64 {
        let left = x.floor();
        let top = y.floor();
        let fx = x - left;
        let fy = y - top;
        let i = top as usize * self.width + left as usize;
        let row = |p: usize| {
            let a = f64::from(self.tone[p]);
            a + fx * (f64::from(self.tone[p + 1]) - a)
        };
        (1. - fy) * row(i) + fy * row(i + self.width)
    }
    fn crossed(&self, x: f64, y: f64, dx: f64, dy: f64, width: f64, raw: f64) -> bool {
        let (mut count, mut deep, mut bank) = (0, 0, 0);
        let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
        for t in (0..=10).step_by(2) {
            let cx = x + t as f64 * dx;
            let cy = y + t as f64 * dy;
            let middle = self.sample(cx, cy);
            let lo = self.sample(cx - width * dy, cy + width * dx);
            let hi = self.sample(cx + width * dy, cy - width * dx);
            let contrast = lo.min(hi) - middle;
            if (t == 0 || t == 4) && contrast < 13. {
                return false;
            }
            count += usize::from(contrast > 19.);
            deep += usize::from(t >= 2 && contrast >= 26.);
            bank += usize::from((4..=8).contains(&t) && lo.max(hi) + 5. >= raw);
            if t <= 8 {
                low = low.min(middle);
                high = high.max(middle);
            }
        }
        count >= 5 && deep >= 3 && bank >= 2 && high - low < 60.
    }
    fn keep(&self, field: &Field, x: usize, y: usize, ox: f64, oy: f64) -> bool {
        let i = y * self.width + x;
        if self.tone[i] > 142. || x < 15 || y < 15 || x + 15 >= self.width || y + 15 >= field.height
        {
            return false;
        }
        let raw = f64::from(field.gray[i]);
        let min = 0.45 * length(ox, oy);
        for &[dx, dy] in self.directions {
            if dx * ox + dy * oy < min {
                continue;
            }
            for shift in [-0.95, 0., 0.95] {
                for size in [2.7, 3.7] {
                    if self.crossed(
                        x as f64 - shift * dy,
                        y as f64 + shift * dx,
                        dx,
                        dy,
                        size,
                        raw,
                    ) {
                        return true;
                    }
                }
            }
        }
        false
    }
}

struct Center {
    x: i32,
    y: i32,
    radius: i32,
}

impl Center {
    fn read(words: &[u32; 3], width: usize, height: usize) -> Option<Self> {
        let [x, y, r] = words.map(|v| v as usize);
        if !(16..=128).contains(&r)
            || x < r + 4
            || y < r + 4
            || x + r + 4 > width
            || y + r + 4 > height
        {
            return None;
        }
        Some(Self {
            x: x as i32,
            y: y as i32,
            radius: r as i32,
        })
    }

    fn rail(&self, field: &Field, sx: i32, sy: i32) -> f64 {
        let radius = self.radius as f64;
        let mut spans = Vec::new();
        for k in (0.16 * radius).ceil() as i32..(0.84 * radius).ceil() as i32 {
            let i = (self.y + sy * k) * field.width as i32 + self.x + sx * (self.radius - k);
            let read = |step| f64::from(field.gray[(i + step * sx) as usize]);
            let inner = read(-5);
            let outer = read(6);
            if inner > 49. || outer < inner + 44. {
                continue;
            }
            let half = (inner + outer) / 2.;
            for step in -4..=6 {
                let bright = read(step);
                if bright >= half {
                    let dark = read(step - 1);
                    spans.push(radius + step as f64 - (bright - half) / (bright - dark).max(1.));
                    break;
                }
            }
        }
        if (spans.len() as f64) < 5f64.max(0.17 * radius) {
            return radius;
        }
        spans.sort_unstable_by(f64::total_cmp);
        let n = spans.len() as f64;
        if spans[(0.8 * n) as usize] - spans[(0.2 * n) as usize] > 2.5 {
            return radius;
        }
        spans[spans.len() / 2]
    }

    fn paint(&self, field: &Field, pen: &Pen, data: &mut [u8], preserved: &mut [u8]) {
        let [nw, ne, sw, se] =
            [(-1, -1), (1, -1), (-1, 1), (1, 1)].map(|(sx, sy)| self.rail(field, sx, sy));
        let key = 2.68;
        let reach = (nw.max(ne).max(sw).max(se) + std::f64::consts::SQRT_2 * key).ceil() as i32;
        for dy in (-reach).max(-self.y)..=reach.min(field.height as i32 - 1 - self.y) {
            for dx in (-reach).max(-self.x)..=reach.min(field.width as i32 - 1 - self.x) {
                let u = (dx + dy) as f64;
                let v = (dx - dy) as f64;
                let a = 0f64.max(u - se).max(-u - nw);
                let b = 0f64.max(v - ne).max(-v - sw);
                let dist = a * a + b * b;
                if dist > 2. * key * key {
                    continue;
                }
                let x = (self.x + dx) as usize;
                let y = (self.y + dy) as usize;
                let i = y * field.width + x;
                if dist > 2. * 0.85f64.powi(2) && pen.keep(field, x, y, dx as f64, dy as f64) {
                    preserved[i] = 1;
                } else {
                    data[i] = 1;
                }
            }
        }
    }
}

pub fn backing(
    width: usize,
    gray: &[u8],
    words: &[u32],
    profile: &[f64],
    data: &mut [u8],
    pen: &mut [u8],
) -> Option<usize> {
    if width == 0
        || width > 65535
        || gray.len() > 2_000_000
        || !gray.len().is_multiple_of(width)
        || gray.len() != data.len()
        || gray.len() != pen.len()
    {
        return None;
    }
    let field = Field {
        width,
        height: gray.len() / width,
        gray,
    };
    let (records, extra) = words.as_chunks::<3>();
    if !extra.is_empty() || !(2..=8).contains(&records.len()) {
        return None;
    }
    let plates = records
        .iter()
        .map(|v| Center::read(v, width, field.height))
        .collect::<Option<Vec<_>>>()?;
    let tracer = Pen::new(gray, width, profile)?;
    data.fill(0);
    pen.fill(0);
    for center in plates {
        center.paint(&field, &tracer, data, pen);
    }
    Some(1)
}
