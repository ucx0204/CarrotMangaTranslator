//! Find sequences of reverse-printed squares used to anchor vertical titles.
use crate::rgba::Image;
use std::cmp::Reverse;

fn tile(image: Image, x: usize, y: usize, size: usize) -> bool {
    if y + size > image.height {
        return false;
    }
    let first = y * image.width + x;
    let pixel = |dx: usize, dy: usize| image.pixels[first + dy * image.width + dx][0];
    let s = size as f64;
    let mut sides = 0;
    let mut bottom = 0;
    for i in 1..size - 1 {
        let edges = u32::from(pixel(1, i) < 92) + u32::from(pixel(size - 2, i) < 92);
        if i as f64 <= s * 0.28 && edges == 0 {
            return false;
        }
        sides += edges;
        bottom += u32::from(pixel(i, size - 2) < 92);
    }
    if f64::from(sides) <= s * 1.55 || f64::from(bottom) <= s * 0.76 {
        return false;
    }
    // A dark printed rule does not have the pale interior of a caption.
    // Defer the more expensive interior check until all four edges qualify.
    let mut light = 0;
    for i in 1..size - 1 {
        for j in (2..size - 2).step_by(3) {
            light += u32::from(pixel(j, i) > 168);
        }
        if f64::from(light) > s * s * 0.009 {
            return true;
        }
    }
    false
}

/// Match the first compatible stack in scan order. Double the centre
/// coordinate to retain half pixels for odd-sized tiles.
fn add(hits: &mut [[u32; 5]], used: &mut usize, left: usize, y: usize, size: usize) -> Option<()> {
    let center = (2 * left + size) as u32;
    let size = size as u32;
    let y = y as u32;
    let s = f64::from(size);
    let previous = hits[..*used].iter_mut().find(|row| {
        f64::from(row[0].abs_diff(center)) / 2. < f64::from(row[2]) * 0.18
            && f64::from(row[2].abs_diff(size)) < s * 0.2
    });
    if let Some(row) = previous {
        let bottom = f64::from(row[3]);
        if f64::from(y) >= bottom - s * 0.025 && f64::from(y) < bottom + s * 0.55 {
            row[3] = y + size;
            row[4] += 1;
        }
    } else {
        *hits.get_mut(*used)? = [center, y, size, y + size, 1];
        *used += 1;
    }
    Some(())
}

pub fn stacks(width: usize, src: &[u8], out: &mut [u32]) -> Option<usize> {
    let image = Image::new(width, src)?;
    let (hits, rest) = out.as_chunks_mut::<5>();
    if !rest.is_empty() {
        return None;
    }
    let mut used = 0;
    let min = 10f64.max(width as f64 * 0.055);
    let max = width as f64 * 0.32;
    let rows = (image.height as f64 * 0.77).ceil() as usize;
    for (y, row) in image.pixels.chunks_exact(width).take(rows).enumerate() {
        let mut x = 0;
        while x < width {
            if row[x][0] >= 92 {
                x += 1;
                continue;
            }
            let start = x;
            while x < width && row[x][0] < 92 {
                x += 1;
            }
            let size = x - start;
            if (min..=max).contains(&(size as f64)) && tile(image, start, y, size) {
                add(hits, &mut used, start, y, size)?;
            }
            x += 1;
        }
    }
    let mut count = 0;
    for i in 0..used {
        if hits[i][4] >= 2 {
            hits[count] = hits[i];
            count += 1;
        }
    }
    hits[..count].sort_by_key(|row| Reverse(row[0]));
    Some(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_solid_print_and_sorts_by_column_from_the_right() {
        let w = 128;
        let mut src = vec![255; w * 136 * 4];
        for x in [4, 44, 86] {
            for y in [2, 30, 58] {
                for j in 0..23 {
                    for i in 0..23 {
                        if x == 44 || !(2..21).contains(&i) || !(2..21).contains(&j) {
                            src[4 * ((y + j) * w + x + i)] = 0;
                        }
                    }
                }
            }
        }
        let mut records = [0; 15];
        assert_eq!(stacks(w, &src, &mut records), Some(2));
        assert_eq!(records[..10], [195, 2, 23, 81, 3, 31, 2, 23, 81, 3]);
        assert_eq!(stacks(w, &src, &mut records[..5]), None);
        assert_eq!(stacks(w, &src, &mut records[..6]), None);
    }
}
