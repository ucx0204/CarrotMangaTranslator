//! Binary PNG row predictors. Each byte lane in a word contains a 0/1
//! occupancy flag. This lets us evaluate the PNG writer's five exact
//! predictor costs for eight positions with no cross-byte borrow.

const ONE: u64 = 0x0101010101010101;
const LOW: u64 = ONE * 127;
const HIGH: u64 = ONE * 128;

#[inline]
fn lanes(word: u64) -> u64 {
    // Each low seven-bit sum is <=254. Its high bit detects a positive
    // low part, while the original high bit accounts for values >=128.
    ((((word & LOW) + LOW) | word) & HIGH) >> 7
}

#[inline]
fn vertical_sum(x: u64) -> u64 {
    // A batch contains <=255 groups of eight samples. Add adjacent
    // byte totals in 16-bit lanes before reducing all four of them.
    let even = 0x00ff00ff00ff00ff;
    let pairs = (x & even) + ((x >> 8) & even);
    pairs.wrapping_mul(0x0001000100010001) >> 48
}

#[derive(Default)]
struct Batch {
    totals: [u64; 6],
}

impl Batch {
    #[inline]
    fn add(&mut self, g: u64, left: u64, up: u64, corner: u64) {
        let split = left ^ up;
        let paeth = (left & up) | (split & !corner);
        self.totals[0] += g;
        self.totals[1] += left ^ g;
        self.totals[2] += up ^ g;
        self.totals[3] += ((left & up) ^ g) & !split;
        self.totals[4] += paeth ^ g;
        self.totals[5] += split & g;
    }
    fn flush(self, cost: &mut [u64; 5]) {
        let [ink, sub, up, equal, paeth, high] = self.totals.map(vertical_sum);
        // Where left and up differ, the truncated average is 127.
        // Cost is 127 for paper, 128 for ink, and 255 if both disagree.
        let mixed = sub + up - 2 * equal;
        cost[0] += ink;
        cost[1] += sub;
        cost[2] += up;
        cost[3] += 255 * equal + 127 * mixed + high;
        cost[4] += paeth;
    }
}

fn partial(data: &[u8]) -> u64 {
    let mut v = [0; 8];
    v[..data.len()].copy_from_slice(data);
    lanes(u64::from_le_bytes(v))
}

fn choose(row: &[u8], prior: &[u8]) -> u8 {
    let (whole, tail) = row.as_chunks::<8>();
    let (above, prev) = prior.as_chunks::<8>();
    let (mut last, mut corner) = (0, 0);
    let mut cost = [0; 5];
    for (b, block) in whole.chunks(255).enumerate() {
        let mut batch = Batch::default();
        for (i, bytes) in block.iter().enumerate() {
            let g = lanes(u64::from_le_bytes(*bytes));
            let up = lanes(u64::from_le_bytes(
                above.get(b * 255 + i).copied().unwrap_or_default(),
            ));
            batch.add(g, (g << 8) | last, up, (up << 8) | corner);
            last = g >> 56;
            corner = up >> 56;
        }
        batch.flush(&mut cost);
    }
    if !tail.is_empty() {
        let valid = ONE >> ((8 - tail.len()) * 8);
        let mut batch = Batch::default();
        let g = partial(tail);
        let up = partial(prev);
        batch.add(
            g,
            ((g << 8) | last) & valid,
            up,
            ((up << 8) | corner) & valid,
        );
        batch.flush(&mut cost);
    }
    for i in [0, 1, 2, 4] {
        cost[i] *= 255;
    }
    super::minimum_cost(cost)
}

// A +255 residual is 0xff. A -255 residual wraps to 0x01.
// For Average, mismatched neighbours give the bytes 0x81 or 0x80.
#[inline]
fn residual<const KIND: u8>(g: u64, left: u64, up: u64, corner: u64) -> u64 {
    let predicted = match KIND {
        1 => left,
        2 => up,
        3 => {
            let mixed = left ^ up;
            return ((g & !(left | up)) * 255) | ((left | up) & !g) | (mixed << 7);
        }
        4 => (left & up) | ((left ^ up) & !corner),
        _ => 0,
    };
    ((g & !predicted) * 255) | (predicted & !g)
}

fn store<const KIND: u8>(row: &[u8], prior: &[u8], dst: &mut [u8]) {
    let (whole, tail) = row.as_chunks::<8>();
    let (above, prev) = prior.as_chunks::<8>();
    let (out, end) = dst.as_chunks_mut::<8>();
    let (mut last, mut corner) = (0, 0);
    for (i, (&bytes, p)) in whole.iter().zip(out).enumerate() {
        let g = lanes(u64::from_le_bytes(bytes));
        let up = lanes(u64::from_le_bytes(
            above.get(i).copied().unwrap_or_default(),
        ));
        *p = residual::<KIND>(g, (g << 8) | last, up, (up << 8) | corner).to_le_bytes();
        last = g >> 56;
        corner = up >> 56;
    }
    if !end.is_empty() {
        let g = partial(tail);
        let up = partial(prev);
        let word = residual::<KIND>(g, (g << 8) | last, up, (up << 8) | corner);
        end.copy_from_slice(&word.to_le_bytes()[..end.len()]);
    }
}
pub(super) fn encode(row: &[u8], prev: &[u8], out: &mut [u8]) {
    let kind = choose(row, prev);
    out[0] = kind;
    let bytes = &mut out[1..];
    match kind {
        1 => store::<1>(row, prev, bytes),
        2 => store::<2>(row, prev, bytes),
        3 => store::<3>(row, prev, bytes),
        4 => store::<4>(row, prev, bytes),
        _ => store::<0>(row, prev, bytes),
    }
}
