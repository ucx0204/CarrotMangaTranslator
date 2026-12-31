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
