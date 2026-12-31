//! Transfer the position-dependent colour of lettering and the two
//! flanking strokes from a set of measured edge samples.
use crate::rgba::{Pixel, Rgb, spread};

fn unpack(v: f64) -> Option<Rgb> {
    if !(0.0..=16777215.).contains(&v) || v.fract() != 0. {
        return None;
    }
    let [_, r, g, b] = (v as u32).to_be_bytes();
    Some([r, g, b])
}

struct Ray {
    x: f64,
    y: f64,
    weight: f64,
    ink: Pixel,
    rim: [u16; 3],
}

impl Ray {
    fn read(&[x, y, weight, color, flank, opposite]: &[f64; 6]) -> Option<Self> {
        if !x.is_finite() || !y.is_finite() || !weight.is_finite() || weight < 0. {
            return None;
        }
        let [r, g, b] = unpack(color)?;
        let a = unpack(flank)?;
        let z = unpack(opposite)?;
        let rim = std::array::from_fn(|i| u16::from(a[i]) + u16::from(z[i]));
        Some(Self {
            x,
            y,
            weight,
            ink: [r, g, b, 255],
            rim,
        })
    }
    #[inline]
    fn distance(&self, x: f64, y: f64, radius: f64) -> f64 {
        let dx = self.x - x;
        let dy = self.y - y;
        (dx * dx + dy * dy) / radius
    }

    fn strongest(rays: &[Self], x: f64, y: f64, radius: f64) -> Rgb {
        let mut best = 0.;
        let mut dominant = [0; 3];
        for ray in rays {
            let f = 1. + ray.distance(x, y, radius) * 0.47;
            let weight = ray.weight / (f * f);
            if weight > best {
                best = weight;
                dominant.copy_from_slice(&ray.ink[..3]);
            }
        }
        dominant
    }
}

fn sample(rays: &[Ray], x: f64, y: f64, radius: f64) -> [u8; 6] {
    let dominant = Ray::strongest(rays, x, y, radius);
    let mut sum = 0.;
    let mut total = [0.; 6];
    for ray in rays {
        let f = 1. + ray.distance(x, y, radius) * 0.55;
        let affinity = if spread(&ray.ink, dominant) > 75 {
            0.01
        } else {
            1.
        };
        let weight = (ray.weight * affinity) / (f * f);
        sum += weight;
        for k in 0..3 {
            total[k] += weight * f64::from(ray.ink[k]);
            total[k + 3] += weight * 0.5 * f64::from(ray.rim[k]);
        }
    }
    total.map(|v| (v / sum).round() as u8)
}

pub fn field(nx: usize, values: &[f64], plan: &[f64], out: &mut [u8]) -> Option<usize> {
    let &[left, top, w, h, unit] = plan else {
        return None;
    };
    let (rows, extra) = values.as_chunks::<6>();
    if rows.is_empty()
        || rows.len() > 32768
        || !extra.is_empty()
        || !plan.iter().all(|v| v.is_finite())
        || w <= 0.
        || h <= 0.
        || unit < 5.
    {
        return None;
    }
    let ny = (h / unit).ceil() as usize;
    if nx == 0
        || nx > 37
        || ny == 0
        || ny > 37
        || nx != (w / unit).ceil() as usize
        || out.len() != 6 * (nx + 1) * (ny + 1)
    {
        return None;
    }
    let rays: Vec<_> = rows.iter().map(Ray::read).collect::<Option<_>>()?;
    for (i, cell) in out.as_chunks_mut::<6>().0.iter_mut().enumerate() {
        let x = left + w * (i % (nx + 1)) as f64 / nx as f64;
        let y = top + h * (i / (nx + 1)) as f64 / ny as f64;
        *cell = sample(&rays, x, y, unit * unit);
    }
    Some(1)
}
