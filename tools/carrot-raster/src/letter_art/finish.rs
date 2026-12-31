//! Ink measurements and finishing for sound effects.
use crate::{
    components::plane,
    letter_grid::interiors,
    rgba::{Image, Pair, quantile},
    sound_contour::{binary_bins, depth},
    sound_separation::selected_strokes,
};

/// Estimate the pen from entire connected strokes. Some parts of a thick
/// brush mark can coincide with unchanged shading in the erased reference.
pub fn whole_pen(
    w: usize,
    src: &[u8],
    clean: &[u8],
    settings: &[f64],
    result: &mut [f64],
) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let &[pen, density] = settings else {
        return None;
    };
    if result.len() != 1 || !pen.is_finite() || !density.is_finite() {
        return None;
    }
    let mut pending = plane(pair.art.pixels.len())?;
    for (m, p) in pending.iter_mut().zip(pair.art.pixels) {
        *m = u8::from(p[1] < 120);
    }
    let (mask, totals) = selected_strokes(&pair, &mut pending)?;
    drop(pending);
    let [covered, votes] = totals.map(f64::from);
    let area = mask.len() as f64;
    result[0] = if votes < covered * 0.58 || covered > density * area * 1.4 {
        pen
    } else {
        let mut bins = [0; 768];
        binary_bins(w, &mask, &mut bins)?;
        pen.max(quantile(&bins, 0.93) as f64 / 6. / area.sqrt())
    };
    Some(1)
}

/// Close enclosed counters before painting the outer keyline. Measure
/// the distance on the original alpha, including partial coverage. All
/// fallible work is complete before the first pixel changes.
pub fn word_rim(w: usize, settings: &[f64], layer: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, layer)?;
    let &[width, tone] = settings else {
        return None;
    };
    if !width.is_finite() || !tone.is_finite() {
        return None;
    }
    let mut alpha = plane(image.pixels.len())?;
    for (a, p) in alpha.iter_mut().zip(image.pixels) {
        *a = p[3];
    }
    // Equivalent to the interior distance of the inverse-alpha plane.
    let dist = depth(&alpha, w, false)?;
    for a in &mut alpha {
        *a = u8::from(*a < 128);
    }
    let mut holes = plane(alpha.len())?;
    interiors(&mut alpha, w, 1, |_, runs| {
        for run in runs {
            holes[run.range()].fill(1);
        }
    })?;
    let pixels = layer.as_chunks_mut::<4>().0;
    for ((p, &hole), d) in pixels.iter_mut().zip(&holes).zip(dist) {
        let a = f64::from(p[3]);
        let red = f64::from(p[0]);
        if hole != 0 {
            let v = 255 - (((255. - red) * a) / 255.).round() as u8;
            *p = [v, v, v, 255];
            continue;
        }
        let cover = (255. * (width + 0.5 - f64::from(d) / 12.)).round() as u8;
        if cover == 0 || p[3] == 255 {
            continue;
        }
        let opacity = p[3].max(cover);
        let value =
            ((a * red + tone * (f64::from(opacity) - a)) / f64::from(opacity)).round() as u8;
        *p = [value, value, value, opacity];
    }
    Some(1)
}
