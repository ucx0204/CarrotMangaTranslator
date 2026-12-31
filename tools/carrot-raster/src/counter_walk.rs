//! Letter counters. Span-fill exterior paper so an open sheet does not
//! need one queue entry and four neighbour tests per background pixel.
use crate::ocr::shape;

struct Paper<'a> {
    marks: &'a mut [u8],
    w: usize,
    queue: &'a mut [u32],
    tail: usize,
}

impl Paper<'_> {
    fn span(&mut self, i: usize) -> usize {
        let row = i / self.w * self.w;
        let mut lo = i;
        while lo > row && self.marks[lo - 1] == 0 {
            lo -= 1;
        }
        let mut hi = i + 1;
        while hi < row + self.w && self.marks[hi] == 0 {
            hi += 1;
        }
        self.marks[lo..hi].fill(1);
        // A one-pixel run needs only one slot. Longer runs pay for the
        // second slot out of their own length. Even combs fit the scratch.
        if hi > lo + 1 {
            self.queue[self.tail] = (hi - lo) as u32;
            self.tail += 1;
        }
        self.queue[self.tail] = (lo as u32) | (u32::from(hi > lo + 1) << 31);
        self.tail += 1;
        hi
    }
    fn adjacent(&mut self, mut x: usize, end: usize) {
        while x < end {
            if self.marks[x] == 0 {
                x = self.span(x);
            } else {
                x += 1;
            }
        }
    }
    fn outside(&mut self, seed: usize) {
        if self.marks[seed] != 0 {
            return;
        }
        self.span(seed);
        while self.tail > 0 {
            self.tail -= 1;
            let word = self.queue[self.tail];
            let lo = (word & 0x7fff_ffff) as usize;
            let hi = if word >> 31 == 0 {
                lo + 1
            } else {
                self.tail -= 1;
                lo + self.queue[self.tail] as usize
            };
            if lo >= self.w {
                self.adjacent(lo - self.w, hi - self.w);
            }
            if lo + self.w < self.marks.len() {
                self.adjacent(lo + self.w, hi + self.w);
            }
        }
    }
    fn enqueue(&mut self, p: usize) {
        if self.marks[p] == 0 {
            self.marks[p] = 1;
            self.queue[self.tail] = p as u32;
            self.tail += 1;
        }
    }
    fn counter(&mut self, first: usize) {
        let header = self.tail;
        self.tail += 1;
        let mut cursor = self.tail;
        self.enqueue(first);
        // Sampling uses every fifth point for some colour estimates.
        // Preserve breadth-first order, including ties, exactly.
        while cursor < self.tail {
            let i = self.queue[cursor] as usize;
            cursor += 1;
            self.enqueue(i - 1);
            self.enqueue(i + 1);
            self.enqueue(i - self.w);
            self.enqueue(i + self.w);
        }
        self.queue[header] = (self.tail - header - 1) as u32;
    }
}

/// Consume unmarked paper (0 -> 1). Preserve existing ink values. Enclosed
/// components are packed as length followed by pixel indices. Each component
/// has its own preceding marked pixel on the first row, paying for the length.
pub fn walk(width: usize, marks: &mut [u8], queue: &mut [u32]) -> Option<usize> {
    let n = marks.len();
    let height = shape(n, width)?;
    if queue.len() < n {
        return None;
    }
    if width < 3 || height < 3 {
        for v in marks {
            *v = (*v).max(1);
        }
        return Some(0);
    }
    let mut paper = Paper {
        marks,
        w: width,
        queue,
        tail: 0,
    };
    for i in 0..width {
        paper.outside(i);
        paper.outside(n - width + i);
    }
    for row in (width..n - width).step_by(width) {
        paper.outside(row);
        paper.outside(row + width - 1);
    }
    for i in width + 1..n - width - 1 {
        if paper.marks[i] == 0 {
            paper.counter(i);
        }
    }
    Some(paper.tail)
}

/// Visit ink that may extend to the crop boundary. A one-pixel frame
/// keeps the same four-neighbour order as an enclosed title island.
/// Recycle the queue per island and size it from actual ink coverage.
pub(crate) fn framed(
    width: usize,
    ink: &[u8],
    scratch: &mut [u8],
    mut visit: impl FnMut(&[u32]) -> Option<()>,
) -> Option<()> {
    let height = shape(ink.len(), width)?;
    let w = width + 2;
    if scratch.len() != (height + 2) * w {
        return None;
    }
    scratch[..w].fill(1);
    scratch[(height + 1) * w..].fill(1);
    let mut count = 0u32;
    for (row, src) in scratch[w..]
        .chunks_exact_mut(w)
        .zip(ink.chunks_exact(width))
    {
        row[0] = 1;
        row[w - 1] = 1;
        for (p, &value) in row[1..].iter_mut().zip(src) {
            *p = u8::from(value < 128);
            count += u32::from(value >= 128);
        }
    }
    let mut queue = Vec::new();
    queue.try_reserve_exact(count as usize + 1).ok()?;
    queue.resize(count as usize + 1, 0);
    let mut paper = Paper {
        marks: scratch,
        w,
        queue: &mut queue,
        tail: 0,
    };
    for i in w + 1..w * (height + 1) - 1 {
        if paper.marks[i] != 0 {
            continue;
        }
        paper.tail = 0;
        paper.counter(i);
        visit(&paper.queue[1..paper.tail])?;
    }
    Some(())
}
