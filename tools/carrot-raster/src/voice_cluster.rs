//! Two deterministic page voices. Centroid updates use the raw ONNX
//! samples only for the final style, not the normalized rows used by the
//! spherical clustering pass. Keep empty clusters and first-on-tie order.
const DIM: usize = 192;
const GLYPH_SUPPORT: usize = 8 * 96 * 96;
type Vector = [f64; DIM];

fn dot(a: &Vector, b: &Vector) -> f64 {
    a.iter().zip(b).fold(0., |sum, (&x, &y)| sum + x * y)
}

fn unit(v: &mut Vector) {
    let norm = dot(v, v).sqrt();
    if norm != 0. {
        for x in v {
            *x /= norm;
        }
    }
}

fn distance(a: &Vector, b: &Vector) -> f64 {
    1.0 - dot(a, b)
}

fn cluster(styles: &[[f32; DIM]], groups: &mut [i32]) {
    let normalized: Vec<Vector> = styles
        .iter()
        .map(|row| {
            let mut v = row.map(f64::from);
            unit(&mut v);
            v
        })
        .collect();
    let mut centroids = [normalized[0]; 2];
    let mut farthest = f64::NEG_INFINITY;
    for row in &normalized {
        let d = distance(row, &centroids[0]);
        if d > farthest {
            farthest = d;
            centroids[1] = *row;
        }
    }
    for step in 0..20 {
        let mut next = [[0.; DIM]; 2];
        let mut seen = [false; 2];
        let mut changed = false;
        for (row, id) in normalized.iter().zip(groups.iter_mut()) {
            let select = usize::from(distance(row, &centroids[1]) < distance(row, &centroids[0]));
            changed |= *id != select as i32;
            *id = select as i32;
            seen[select] = true;
            for (v, &x) in next[select].iter_mut().zip(row) {
                *v += x;
            }
        }
        if step > 0 && !changed {
            break;
        }
        for i in 0..2 {
            if seen[i] {
                unit(&mut next[i]);
                centroids[i] = next[i];
            }
        }
    }
}

/// Cluster and accumulate without allocating a JS collection of per-glyph
/// statistics. A single voice needs no normalized copy or clustering.
pub fn voice_cluster(
    dim: usize,
    styles: &[f32],
    support: &[f32],
    groups: &mut [i32],
    means: &mut [f32],
    mass: &mut [f64],
) -> Option<usize> {
    let voices = mass.len();
    let rows = groups.len();
    if dim != DIM
        || !(1..=2).contains(&voices)
        || rows < voices
        || rows > 4096
        || styles.len() != rows * DIM
        || means.len() != voices * DIM
        || support.len() != rows * GLYPH_SUPPORT
        || !styles.iter().all(|x| x.is_finite())
    {
        return None;
    }
    let styles = styles.as_chunks::<DIM>().0;
    groups.fill(0);
    if voices == 2 {
        cluster(styles, groups);
    }
    means.fill(0.);
    mass.fill(0.);
    let mut counts = [0usize; 2];
    let means = means.as_chunks_mut::<DIM>().0;
    for ((style, &id), glyphs) in styles
        .iter()
        .zip(groups.iter())
        .zip(support.as_chunks::<GLYPH_SUPPORT>().0)
    {
        let index = id as usize;
        counts[index] += 1;
        let total = glyphs.iter().fold(0., |sum, &x| sum + x as f64);
        mass[index] += total / GLYPH_SUPPORT as f64;
        // The model accumulated into a Float32Array, rounding every write.
        for (target, &feature) in means[index].iter_mut().zip(style) {
            *target += feature;
        }
    }
    for index in 0..voices {
        let count = counts[index].max(1) as f64;
        mass[index] /= count;
        for v in &mut means[index] {
            *v = (*v as f64 / count) as f32;
        }
    }
    Some(voices)
}
