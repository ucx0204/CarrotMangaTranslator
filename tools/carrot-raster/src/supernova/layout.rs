//! Prepare Supernova's spatial indices once per OCR batch. Keep the
//! original patch order and the padded cells visited by the decoder.
const CORNERS: usize = 4;
const ADJACENT: usize = 9;
const COORDS: usize = 2;
const ORDERS: usize = 2;

struct Grid {
    height: usize,
    width: usize,
    rows: usize,
    cols: usize,
}
impl Grid {
    fn read([h, w]: [u32; 2]) -> Self {
        let (height, width) = (h as usize, w as usize);
        Self {
            height,
            width,
            rows: height.div_ceil(2),
            cols: width.div_ceil(2),
        }
    }

    fn corners(&self, row: usize, col: usize, base: usize) -> [i32; CORNERS] {
        std::array::from_fn(|i| {
            let y = (2 * row + i / 2).min(self.height - 1);
            let x = (2 * col + i % 2).min(self.width - 1);
            (base + y * self.width + x) as i32
        })
    }

    fn neighbours(&self, row: usize, col: usize, base: usize) -> [i32; ADJACENT] {
        std::array::from_fn(|i| {
            let y = (row + i / 3).saturating_sub(1).min(self.rows - 1);
            let x = (col + i % 3).saturating_sub(1).min(self.cols - 1);
            (base + y * self.cols + x) as i32
        })
    }
}

/// The host splits this buffer into two transfers at the end of the
/// corner table. Only that prefix is needed throughout the vision encoder.
pub fn tokens(patches: usize, grids: &[u32], out: &mut [i32]) -> Option<usize> {
    let (pairs, tail) = grids.as_chunks::<2>();
    let batch = pairs.len();
    if !tail.is_empty() || !(1..=64).contains(&batch) || !(1..=512).contains(&patches) {
        return None;
    }
    let mut cells = 0;
    let mut longest = 0;
    for &pair in pairs {
        let g = Grid::read(pair);
        let n = g.height.checked_mul(g.width)?;
        if n == 0 || n > patches {
            return None;
        }
        longest = longest.max(n);
        cells = cells.max(g.rows * g.cols);
    }
    let sites = cells * batch;
    if patches != longest || out.len() != 2 * batch + sites * (CORNERS + ADJACENT + COORDS + ORDERS)
    {
        return None;
    }
    let (lengths, rest) = out.split_at_mut(batch);
    let (corners, rest) = rest.split_at_mut(sites * CORNERS);
    let (valid, rest) = rest.split_at_mut(batch);
    let (near, rest) = rest.split_at_mut(sites * ADJACENT);
    let (rows, rest) = rest.split_at_mut(sites);
    let (cols, order) = rest.split_at_mut(sites);
    let corners = corners.as_chunks_mut::<CORNERS>().0;
    let near = near.as_chunks_mut::<ADJACENT>().0;
    for (i, &pair) in pairs.iter().enumerate() {
        let grid = Grid::read(pair);
        lengths[i] = (grid.height * grid.width) as i32;
        valid[i] = (grid.rows * grid.cols) as i32;
        let order = &mut order[2 * i * cells..2 * (i + 1) * cells];
        for j in 0..cells {
            // Padded positions keep their unbounded row for rotation and
            // ordering. Clamp only array reads, never the position itself.
            let k = i * cells + j;
            let (row, col) = (j / grid.cols, j % grid.cols);
            corners[k] = grid.corners(row, col, i * patches);
            near[k] = grid.neighbours(row, col, i * cells);
            rows[k] = row as i32;
            cols[k] = col as i32;
            order[j] = j as i32;
            order[cells + j] = ((grid.cols - 1 - col) * grid.rows + row) as i32;
        }
    }
    Some(cells)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn different_orders_and_padding_keep_their_original_positions() {
        // A 3x5 crop and a single patch share six merged slots.
        let mut table = [i32::MIN; 2 * (2 + 17 * 6)];
        assert_eq!(tokens(15, &[3, 5, 1, 1], &mut table), Some(6));
        assert_eq!(&table[..2], &[15, 1]);
        assert_eq!(&table[2..6], &[0, 1, 5, 6]);
        assert_eq!(&table[22..26], &[14; 4]);
        assert_eq!(&table[26..50], &[15; 24]);
        assert_eq!(&table[50..52], &[6, 1]);
        assert_eq!(&table[52..61], &[0, 0, 1, 0, 0, 1, 3, 3, 4]);
        assert_eq!(&table[106..160], &[6; 54]);
        assert_eq!(&table[160..172], &[0, 0, 0, 1, 1, 1, 0, 1, 2, 3, 4, 5]);
        assert_eq!(&table[172..184], &[0, 1, 2, 0, 1, 2, 0, 0, 0, 0, 0, 0]);
        assert_eq!(&table[184..196], &[0, 1, 2, 3, 4, 5, 4, 2, 0, 5, 3, 1]);
        assert_eq!(&table[196..], &[0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5]);
    }

    #[test]
    fn rejected_plans_leave_every_word_untouched() {
        let mut small = [71; 19];
        for shape in [
            &[][..],
            &[1],
            &[0, 1],
            &[512, 512],
            &[u32::MAX, u32::MAX],
            &[1; 130],
        ] {
            assert_eq!(tokens(1, shape, &mut small), None);
        }
        assert_eq!(tokens(2, &[1, 1], &mut small), None);
        assert_eq!(tokens(513, &[1, 513], &mut small), None);
        assert_eq!(tokens(1, &[1, 1], &mut small[..18]), None);
        assert_eq!(small, [71; 19]);
    }

    #[test]
    fn maximum_strips_cannot_address_an_adjacent_crop() {
        let shape = [512, 1, 1, 512].repeat(32);
        let mut table = vec![0; 64 * (2 + 17 * 256)];
        assert_eq!(tokens(512, &shape, &mut table), Some(256));
        let begin = 64;
        let end = begin + 64 * 256 * 4;
        for (i, points) in table[begin..end]
            .as_chunks::<{ 256 * 4 }>()
            .0
            .iter()
            .enumerate()
        {
            assert!(points.iter().all(|&v| v as usize / 512 == i));
        }
        let begin = end + 64;
        let end = begin + 64 * 256 * 9;
        for (i, neighbors) in table[begin..end]
            .as_chunks::<{ 256 * 9 }>()
            .0
            .iter()
            .enumerate()
        {
            assert!(neighbors.iter().all(|&v| v as usize / 256 == i));
        }
    }
}
