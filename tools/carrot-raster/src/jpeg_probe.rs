//! Reproduce 8x8 dialogue samples on candidate JPEG quantization grids.
//! The host provides the exact forward cosine and integer inverse tables used
//! by the portable probe. Preserve the inner product order and rounding.
type Block = [f64; 64];
type Quant = [u8; 64];

struct Transform<'a> {
    basis: &'a Block,
    integer: &'a Block,
}
impl<'a> Transform<'a> {
    fn read(rows: &'a [f64]) -> Option<Self> {
        let [basis, integer] = rows.as_chunks::<64>().0 else {
            return None;
        };
        if rows.len() != 128 || rows.iter().any(|v| !v.is_finite()) {
            return None;
        }
        Some(Self { basis, integer })
    }
}

#[inline]
fn nearest(v: f64) -> f64 {
    let floor = v.floor();
    if v - floor >= 0.5 { floor + 1. } else { floor }
}

fn pass<const SCALE: u32>(src: &Block, m: &Block) -> Block {
    let mut out = [0.; 64];
    for r in 0..8 {
        for k in 0..8 {
            let start = 8 * k;
            let a = src[r] * m[start]
                + src[r + 8] * m[start + 1]
                + src[r + 16] * m[start + 2]
                + src[r + 24] * m[start + 3]
                + src[r + 32] * m[start + 4]
                + src[r + 40] * m[start + 5]
                + src[r + 48] * m[start + 6]
                + src[r + 56] * m[start + 7];
            let v = a / f64::from(SCALE);
            out[8 * r + k] = if SCALE == 2048 { nearest(v) } else { v };
        }
    }
    out
}

struct Codec<'a> {
    transform: &'a Transform<'a>,
    quant: &'a Quant,
}

impl Codec<'_> {
    fn forward(&self, input: &Block) -> Block {
        let basis = self.transform.basis;
        pass::<1>(&pass::<1>(input, basis), basis)
    }

    fn decode(&self, coefficients: &Block) -> Block {
        let inverse = self.transform.integer;
        pass::<262144>(&pass::<2048>(coefficients, inverse), inverse)
    }

    fn quantize(&self, d: &Block) -> Block {
        let mut q = self.forward(d);
        for (v, &step) in q.iter_mut().zip(self.quant) {
            let scale = f64::from(step);
            *v = nearest(*v / scale) * scale;
        }
        q
    }

    fn fit(&self, measured: &Block, level: f64, refine: bool) -> Option<Block> {
        let mut d = measured.map(|v| match v {
            127. => v + level,
            -128. => v - level,
            _ => v,
        });
        d = self.decode(&self.quantize(&d));
        for (x, &m) in d.iter_mut().zip(measured) {
            *x = match m {
                127. => x.max(127.),
                -128. => x.min(-128.),
                _ => m,
            };
        }
        let mut coefficients = self.quantize(&d);
        for n in 0..=8 {
            d = self.decode(&coefficients);
            let mut error = 0.;
            let mut diff = [0.; 64];
            for i in 0..64 {
                diff[i] = measured[i] - nearest(d[i]).clamp(-128., 127.);
                error += diff[i] * diff[i];
            }
            if error == 0. {
                return Some(d);
            }
            if !refine || n >= 8 || error > 512. {
                return None;
            }
            let temp = self.forward(&diff);
            let relative = |i: usize| temp[i].abs() / f64::from(self.quant[i]);
            let mut best = 0;
            for i in 1..64 {
                if relative(i) > relative(best) {
                    best = i;
                }
            }
            let step = f64::from(self.quant[best]);
            if temp[best].abs() < 0.2 * step {
                return None;
            }
            coefficients[best] += temp[best].signum() * step;
        }
        None
    }

    fn recover(&self, measured: &Block, mode: usize) -> Option<Block> {
        let step = f64::from(self.quant[0]);
        let levels: &[f64] = match mode {
            1 => &[(step / 2.).min(5.), step.min(10.), 2.],
            2 | 5 => &[step / 2., 0., step],
            3 => &[0., 2.],
            4 => &[0.],
            _ => return None,
        };
        for &level in levels {
            if let Some(d) = self.fit(measured, level, matches!(mode, 2 | 5)) {
                return Some(d);
            }
        }
        None
    }

    fn estimate(&self, d: &Block, weights: &Block, fine: bool) -> Block {
        let basis = self.transform.basis;
        let transpose = std::array::from_fn(|i| basis[(i & 7) * 8 + (i >> 3)]);
        let weigh = |input: &Block| {
            let mut spectrum = self.forward(input);
            for (v, &weight) in spectrum.iter_mut().zip(weights) {
                *v *= weight;
            }
            pass::<1>(&pass::<1>(&spectrum, &transpose), &transpose)
        };
        let mut mass = [0.; 64];
        let mut level = [0.; 64];
        let min = if fine { 92. } else { 72. };
        for i in 0..64 {
            if d[i] >= min {
                mass[i] = 1.;
                level[i] = 127. - d[i];
            }
        }
        let mass = weigh(&mass);
        let mut level = weigh(&level);
        for (v, m) in level.iter_mut().zip(mass) {
            *v /= m.max(0.09);
        }
        level
    }
}

fn table(luminance: &Quant, q: usize) -> Quant {
    let scale = if q < 50 { 5000 / q } else { 200 - 2 * q };
    luminance.map(|v| ((v as usize * scale + 50) / 100).min(255) as u8)
}

pub fn select(
    start: usize,
    tables: &[f64],
    samples: &[f64],
    luminance: &[u8],
    quant: &mut [u8],
) -> Option<usize> {
    let transform = Transform::read(tables)?;
    let base: &Quant = luminance.try_into().ok()?;
    if !matches!(start, 20 | 61)
        || base.iter().any(|&v| v < 7)
        || quant.len() != 64
        || samples.len() != 64 * 6
        || samples.iter().any(|v| !v.is_finite())
    {
        return None;
    }
    for q in start..=96 {
        let grid = table(base, q);
        let codec = Codec {
            transform: &transform,
            quant: &grid,
        };
        let mut misses = 0;
        let level = (f64::from(grid[0]) / 2.).min(5.);
        for cell in samples.as_chunks::<64>().0 {
            if codec.fit(cell, level, start == 61).is_none() {
                misses += 1;
                if misses > 2 {
                    break;
                }
            }
        }
        if misses <= 2 || q == 96 {
            quant.copy_from_slice(&grid);
            return Some(if misses <= 2 { q } else { 0 });
        }
    }
    None
}

pub fn recover(
    code: usize,
    tables: &[f64],
    sample: &[f64],
    quant: &[u8],
    weights: &[f64],
    d: &mut [f64],
    level: &mut [f64],
) -> Option<usize> {
    let transform = Transform::read(tables)?;
    let measured: &Block = sample.try_into().ok()?;
    let quant: &Quant = quant.try_into().ok()?;
    let weights: &Block = weights.try_into().ok()?;
    let mode = code & 7;
    if code > 13
        || !(1..=5).contains(&mode)
        || quant.contains(&0)
        || d.len() != 64
        || level.len() != 64
        || sample.iter().chain(weights).any(|v| !v.is_finite())
    {
        return None;
    }
    let codec = Codec {
        transform: &transform,
        quant,
    };
    let Some(rebuilt) = codec.recover(measured, mode) else {
        return Some(0);
    };
    d.copy_from_slice(&rebuilt);
    if mode <= 2 {
        level.copy_from_slice(&codec.estimate(&rebuilt, weights, code >= 8));
    }
    Some(1)
}
