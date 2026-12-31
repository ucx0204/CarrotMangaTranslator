//! The two auxiliary font models examine the same sort of components,
//! but use different luma converters and different evidence around an edge.
//! Select while scanning, then render only the cells accepted by that model.
use crate::{
    Rect,
    components::{Component, Neighbors, Run, plane, scan},
    font_ink::{Grayscale, MAX_CROP, Polarity, classify},
    texture::{isolated_label, texture_cells},
};
use std::cmp::Reverse;

const EXPRESSIONS: usize = 16;
const TEXTURES: usize = 8;

struct Selection {
    component: Component,
    // Texture uses all the original pixels in the window. Expression
    // needs the actual strokes, even if two bounding rectangles overlap.
    strokes: Vec<Run>,
}

fn eligible(part: Component, width: usize, height: usize) -> bool {
    let short = part.width().min(part.height());
    let long = part.width().max(part.height());
    short >= 3 && long <= 4 * short && (long <= 2 * short || part.interior(width, height))
}

fn rank(part: Component) -> (Reverse<usize>, usize, usize) {
    (Reverse(part.area), part.top, part.left)
}

fn select(mask: &mut [u8], width: usize, texture: bool) -> Option<Vec<Selection>> {
    let height = mask.len() / width;
    let limit = if texture { TEXTURES } else { EXPRESSIONS };
    let mut selected: Vec<Selection> = Vec::with_capacity(limit);
    scan(mask, width, Neighbors::Eight, 8, |part, runs| {
        if !eligible(part, width, height) {
            return Some(());
        }
        // Insert after exact ties to preserve the scanner's seed order.
        let index = selected.partition_point(|old| rank(old.component) <= rank(part));
        if index < limit {
            let mut strokes = if selected.len() == limit {
                selected.pop()?.strokes
            } else {
                Vec::new()
            };
            if !texture {
                strokes.clear();
                strokes.try_reserve_exact(runs.len()).ok()?;
                strokes.extend_from_slice(runs);
            }
            selected.insert(
                index,
                Selection {
                    component: part,
                    strokes,
                },
            );
        }
        Some(())
    })?;
    // Match the host's floating threshold, including integers that are
    // represented just above an exact boundary by multiplication by 0.07.
    if let Some(largest) = selected.first() {
        let threshold = largest.component.area as f64 * 0.07;
        selected.retain(|v| v.component.area as f64 >= threshold);
    }
    Some(selected)
}

fn read_gray(
    page: &[[u8; 4]],
    width: usize,
    rect: Rect,
    mode: Grayscale,
    gray: &mut [u8],
) -> Polarity {
    let (_, hist) = sample_gray(page, width, rect, mode, gray);
    classify(&hist, gray.len())
}

// Both grayscale recipes reduce to the original channel on a neutral
// row. Check all three channels, ignoring alpha as in the RGB crop.
pub(super) fn sample_gray(
    page: &[[u8; 4]],
    width: usize,
    rect: Rect,
    mode: Grayscale,
    gray: &mut [u8],
) -> (bool, [u32; 256]) {
    let mut neutral = true;
    for (y, row) in rect.rows().zip(gray.chunks_exact_mut(rect.w)) {
        let start = y * width + rect.x;
        let pixels = &page[start..start + rect.w];
        if crate::rgba::gray_block(pixels) {
            for (p, tone) in pixels.iter().zip(row) {
                *tone = p[1];
            }
        } else {
            neutral = false;
            for (&[b, g, r, _], tone) in pixels.iter().zip(row) {
                *tone = mode.convert(&[r, g, b]);
            }
        }
    }
    // Consecutive paper pixels almost always hit the same bin. Count
    // four disjoint lanes before combining these integer frequencies.
    let mut counts = [[0u32; 256]; 4];
    let (groups, tail) = gray.as_chunks::<4>();
    for block in groups {
        for j in 0..4 {
            counts[j][block[j] as usize] += 1;
        }
    }
    for &v in tail {
        counts[0][v as usize] += 1;
    }
    let [mut hist, b, c, d] = counts;
    for i in 0..256 {
        hist[i] += b[i] + c[i] + d[i];
    }
    (neutral, hist)
}

fn expressions(
    selected: &[Selection],
    labels: &mut [u8],
    width: usize,
    values: &mut [f32],
) -> Option<()> {
    // The connected-component scan consumed every set pixel. Its one
    // byte mask can now hold just the selected labels instead of a full
    // 32-bit label map for every component on the page.
    let out = values.get_mut(..selected.len() * 4096)?;
    out.fill(0.);
    for (index, (entry, cell)) in selected
        .iter()
        .zip(out.as_chunks_mut::<4096>().0)
        .enumerate()
    {
        let label = (index + 1) as u8;
        for run in &entry.strokes {
            labels[run.range()].fill(label);
        }
        let c = entry.component;
        let rect = Rect {
            x: c.left,
            y: c.top,
            w: c.width(),
            h: c.height(),
        };
        isolated_label(rect, label, labels, width, cell);
    }
    Some(())
}

fn textures(
    selected: &[Selection],
    gray: &[u8],
    width: usize,
    dark: bool,
    values: &mut [f32],
) -> Option<()> {
    let mut records = [0; TEXTURES * 5];
    for (index, entry) in selected.iter().enumerate() {
        let c = entry.component;
        let row = [c.left, c.top, c.width(), c.height(), index + 1];
        records[index * 5..][..5].copy_from_slice(&row.map(|value| value as u32));
    }
    let out = values.get_mut(..selected.len() * 9216)?;
    texture_cells(gray, width, dark, &records[..selected.len() * 5], out).then_some(())
}

