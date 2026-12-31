//! Dotted stock can be present even when a narrow paper sample was flat.
//! Require two independent dotted margins and agreement away from the text.
use crate::{pattern::Frame, stroke::frames, windows::Rect};

fn margin(page: Frame<'_>, x: usize, word: Rect) -> bool {
    let (mut dark, mut white) = (0usize, 0usize);
    for y in word.rows() {
        for u in x..x + 8 {
            let value = page.pixel(u, y)[0];
            dark += usize::from(value < 148);
            white += usize::from(value > 240);
        }
    }
    let n = 8. * word.h as f64;
    dark as f64 > 0.012 * n && (dark as f64) < 0.18 * n && white as f64 > n * 0.6
}

pub fn margins(stride: usize, bitmap: &[u8], pixels: &[u8], plan: &[u32]) -> Option<usize> {
    let frame = Rect::read(plan)?;
    let target = Rect::read(plan.get(4..)?)?;
    let n = frame.pixels()?;
    if frame.w < 16
        || n > 65536
        || pixels.len() != 3 * n
        || frame.intersection(target) != Some(target)
    {
        return None;
    }
    let page = Frame::view(bitmap, stride, frame.w, n)?;
    let local = Rect {
        y: target.y - frame.y,
        ..target
    };
    Some(usize::from(
        margin(page, 0, local)
            && margin(page, frame.w - 8, local)
            && pixels.iter().all(|&v| v >= 238),
    ))
}

struct Window<'a> {
    rect: Rect,
    mask: &'a [u8],
}
impl<'a> Window<'a> {
    fn read(words: &[u32], mask: &'a [u8]) -> Option<Self> {
        let rect = Rect::read(words)?;
        (rect.pixels() == Some(mask.len())).then_some(Self { rect, mask })
    }
    fn has(&self, x: usize, y: usize) -> bool {
        self.rect.contains(x, y, 0)
            && self.mask[(y - self.rect.y) * self.rect.w + x - self.rect.x] != 0
    }
}

struct Column<'a> {
    gray: &'a [u8],
    predicted: &'a [u8],
    distance: &'a [f32],
    frame: Rect,
    word: Rect,
    owner: Window<'a>,
    balloon: Window<'a>,
    level: f64,
    radius: f64,
    text: [f64; 4],
}

impl Column<'_> {
    fn agrees(&self) -> bool {
        let (mut count, mut dark) = (0usize, 0usize);
        let (mut error, mut sum, mut seen, mut paper) = (0., 0., 0., 0.);
        for y in self.word.rows() {
            for i in self.frame.row(y, self.word) {
                if f64::from(self.distance[i]) <= self.radius {
                    continue;
                }
                let a = f64::from(self.gray[i]) - self.level;
                let b = f64::from(self.predicted[i]) - self.level;
                if (a - b).abs() > 88. {
                    return false;
                }
                count += 1;
                dark += usize::from(self.gray[i] < 150);
                error += (a - b).abs();
                sum += a * b;
                seen += a * a;
                paper += b * b;
            }
        }
        count >= 700
            && dark >= 25
            && error < 8. * count as f64
            && sum > 0.96 * (seen * paper).sqrt()
    }

    fn inside(&self, x: usize, y: usize) -> bool {
        let [left, top, right, bottom] = self.text;
        let (cx, cy) = (x as f64 + 0.5, y as f64 + 0.5);
        cx >= left && cx < right && cy >= top && cy < bottom && self.word.contains(x, y, 0)
    }

    fn paint(&self, selected: &[u8], out: &mut [u8], pixels: &mut [u8]) -> bool {
        let (mut holes, mut ink, mut dark) = (0usize, 0usize, 0usize);
        out.fill(0);
        pixels.fill(0);
        for (i, pixel) in pixels.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            let d = f64::from(self.distance[i]);
            if d > self.radius {
                continue;
            }
            let x = self.frame.x + i % self.frame.w;
            let y = self.frame.y + i / self.frame.w;
            if !self.inside(x, y) {
                if d == 0. {
                    return false;
                }
                continue;
            }
            if !self.owner.has(x, y) || !self.balloon.has(x, y) {
                return false;
            }
            let v = self.gray[i];
            let tone = self.predicted[i];
            if d == 0. {
                ink += 1;
                dark += usize::from(v < 145);
            }
            if tone.abs_diff(v) > 8 && (selected[i] != 0 || v >= 218 && v > tone.saturating_add(12))
            {
                holes += usize::from(v >= 225 && tone < 150);
                out[i] = 1;
                pixel.fill(tone);
            }
        }
        ink >= 120
            && dark as f64 >= 0.63 * ink as f64
            && holes as f64 > 28f64.max(0.035 * ink as f64)
    }
}

pub fn restore(
    width: usize,
    (gray, predicted, selected): (&[u8], &[u8], &[u8]),
    (owned, bubble): (&[u8], &[u8]),
    distance: &[f32],
    rects: &[u32],
    params: &[f64],
    (out, pixels): (&mut [u8], &mut [u8]),
) -> Option<usize> {
    let n = gray.len();
    if n > 65536
        || n != predicted.len()
        || n != selected.len()
        || n != distance.len()
        || n != out.len()
        || 3 * n != pixels.len()
    {
        return None;
    }
    let (frame, word) = frames(width, n, rects.get(..8)?)?;
    let owner = Window::read(rects.get(8..)?, owned)?;
    let balloon = Window::read(rects.get(12..)?, bubble)?;
    let &[left, top, right, bottom, radius, level] = params else {
        return None;
    };
    if frame.intersection(word) != Some(word) || !params.iter().all(|v| v.is_finite()) {
        return None;
    }
    let column = Column {
        gray,
        predicted,
        distance,
        frame,
        word,
        owner,
        balloon,
        radius,
        level,
        text: [left, top, right, bottom],
    };
    Some(usize::from(
        column.agrees() && column.paint(selected, out, pixels),
    ))
}
