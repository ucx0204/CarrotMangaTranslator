//! Two-pass donor synthesis for a neutral paper patch. The source and
//! original mask remain immutable. Only selected RGB bytes are copied out.
use crate::{dilate_disk, rgba::Image};

pub fn select(
    w: usize,
    src: &[u8],
    selected: &[u8],
    owner: &[u8],
    out: &mut [u8],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let n = image.pixels.len();
    if selected.len() != n
        || owner.len() != n
        || out.len() != n
        || !dilate_disk(selected, w, 3, out)
    {
        return None;
    }
    let mut area = 0;
    for (i, m) in out.iter_mut().enumerate() {
        if *m == 0 {
            continue;
        }
        if owner[i] == 0 {
            *m = 0;
            continue;
        }
        let [a, b, c, alpha] = image.pixels[i];
        area += 1;
        if alpha != 255 || a != b || a != c || area > 80_000 {
            return Some(0);
        }
    }
    Some(1)
}

fn order(mask: &[u8], w: usize) -> Option<Vec<usize>> {
    let mut queue = Vec::new();
    let mut remaining = mask.to_vec();
    let margin = 3 * w + 3;
    let mut count = 0;
    for (i, &m) in mask.iter().enumerate() {
        if m == 0 {
            continue;
        }
        count += 1;
        if i < margin || i + margin >= mask.len() || count > 80_000 {
            return None;
        }
        if mask[i - 1] == 0 || mask[i + 1] == 0 || mask[i - w] == 0 || mask[i + w] == 0 {
            queue.push(i);
            remaining[i] = 0;
        }
    }
    // Maintain the host's breadth-first visit order for equal-cost donors.
    let mut head = 0;
    while head < queue.len() {
        let i = queue[head];
        for j in [i + 1, i - 1, i + w, i - w] {
            if remaining[j] != 0 {
                queue.push(j);
                remaining[j] = 0;
            }
        }
        head += 1;
    }
    (count == queue.len()).then_some(queue)
}

fn target(src: &[u8], mask: &[u8], w: usize, order: &[usize]) -> Vec<u8> {
    let mut tone = src.to_vec();
    let sample = |i: usize, d: isize| {
        let read = |j| f64::from(src[i.wrapping_add_signed(d * j)]);
        (read(0) * 2. + read(1) * 2. + read(2) + read(3) + read(4)) / 7.
    };
    let mut x = 0;
    while x < mask.len() {
        if mask[x] == 0 {
            x += 1;
            continue;
        }
        let before = x - 1;
        while mask[x] != 0 {
            x += 1
        }
        let a = sample(before, -1);
        let b = sample(x, 1);
        for (j, value) in tone[before + 1..x].iter_mut().enumerate() {
            let t = (j + 1) as f64 / (x - before) as f64;
            *value = ((1. - t) * a + t * b).round() as u8;
        }
        x += 1;
    }
    for _ in 0..12 {
        for &i in order {
            if tone[i] < 72
                && src[i - 1] < 72
                && src[i + 1] < 72
                && mask[i - 1] == 0
                && mask[i + 1] == 0
            {
                continue;
            }
            let v = |k: usize| u16::from(tone[k]);
            tone[i] = ((v(i - 1) + v(i + 1) + v(i - w) + v(i + w) + 2 * v(i) + 3) / 6) as u8;
        }
    }
    tone
}

fn offsets(width: i32) -> Vec<i32> {
    let mut values = Vec::with_capacity(56);
    for r in [8, 12, 16, 24, 32, 40, 48, 56, 72, 96] {
        for d in [-1, 1, -width, width] {
            values.push(r * d);
        }
    }
    for r in [12, 20, 32, 48] {
        for d in [1 + width, 1 - width, width - 1, -width - 1] {
            values.push(r * d);
        }
    }
    values
}

