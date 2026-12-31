//! Propagate visible halftone density through the selected lettering.
//! Use f64 running sums but keep both intermediate images at single
//! precision, including the half-pass between rows and columns.
use crate::{components::plane, flow::Size};

fn sweep(input: &[f32], dest: &mut [f32], step: usize, n: usize, r: usize) {
    let mut sum = 0.;
    let window = 2 * r + 1;
    for x in 0..n + 2 * r {
        let pos = x.saturating_sub(r).min(n - 1);
        sum += f64::from(input[pos * step]);
        if x >= 2 * r {
            dest[(x - 2 * r) * step] = (sum / window as f64) as f32;
            sum -= f64::from(input[x.saturating_sub(3 * r) * step]);
        }
    }
}

fn box_pass(size: Size, values: &mut [f32], tmp: &mut [f32], r: usize) {
    let w = size.w;
    for (line, lo) in values.chunks_exact(w).zip(tmp.chunks_exact_mut(w)) {
        sweep(line, lo, 1, w, r);
    }
    for x in 0..w {
        sweep(&tmp[x..], &mut values[x..], w, size.h, r);
    }
}

pub fn average(width: usize, opts: &[u32], values: &mut [f32], tmp: &mut [f32]) -> Option<usize> {
    let size = Size::from_plane(values.len(), width)?;
    let &[r] = opts else {
        return None;
    };
    if tmp.len() != values.len() || r > 64 {
        return None;
    }
    box_pass(size, values, tmp, r as usize);
    Some(1)
}

pub fn density(
    width: usize,
    ink: &[u8],
    data: &[u8],
    level: &[f32],
    distance: &[f32],
    settings: &[f64],
    (out, tmp): (&mut [f32], &mut [f32]),
) -> Option<usize> {
    let size = Size::from_plane(data.len(), width)?;
    let &[radius] = settings else {
        return None;
    };
    let n = size.len();
    if n > 1_048_576
        || !radius.is_finite()
        || [ink.len(), level.len(), distance.len(), out.len(), tmp.len()]
            .iter()
            .any(|&v| v != n)
    {
        return None;
    }
    let mut known = plane(n)?;
    let mut mass = vec![0f32; n];
    for (i, bit) in known.iter_mut().enumerate() {
        *bit = u8::from(ink[i] == 0 && f64::from(distance[i]) > radius + 3.);
    }
    out.fill(0.);
    for pass in 0..=18 {
        if pass != 0 {
            box_pass(size, &mut mass, tmp, 5);
            box_pass(size, out, tmp, 5);
        }
        for (i, &bit) in known.iter().enumerate() {
            if bit != 0 {
                mass[i] = 1.;
                out[i] = ((255. - f64::from(level[i])) / 16.).min(1.) as f32;
            }
        }
    }
    for (i, v) in out.iter_mut().enumerate() {
        let weight = f64::from(mass[i]);
        if data[i] != 0 && weight < 0.002 {
            return Some(0);
        }
        *v = (f64::from(*v) / weight.max(0.002)) as f32;
    }
    Some(1)
}

struct Texture<'a> {
    table: &'a [f32],
    bins: usize,
    a: [f64; 2],
    b: [f64; 2],
}
impl Texture<'_> {
    fn value(&self, x: usize, y: usize) -> f64 {
        let phase = |[dx, dy]: [f64; 2]| {
            let t = self.bins as f64 * (dx * x as f64 + dy * y as f64);
            let base = t.floor();
            (base as isize as usize & (self.bins - 1), t - base)
        };
        let (k, dx) = phase(self.a);
        let (j, dy) = phase(self.b);
        let row = |u: usize| {
            let start = (u & (self.bins - 1)) * self.bins;
            f64::from(self.table[start + j]) * (1. - dy)
                + f64::from(self.table[start + ((j + 1) & (self.bins - 1))]) * dy
        };
        row(k) * (1. - dx) + row(k + 1) * dx
    }
}

pub fn predict(width: usize, table: &[f32], params: &[f64], out: &mut [u8]) -> Option<usize> {
    let size = Size::from_plane(out.len(), width)?;
    let &[ax, ay, bx, by, center, gain] = params else {
        return None;
    };
    if table.len() != 32 * 32
        || params.iter().any(|v| !v.is_finite() || v.abs() > 65536.)
        || table.iter().any(|&v| !(0.0..=255.0).contains(&v))
    {
        return None;
    }
    let screen = Texture {
        table,
        bins: 32,
        a: [ax, ay],
        b: [bx, by],
    };
    for (y, row) in out.chunks_exact_mut(size.w).enumerate() {
        for (x, v) in row.iter_mut().enumerate() {
            *v = (center + (screen.value(x, y) - center) * gain)
                .round()
                .clamp(0., 255.) as u8;
        }
    }
    Some(1)
}

// Fitted samples hold the scanner's original f32 tone. A held-out pixel
// must never contribute to either the trimmed training set or the table.
struct SoundGrid<'a> {
    width: usize,
    pixels: &'a [u8],
    points: &'a [u32],
}