/// Frame [left, top, width, height, recipe] in original BGRA coordinates.
/// The page owns the destination through one awaited model invocation.
/// Return the number of initialized planes, including zero for blank paper.
pub fn font_support(
    width: usize,
    page: &[u8],
    frame: &[u32],
    threshold: &mut [u32],
    values: &mut [f32],
) -> Option<usize> {
    let [_, _, _, _, recipe] = *frame else {
        return None;
    };
    let rect = Rect::read(frame)?;
    let line = width.checked_mul(4)?;
    if line == 0
        || !page.len().is_multiple_of(line)
        || !rect.inside(width, page.len() / line)
        || rect.w.min(rect.h) < 2
        || rect.pixels()? > MAX_CROP
        || threshold.len() != 1
    {
        return None;
    }
    let mode = match recipe {
        0 => Grayscale::OpenCv,
        1 => Grayscale::Pil,
        _ => return None,
    };
    let mut mask = plane(rect.pixels()?)?;
    let ink = read_gray(page.as_chunks::<4>().0, width, rect, mode, &mut mask);
    let decide = |v: u8| u8::from((v <= ink.threshold) == ink.dark);
    let gray = if mode == Grayscale::Pil {
        let src = mask;
        mask = plane(src.len())?;
        for (bit, &v) in mask.iter_mut().zip(&src) {
            *bit = decide(v);
        }
        Some(src)
    } else {
        for v in &mut mask {
            *v = decide(*v);
        }
        None
    };
    let selected = select(&mut mask, rect.w, gray.is_some())?;
    if !selected.is_empty() {
        if let Some(src) = gray {
            textures(&selected, &src, rect.w, ink.dark, values)?;
        } else {
            expressions(&selected, &mut mask, rect.w, values)?;
        }
    }
    threshold[0] = u32::from(ink.threshold);
    Some(selected.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stamp(mask: &mut [u8], stride: usize, x: usize, y: usize, w: usize, h: usize) {
        for j in y..y + h {
            mask[j * stride + x..][..w].fill(1);
        }
    }

    #[test]
    fn order_survives_eviction_and_edge_rejection() {
        let width = 96;
        let mut mask = vec![0; width * 52];
        stamp(&mut mask, width, 0, 0, 4, 12);
        for i in 0..19 {
            stamp(&mut mask, width, 8 + (i % 10) * 8, 1 + (i / 10) * 14, 5, 6);
        }
        stamp(&mut mask, width, 80, 32, 12, 7);
        for texture in [false, true] {
            let mut temporary = mask.clone();
            let chosen = select(&mut temporary, width, texture).unwrap();
            assert_eq!(chosen.len(), if texture { 8 } else { 16 });
            assert_eq!(chosen[0].component.area, 84);
            assert_eq!(chosen[1].component.left, 8);
            assert_eq!(chosen[7].component.left, 56);
            assert!(chosen.iter().all(|x| x.strokes.is_empty() == texture));
            assert!(temporary.iter().all(|&v| v == 0));
        }
    }

    #[test]
    fn preserves_fractional_floor_and_interior_elongation() {
        let width = 58;
        let mut mask = vec![0; width * 40];
        stamp(&mut mask, width, 1, 1, 20, 10);
        stamp(&mut mask, width, 30, 5, 3, 5);
        mask[30 + 5 * width] = 0; // 14 is below 200 * 0.07 in the source classifier.
        stamp(&mut mask, width, 35, 5, 3, 5);
        stamp(&mut mask, width, 40, 1, 3, 12);
        stamp(&mut mask, width, 51, 1, 3, 13);
        let chosen = select(&mut mask, width, false).unwrap();
        assert_eq!(
            chosen
                .into_iter()
                .map(|v| v.component.area)
                .collect::<Vec<_>>(),
            [200, 36, 15]
        );
    }

    #[test]
    fn reads_a_strided_crop_without_bleeding_from_previous_cells() {
        let width = 50;
        let mut page = vec![255; 4 * width * 50];
        for x in 10..=35 {
            for y in 10..=35 {
                if x == 10
                    || x == 35
                    || y == 10
                    || y == 35
                    || ((21..=26).contains(&x) && (20..=25).contains(&y))
                {
                    page[4 * (y * width + x)..][..4].fill(0);
                }
            }
        }
        let mut meta = [300];
        let mut out = vec![13.; 3 * 4096];
        assert_eq!(
            font_support(width, &page, &[5, 5, 36, 36, 0], &mut meta, &mut out),
            Some(2)
        );
        assert_eq!(meta[0], 0);
        assert_eq!(out[32 * 64 + 32], 0.);
        assert_eq!(out[4096 + 32 * 64 + 32], 1.);
        assert_eq!(out[4096], 0.);
        assert_eq!(out[2 * 4096], 13.);
        assert_eq!(
            font_support(width, &page, &[0, 0, 6, 6, 1], &mut meta, &mut out),
            Some(0)
        );
        assert!(font_support(width, &page, &[5, 5, 36, 36, 1], &mut meta, &mut out).is_none());
        assert!(font_support(width, &page, &[0, 0, 51, 50, 0], &mut meta, &mut out).is_none());
        assert!(font_support(width, &page, &[0, 0, 50, 50, 2], &mut meta, &mut out).is_none());
        assert!(font_support(width, &page, &[0, 0, 50, 50], &mut meta, &mut out).is_none());
        assert!(font_support(width, &page, &[0, 0, 50, 50, 0], &mut [], &mut out).is_none());
    }
}