struct Search<'a> {
    width: usize,
    gray: &'a [u8],
    target: Vec<u8>,
    reserved: Vec<u8>,
    pending: Vec<u8>,
    copy: Vec<u8>,
    shifts: Vec<i32>,
    adjacent: [i32; 8],
    donors: Vec<i32>,
    samples: Vec<isize>,
}

impl<'a> Search<'a> {
    fn new(src: &'a [u8], w: usize, mask: &[u8], order: &[usize]) -> Option<Self> {
        let mut guard = vec![0; src.len()];
        if !dilate_disk(mask, w, 6, &mut guard) {
            return None;
        }
        let mut samples = Vec::with_capacity(48);
        for y in -3..=3 {
            for x in -3..=3 {
                if x != 0 || y != 0 {
                    samples.push(y * w as isize + x);
                }
            }
        }
        let step = w as i32;
        Some(Self {
            width: w,
            gray: src,
            target: target(src, mask, w, order),
            reserved: guard,
            pending: mask.to_vec(),
            copy: src.to_vec(),
            shifts: vec![0; src.len()],
            adjacent: [1, -1, step, -step, step + 1, -step - 1, step - 1, 1 - step],
            donors: offsets(step),
            samples,
        })
    }

    #[inline]
    fn rank(&self, i: usize, d: i32, score: &mut u32, best: &mut i32) {
        let w = self.width;
        let k = i.wrapping_add_signed(d as isize);
        if d == 0 || k < 4 * w || k >= self.gray.len() - 4 * w || self.reserved[k] != 0 {
            return;
        }
        let x = k % w;
        if x < 4 || x >= w - 4 {
            return;
        }
        let vertical = (f64::from(d) / w as f64 + 0.5).floor().abs() as u32;
        let distance = x.abs_diff(i % w) as u32 + vertical;
        if distance > 108 {
            return;
        }
        let square = |x: u8, y: u8| u32::from(x.abs_diff(y)).pow(2);
        let mut cost = 100 * distance + 1200 * vertical + 2 * square(self.target[i], self.gray[k]);
        for &offset in &self.samples {
            let p = i.wrapping_add_signed(offset);
            if self.pending[p] != 0 {
                continue;
            }
            cost += square(self.copy[p], self.gray[k.wrapping_add_signed(offset)]);
            if cost >= *score {
                return;
            }
        }
        *score = cost;
        *best = d;
    }

    fn assign(&mut self, i: usize) {
        let mut score = u32::MAX;
        let mut best = 0;
        for delta in self.adjacent {
            let shift = self.shifts[i.wrapping_add_signed(delta as isize)];
            self.rank(i, shift, &mut score, &mut best);
        }
        if score > 250 {
            for &d in &self.donors {
                self.rank(i, d, &mut score, &mut best);
            }
        }
        if score > 25_000 {
            let guess = best;
            for d in self.adjacent {
                self.rank(i, guess + d, &mut score, &mut best);
            }
        }
        self.shifts[i] = best;
        self.copy[i] = if best == 0 {
            235
        } else {
            self.gray[i.wrapping_add_signed(best as isize)]
        };
        self.pending[i] = 0;
    }
}

pub fn patch(w: usize, src: &[u8], mask: &[u8], out: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if w < 9
        || image.height < 9
        || mask.len() != image.pixels.len()
        || mask.len() > 2_000_000
        || out.len() != src.len()
    {
        return None;
    }
    let sequence = order(mask, w)?;
    let gray: Vec<_> = image.pixels.iter().map(|p| p[1]).collect();
    let mut search = Search::new(&gray, w, mask, &sequence)?;
    for &i in sequence.iter().chain(sequence.iter().rev()) {
        search.assign(i);
    }
    out.copy_from_slice(src);
    for i in sequence {
        let value =
            (0.92 * f64::from(search.copy[i]) + 0.08 * f64::from(search.target[i])).round() as u8;
        out[4 * i..4 * i + 3].fill(value);
    }
    Some(1)
}
