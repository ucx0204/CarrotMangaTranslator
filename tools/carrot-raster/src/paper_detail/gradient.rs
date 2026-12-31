//! A narrow retry has no page-level review callback. Keep the residual
//! and temporary stroke flags here and return only a complete patch.
use super::{crop, field};
use crate::{
    Rect, components::plane, dialogue::ringing, paper_cells::opaque, paper_patch::retry_ink,
    pattern::Frame,
};

// Repeated components themselves are already outside the patch. Their
// single-pixel members can also identify a screen dot joined to a stroke
// at a known row/column intersection. Match the complete BGRA value.
fn protect_crossings(page: Frame<'_>, dots: &[usize], data: &mut [u8]) {
    if dots.len() < 16 {
        return;
    }
    let mut rows = vec![false; page.h];
    let mut columns = vec![false; page.w];
    let mut colors = Vec::with_capacity(dots.len());
    for &i in dots {
        let (x, y) = (i % page.w, i / page.w);
        rows[y] = true;
        columns[x] = true;
        colors.push(u32::from_le_bytes(*page.pixel(x, y)));
    }
    if rows.iter().filter(|&&on| on).count() < 4 || columns.iter().filter(|&&on| on).count() < 4 {
        return;
    }
    colors.sort_unstable();
    let frequent: Vec<_> = colors
        .chunk_by(|a, b| a == b)
        .filter(|group| group.len() >= 16)
        .map(|group| group[0])
        .collect();
    if frequent.is_empty() {
        return;
    }
    for (y, row) in data.chunks_exact_mut(page.w).enumerate() {
        if !rows[y] {
            continue;
        }
        for (x, bit) in row.iter_mut().enumerate() {
            if *bit != 0 && columns[x] {
                let color = u32::from_le_bytes(*page.pixel(x, y));
                if frequent.binary_search(&color).is_ok() {
                    *bit = 0;
                }
            }
        }
    }
}

pub fn gradient_patch(
    stride: usize,
    bitmap: &[u8],
    layout: &[u32],
    banks: &[u8],
    pixels: &mut [u8],
    data: &mut [u8],
) -> Option<usize> {
    let field = field(stride, bitmap, layout)?;
    if !field.fit(banks, pixels, data, &mut [0.; 2])? {
        return Some(0);
    }
    let bounds = Rect::read(layout)?;
    let word = Rect::read(&layout[4..])?;
    let view = crop(bitmap, stride, bounds)?;
    let mut ink = plane(data.len())?;
    let mut dots = Vec::new();
    match retry_ink(bounds.w, word, data, &mut ink, |i| dots.push(i))? {
        0 => return Some(0),
        1 => {
            ringing(stride, view, &ink, pixels, layout, data)?;
        }
        _ => {
            let page = Frame::view(view, stride, bounds.w, data.len())?;
            protect_crossings(page, &dots, data);
        }
    }
    opaque(stride, view, data, &layout[2..3])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crossings_need_four_rows_and_sixteen_equal_colors_including_alpha() {
        let mut page = [97; 4 * (11 * 8 + 9)];
        let dots: Vec<_> = (0..4)
            .flat_map(|y| (0..5).map(move |x| y * 18 + x * 2))
            .filter(|&i| i != 20)
            .take(16)
            .collect();
        page[4 * (6 * 11 + 8)] = 98;
        let mut data = [1; 81];
        let view = Frame::view(&page, 11, 9, data.len()).unwrap();
        protect_crossings(view, &(0..16).collect::<Vec<_>>(), &mut data);
        assert_eq!(data, [1; 81]);
        protect_crossings(view, &dots, &mut data);
        assert_eq!(data[20], 0);
        assert_eq!(data[21], 1);
        assert_eq!(data[62], 1);
        data.fill(1);
        page[3] = 98;
        let view = Frame::view(&page, 11, 9, data.len()).unwrap();
        protect_crossings(view, &dots, &mut data);
        assert_eq!(data, [1; 81]);
    }
}
