//! Shared passes over enclosed strokes of titles and sound effects.
//! The same BFS order is returned as in counter_walk so subsampling
//! an island has exactly the same phase on both backends.
use crate::{
    components::plane,
    counter_walk::walk,
    ocr::shape,
    rgba::{Image, Pixel},
    sound_separation::near_gray,
};

#[derive(Default)]
struct Bounds {
    min_x: usize,
    min_y: usize,
    max_x: usize,
    max_y: usize,
    x: u64,
    y: u64,
}

impl Bounds {
    fn new() -> Self {
        Self {
            min_x: usize::MAX,
            min_y: usize::MAX,
            ..Self::default()
        }
    }
    fn add(&mut self, x: usize, y: usize) {
        self.min_x = self.min_x.min(x);
        self.min_y = self.min_y.min(y);
        self.max_x = self.max_x.max(x);
        self.max_y = self.max_y.max(y);
        self.x += x as u64;
        self.y += y as u64;
    }
    fn width(&self) -> usize {
        self.max_x + 1 - self.min_x
    }
    fn height(&self) -> usize {
        self.max_y + 1 - self.min_y
    }
    fn record(&self, offset: usize, count: usize) -> [f64; 8] {
        [
            self.min_x as f64,
            self.min_y as f64,
            self.width() as f64,
            self.height() as f64,
            self.x as f64 / count as f64,
            self.y as f64 / count as f64,
            offset as f64,
            count as f64,
        ]
    }
}

pub fn islands(
    w: usize,
    mask: &[u8],
    limit: &[f64],
    queue: &mut [u32],
    records: &mut [f64],
) -> Option<usize> {
    let &[minimum] = limit else {
        return None;
    };
    shape(mask.len(), w)?;
    if !minimum.is_finite() || records.is_empty() || !records.len().is_multiple_of(8) {
        return None;
    }
    let mut marks = plane(mask.len())?;
    for (&v, m) in mask.iter().zip(&mut marks) {
        *m = u8::from(v < 128);
    }
    let words = walk(w, &mut marks, queue)?;
    let mut rows = records.as_chunks_mut::<8>().0.iter_mut();
    let (mut at, mut count) = (0, 0);
    while at < words {
        let n = queue[at] as usize;
        at += 1;
        if n as f64 >= minimum {
            let out = rows.next()?;
            let mut b = Bounds::new();
            for &p in &queue[at..at + n] {
                b.add(p as usize % w, p as usize / w);
            }
            out.copy_from_slice(&b.record(at, n));
            count += 1;
        }
        at += n;
    }
    Some(count)
}

pub fn ink(w: usize, src: &[u8], marks: &mut [u8], stats: &mut [u32]) -> Option<usize> {
    let img = Image::new(w, src)?;
    if stats.len() != 2 {
        return None;
    }
    stats.copy_from_slice(&classify::<false>(img, marks)?);
    Some(1)
}

/// The interior scan consumes paper. The counter walker consumes ink.
/// Write in the requested polarity directly, including for coloured pages.
pub(crate) fn classify<const PAPER: bool>(img: Image, marks: &mut [u8]) -> Option<[u32; 2]> {
    if marks.len() != img.pixels.len() {
        return None;
    }
    let (mut color, mut dark) = (0, 0);
    if img.pixels.chunks(1024).all(near_gray) {
        for (p, m) in img.pixels.iter().zip(marks) {
            dark += u32::from(p[1] < 125);
            *m = u8::from((p[1] < 125) != PAPER) * 255;
        }
        return Some([0, dark]);
    }
    for (&[r, g, b, _], m) in img.pixels.iter().zip(marks) {
        color += u32::from(r.max(g).max(b) - r.min(g).min(b) > 40);
        dark += u32::from(g < 125);
        *m = u8::from((g < 125) != PAPER) * 255;
    }
    Some([color, dark])
}

/// Counter compactness uses the true four-way perimeter. Other
/// counters already visited are marked 1, never 255.
pub fn shape_stats(
    w: usize,
    src: &[u8],
    marks: &[u8],
    indices: &[u32],
    out: &mut [u32],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    if marks.len() != image.pixels.len()
        || out.len() != 3
        || indices.is_empty()
        || indices.len() > marks.len()
    {
        return None;
    }
    let (mut white, mut perimeter) = (0, 0);
    let mut b = Bounds::new();
    for &p in indices {
        let i = p as usize;
        if i < w || i + w >= marks.len() {
            return None;
        }
        b.add(i % w, i / w);
        if image.pixels[i][1] > 235 {
            white += 1;
        }
        for u in [i - 1, i + 1, i - w, i + w] {
            perimeter += u32::from(marks[u] == 255);
        }
    }
    out.copy_from_slice(&[white, perimeter, (b.width() * b.height()) as u32]);
    Some(1)
}

fn fine_detail(pixels: &[Pixel], i: usize, w: usize) -> bool {
    let around = [i - 2, i + 2, i - w * 2, i + w * 2]
        .into_iter()
        .map(|j| u16::from(pixels[j][1]))
        .sum::<u16>();
    (4 * u16::from(pixels[i][1])).abs_diff(around) > 200
}

pub fn printed_stroke(w: usize, src: &[u8], indices: &[u32], out: &mut [f64]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if out.len() != 6 || indices.len() > image.pixels.len() || indices.is_empty() {
        return None;
    }
    let mut moments = [0.0; 6];
    for &p in indices {
        let i = p as usize;
        if i >= image.pixels.len() {
            return None;
        }
        let (x, y) = (i % w, i / w);
        let (a, b) = (x as f64, y as f64);
        moments[0] += a;
        moments[1] += b;
        moments[2] += a * a;
        moments[3] += a * b;
        moments[4] += b * b;
        if x >= 2 && x + 2 < w && y >= 2 && y + 2 < image.height && fine_detail(image.pixels, i, w)
        {
            moments[5] += 1.0;
        }
    }
    out.copy_from_slice(&moments);
    Some(1)
}

pub fn printed_negatives(w: usize, src: &[u8], mask: &mut [u8]) -> Option<usize> {
    let image = Image::new(w, src)?;
    if image.pixels.len() != mask.len() {
        return None;
    }
    for (p, v) in image.pixels.iter().zip(mask) {
        *v = if p[1] < 110 { 255 } else { 0 };
    }
    Some(1)
}