impl SoundGrid<'_> {
    fn center(&self) -> Option<f64> {
        let mut sum = 0u64;
        let mut n = 0usize;
        for (j, &p) in self.points.iter().enumerate() {
            let level = self.pixels.get(p as usize)?;
            if j % 5 != 0 {
                sum += *level as u64;
                n += 1;
            }
        }
        (n > 0).then(|| sum as f64 / n as f64)
    }
    fn project(&self, grid: &Texture<'_>, sums: &mut [f32], counts: &mut [u32]) {
        for (j, &p) in self.points.iter().enumerate() {
            if j % 5 == 0 {
                continue;
            }
            let p = p as usize;
            let k = grid.bin(p % self.width, p / self.width);
            counts[k] += 1;
            sums[k] += self.pixels[p] as f32;
        }
    }
    fn validate_fit(&self, grid: &Texture<'_>, smooth: bool, center: f64) -> [f64; 3] {
        let (mut first, mut second, mut both, mut error) = (0., 0., 0., 0.);
        for &p in self.points.iter().step_by(5) {
            let p = p as usize;
            let (x, y) = (p % self.width, p / self.width);
            let tone = if smooth {
                grid.value(x, y)
            } else {
                grid.table[grid.bin(x, y)] as f64
            };
            let u = self.pixels[p] as f64 - center;
            let v = tone - center;
            first += u * u;
            second += v * v;
            both += u * v;
            error += (u - v).abs();
        }
        let gain = (first / second.max(1.)).sqrt().min(1.2);
        let correlation = both / (first * second).max(1.).sqrt();
        [
            gain,
            correlation,
            error / self.points.len().div_ceil(5) as f64,
        ]
    }
}

impl Texture<'_> {
    fn bin(&self, x: usize, y: usize) -> usize {
        let slot = |[u, v]: [f64; 2]| {
            let p = (u * x as f64 + v * y as f64) * self.bins as f64;
            // Math.round takes ties toward positive infinity.
            let base = p.floor();
            let nearest = base as i64 + i64::from(p - base >= 0.5);
            nearest as usize & (self.bins - 1)
        };
        slot(self.a) * self.bins + slot(self.b)
    }
}

// V8 supplies the nine possible squared-distance weights. Preserve its
// row-major accumulation and the single rounding into the shade table.
struct Palette<'a> {
    bins: usize,
    sums: &'a [f32],
    counts: &'a [u32],
    weights: &'a [f64],
    center: f64,
}

impl Palette<'_> {
    fn shade(&self, i: usize) -> f32 {
        if self.counts[i] != 0 {
            return (self.sums[i] as f64 / self.counts[i] as f64) as f32;
        }
        let mask = self.bins - 1;
        let mut sum = 0.;
        let mut mass = 0.;
        for dy in -2isize..=2 {
            let row = ((i / self.bins).wrapping_add_signed(dy) & mask) * self.bins;
            for dx in -2isize..=2 {
                let k = row + (i.wrapping_add_signed(dx) & mask);
                if self.counts[k] == 0 {
                    continue;
                }
                let weight = self.weights[(dx * dx + dy * dy) as usize];
                mass += weight;
                sum += weight * self.sums[k] as f64 / self.counts[k] as f64;
            }
        }
        (if mass == 0. { self.center } else { sum / mass }) as f32
    }
}

pub fn screen_fit(
    width: usize,
    pixels: &[u8],
    points: &[u32],
    params: &[f64],
    tones: &mut [f32],
    result: &mut [f64],
) -> Option<usize> {
    use crate::screen_lattice::Spectrum;
    Size::from_plane(pixels.len(), width)?;
    if !(100..=1_048_576).contains(&points.len())
        || params.len() != 14
        || result.len() != 8
        || !params.iter().all(|v| v.is_finite())
        || params[5..].iter().any(|v| !(0.0..=1.).contains(v))
    {
        return None;
    }
    let bins = match tones.len() {
        64 => 8,
        256 => 16,
        1024 => 32,
        _ => return None,
    };
    let data = SoundGrid {
        width,
        pixels,
        points,
    };
    let center = data.center()?;
    let spectrum = Spectrum::training(width, pixels, points, center);
    let a = spectrum.refine([params[0], params[1]])?;
    let b = spectrum.refine([params[2], params[3]])?;
    let mut sums = vec![0.; tones.len()];
    let mut counts = vec![0; tones.len()];
    data.project(
        &Texture {
            bins,
            table: &[],
            a,
            b,
        },
        &mut sums,
        &mut counts,
    );
    let shades = Palette {
        bins,
        sums: &sums,
        counts: &counts,
        weights: &params[5..],
        center,
    };
    for (i, entry) in tones.iter_mut().enumerate() {
        *entry = shades.shade(i);
    }
    let fit = Texture {
        bins,
        table: tones,
        a,
        b,
    };
    let [gain, correlation, error] = data.validate_fit(&fit, params[4] != 0., center);
    result.copy_from_slice(&[a[0], a[1], b[0], b[1], center, gain, correlation, error]);
    Some(1)
}
