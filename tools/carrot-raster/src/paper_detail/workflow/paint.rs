//! Validate the unprinted edge before committing to a surface. Only
//! varying paints keep colour samples at subsequently clipped pixels.
use super::{Field, Paint, Stock, surface::smooth};
use crate::{
    components::plane,
    masks::dilate_disk,
    rgba::{order_index, spread},
};

fn panel(
    f: &Field<'_>,
    solid: bool,
    ink: &[u8],
    data: &mut [u8],
    other: &[u8],
    edge: &[u8],
    colours: &[[u8; 3]],
) -> Paint {
    let w = f.bounds.w;
    let (mut total, mut errors, mut body) = (0, 0, 0);
    for (i, bit) in data.iter_mut().enumerate() {
        if edge[i] == 0 {
            continue;
        }
        if *bit == 0 {
            total += 1;
            let sample = colours[if solid { 0 } else { i / w }];
            errors += usize::from(other[i] == 0 && spread(f.at(i), sample) > 24);
        } else if ink[i] != 0 {
            body += 1;
        } else if other[i] != 0 || !f.allowed(i % w, i / w) {
            *bit = if solid { 0 } else { 2 };
        }
    }
    if body < 48 || total < 50 || errors as f64 > 0.15 * total as f64 {
        Paint::Rejected
    } else if solid {
        Paint::Solid
    } else {
        Paint::Rows
    }
}

fn ruled(
    f: &Field<'_>,
    ink: &[u8],
    data: &mut [u8],
    other: &[u8],
    edge: &[u8],
    colours: &[[u8; 3]],
) -> Paint {
    let (mut total, mut exposed, mut support) = (0, 0, 0);
    for (i, bit) in data.iter_mut().enumerate() {
        if edge[i] != 0 && *bit == 0 {
            total += 1;
            if other[i] == 0 {
                exposed += 1;
                let tone = colours[i % f.bounds.w][0];
                support += usize::from(f.gray[i].abs_diff(tone) < 22);
            }
        }
        if other[i] != 0 && ink[i] == 0 {
            *bit = 0;
        }
    }
    if total >= 32
        && exposed as f64 >= 0.75 * total as f64
        && support as f64 >= 0.98 * exposed as f64
    {
        Paint::Columns
    } else {
        Paint::Rejected
    }
}

fn ramp(f: &Field<'_>, rows: &[i16], data: &mut [u8], colours: &mut [[u8; 3]]) {
    let w = f.bounds.w;
    for (y, &v) in rows.iter().enumerate() {
        let row = &mut data[y * w..(y + 1) * w];
        if v < 0 {
            row.fill(0);
            continue;
        }
        colours[y] = [v as u8; 3];
        for (x, bit) in row.iter_mut().enumerate() {
            if *bit != 0 && (!f.allowed(x, y) || i16::from(f.gray[y * w + x]) < v - 27) {
                *bit = 0;
            }
        }
    }
}

fn exposed(f: &Field<'_>, data: &[u8], reverse: bool) -> Vec<i16> {
    let w = f.bounds.w;
    let mut raw = vec![-1; f.bounds.h];
    for (y, row) in raw.iter_mut().enumerate() {
        let mut hist = [0; 256];
        let mut samples = 0;
        for x in 0..w {
            let i = y * w + x;
            let v = if reverse { 255 - f.gray[i] } else { f.gray[i] };
            if v >= 165 && data[i] == 0 && f.allowed(x, y) {
                hist[v as usize] += 1;
                samples += 1;
            }
        }
        if samples >= 5 && samples as f64 >= w as f64 * 0.04 {
            *row = i16::from(order_index(&hist, samples / 2));
        }
    }
    smooth(&raw)
}

fn neutral(
    f: &Field<'_>,
    reverse: bool,
    ink: &[u8],
    data: &mut [u8],
    other: &[u8],
    edge: &[u8],
    colours: &mut [[u8; 3]],
) -> Paint {
    let w = f.bounds.w;
    let (mut total, mut white) = (0, 0);
    for (i, &v) in f.gray.iter().enumerate() {
        if edge[i] != 0 && data[i] == 0 {
            total += 1;
            white += usize::from(if reverse { v <= 8 } else { v >= 247 });
        }
    }
    if total < 32 {
        return Paint::Rejected;
    }
    // White is decided by the edge alone. Avoid estimating and smoothing
    // every hidden paper row on this much more common path.
    let mut solid = white as f64 > 0.92 * total as f64;
    if !solid {
        let rows = exposed(f, data, reverse);
        let mut mismatch = 0;
        for (i, &v) in f.gray.iter().enumerate() {
            if edge[i] != 0 && data[i] == 0 {
                let tone = if reverse { 255 - v } else { v };
                mismatch += usize::from(i16::from(tone).abs_diff(rows[i / w]) > 13);
            }
        }
        if mismatch as f64 >= 0.06 * total as f64 {
            return Paint::Rejected;
        }
        solid = rows.iter().all(|&v| v == 255);
        if reverse && !solid {
            return Paint::Rejected;
        }
        for (row, tone) in colours.iter_mut().zip(rows) {
            *row = [tone.max(0) as u8; 3];
        }
    }
    for (i, bit) in data.iter_mut().enumerate() {
        if *bit == 0 {
            continue;
        }
        let (x, y) = (i % w, i / w);
        if !solid && colours[y][0] < 180 {
            return Paint::Rejected;
        }
        if (!f.allowed(x, y) && !f.word.contains(x, y, 0)) || (ink[i] == 0 && other[i] != 0) {
            // The full BGR patch records the sampled tone here even when
            // the final mask excludes the pixel. Decode label 2 on return.
            *bit = if solid { 0 } else { 2 };
        }
    }
    if !solid {
        Paint::NeutralRows
    } else if reverse {
        colours[0] = [0; 3];
        Paint::Solid
    } else {
        colours[0] = [255; 3];
        Paint::White
    }
}

pub(super) fn patch(
    f: &Field<'_>,
    stock: &Stock,
    ink: &[u8],
    data: &mut [u8],
    other: &[u8],
    colours: &mut [[u8; 3]],
) -> Option<Paint> {
    let w = f.bounds.w;
    let radius = stock.padding(f.em);
    dilate_disk(ink, w, radius, data);
    if let Stock::Ramp(rows) = stock {
        ramp(f, rows, data, colours);
        return Some(Paint::Rows);
    }
    if matches!(stock, Stock::Lit) {
        // Leave the partial differential equation, cancellation and
        // convergence handling to the existing host solver.
        return Some(Paint::Lit);
    }
    let mut edge = plane(data.len())?;
    dilate_disk(data, w, 2, &mut edge);
    if stock.colour() {
        return Some(panel(
            f,
            matches!(stock, Stock::Solid),
            ink,
            data,
            other,
            &edge,
            colours,
        ));
    }
    if matches!(stock, Stock::Rule) {
        return Some(ruled(f, ink, data, other, &edge, colours));
    }
    let reverse = matches!(stock, Stock::Reverse);
    let result = neutral(f, reverse, ink, data, other, &edge, colours);
    if matches!(result, Paint::Rejected) && radius > 6 {
        // A wide initial estimate can include a nearby balloon border.
        dilate_disk(ink, w, 5, data);
        dilate_disk(data, w, 2, &mut edge);
        return Some(neutral(f, false, ink, data, other, &edge, colours));
    }
    Some(result)
}
