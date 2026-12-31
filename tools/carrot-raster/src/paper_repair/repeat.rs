//! Find a complete repeat strictly outside the OCR rectangle, or a smooth
//! two-axis surface supported by all four edges. The inexpensive probe
//! returns candidate periods only. Most pages fail there without allocating
//! a mask or a colour plane. A successful patch stores just one period.
use super::letter_body;
use crate::{
    Neighbors, Rect,
    components::scan,
    dialogue::{compact, detached, repeated},
    rgba::{Image, Pixel, Rgb},
};

const SURFACE: usize = 4;
const MODES: usize = 5;

#[derive(Clone, Copy)]
struct Field<'a> {
    image: Image<'a>,
    word: Rect,
}

impl<'a> Field<'a> {
    fn read(width: usize, bitmap: &'a [u8], words: &[u32]) -> Option<Self> {
        let image = Image::new(width, bitmap)?;
        let word = Rect::read(words)?;
        if !word.inside(width, image.height) || word.pixels()? > 260_000 || word.w.min(word.h) < 18
        {
            return None;
        }
        Some(Self { image, word })
    }

    fn pixel(self, x: usize, y: usize) -> Pixel {
        self.image.pixels[(self.word.y + y) * self.image.width + self.word.x + x]
    }

    fn smooth_edge(self, first: usize, step: usize, n: usize) -> bool {
        let pixels = self.image.pixels;
        let (mut lo, mut hi) = (255, 0);
        let mut previous = pixels[first];
        for i in 0..=n {
            let p = pixels[first + i * step];
            if p[3] != 255 || (0..3).any(|c| p[c].abs_diff(previous[c]) > 2) {
                return false;
            }
            lo = lo.min(p[1]);
            hi = hi.max(p[1]);
            previous = p;
        }
        hi - lo >= 3
    }

    fn corners(self) -> Option<[usize; 4]> {
        let r = self.word;
        let stride = self.image.width;
        if r.w * r.h > 65_536
            || r.x == 0
            || r.y == 0
            || r.x + r.w >= stride
            || r.y + r.h >= self.image.height
        {
            return None;
        }
        let a = (r.y - 1) * stride + r.x - 1;
        let b = a + r.w + 1;
        let c = a + (r.h + 1) * stride;
        let d = c + r.w + 1;
        (self.smooth_edge(a, 1, r.w + 1)
            && self.smooth_edge(c, 1, r.w + 1)
            && self.smooth_edge(a, stride, r.h + 1)
            && self.smooth_edge(b, stride, r.h + 1))
        .then_some([a, b, c, d])
    }

    fn surface(self, pixels: &mut [Rgb]) -> bool {
        let Some([a, b, c, d]) = self.corners() else {
            return false;
        };
        let src = self.image.pixels;
        for (i, target) in pixels.iter_mut().enumerate() {
            let dx = i % self.word.w + 1;
            let dy = (i / self.word.w + 1) * self.image.width;
            let original = src[a + dx + dy];
            if original[3] != 255 {
                return false;
            }
            let mut error = 0;
            for (channel, value) in target.iter_mut().enumerate() {
                let v = |p: usize| i16::from(src[p][channel]);
                let top = v(a + dx);
                let bottom = v(c + dx);
                let left = v(a + dy);
                let right = v(b + dy);
                let nw = top + left - v(a);
                let ne = top + right - v(b);
                let sw = bottom + left - v(c);
                let se = bottom + right - v(d);
                if nw.max(ne).max(sw).max(se) - nw.min(ne).min(sw).min(se) > 2 {
                    return false;
                }
                let estimate = (nw + ne + sw + se + 2) / 4;
                if !(5..=250).contains(&estimate) {
                    return false;
                }
                *value = estimate as u8;
                error = error.max(original[channel].abs_diff(*value));
            }
            if error <= 1 {
                target.copy_from_slice(&original[..3]);
            }
        }
        true
    }
}

#[derive(Clone, Copy)]
struct Lines<'a> {
    field: Field<'a>,
    columns: bool,
    centered: bool,
    length: usize,
    count: usize,
    room: usize,
}

impl<'a> Lines<'a> {
    fn new(field: Field<'a>, mode: usize) -> Self {
        let r = field.word;
        let columns = mode == 1 || mode == 3;
        let (length, count, room) = if columns {
            (r.h, r.w, r.x.min(field.image.width - r.x - r.w))
        } else {
            (r.w, r.h, r.y.min(field.image.height - r.y - r.h))
        };
        Self {
            field,
            columns,
            centered: mode == 2 || mode == 3,
            length,
            count,
            room,
        }
    }

    fn periods(self) -> std::ops::RangeInclusive<usize> {
        let room = if self.centered {
            self.room * 2
        } else {
            self.room.saturating_sub(1)
        };
        let first = if self.centered { 4 } else { 1 };
        first..=room.min(24).min(self.count / 3)
    }

    // All callers enter through periods(). This bounds the donor and the
    // two verification strips even at the edge of the page.
    fn donor(self, period: usize, row: isize) -> isize {
        let p = period as isize;
        if self.centered {
            (row + p / 2) % p - p / 2
        } else {
            (row + 1) % p - 1 - p
        }
    }

    #[inline]
    fn at(self, row: isize, pos: usize) -> Pixel {
        let r = self.field.word;
        let (x, y) = if self.columns {
            ((r.x as isize + row) as usize, r.y + pos)
        } else {
            (r.x + pos, (r.y as isize + row) as usize)
        };
        self.field.image.pixels[y * self.field.image.width + x]
    }

    fn matching_line(self, period: usize, row: isize) -> bool {
        let other = self.donor(period, row);
        (0..self.length).all(|x| {
            let donor = self.at(other, x);
            donor[3] == 255 && donor == self.at(row, x)
        })
    }

    fn matches(self, period: usize) -> bool {
        let shift = if self.centered {
            period.div_ceil(2) as isize + 1
        } else {
            0
        };
        if !self.matching_line(period, shift - 1)
            || !self.matching_line(period, shift)
            || !(-1..=period as isize)
                .all(|j| self.matching_line(period, self.count as isize + j - shift))
        {
            return false;
        }
        for row in 1..self.count as isize - 1 {
            let donor = self.donor(period, row);
            for x in 0..4 {
                let end = self.length - 1 - x;
                if self.at(row, x) != self.at(donor, x) || self.at(row, end) != self.at(donor, end)
                {
                    return false;
                }
            }
        }
        true
    }

    fn copy(self, period: usize, pixels: &mut [Rgb]) -> bool {
        if !self.periods().contains(&period) || !self.matches(period) {
            return false;
        }
        for (row, line) in pixels.chunks_exact_mut(self.length).enumerate() {
            let donor = self.donor(period, row as isize);
            for (x, p) in line.iter_mut().enumerate() {
                p.copy_from_slice(&self.at(donor, x)[..3]);
            }
        }
        true
    }

    fn local(self, row: usize, pos: usize) -> usize {
        if self.columns {
            pos * self.count + row
        } else {
            row * self.length + pos
        }
    }

    fn coverage(self, period: usize, pixels: &[Rgb], data: &mut [u8]) -> Option<Ink> {
        let mut ink = Ink {
            polarity: 0,
            separation: 255,
            marked: 0,
            solid: 0,
        };
        for row in 0..self.count {
            let start = (row % period) * self.length;
            let mut gaps = 0;
            for (pos, &guide) in pixels[start..start + self.length].iter().enumerate() {
                let p = self.at(row as isize, pos);
                let mark = &mut data[self.local(row, pos)];
                if p[3] == 255 && p[..3] == guide {
                    *mark = 0;
                    gaps += 1;
                } else {
                    *mark = ink.classify(p, guide)?;
                }
            }
            if (gaps as f64) < self.length as f64 * 0.15 {
                return None;
            }
        }
        Some(ink)
    }

    fn edges(self, period: usize, pixels: &[Rgb], data: &mut [u8]) -> bool {
        let r = self.field.word;
        for (i, &v) in data.iter().enumerate() {
            if v != 2 {
                continue;
            }
            let x = i % r.w;
            let y = i / r.w;
            if x < 2 || y < 2 || x + 2 >= r.w || y + 2 >= r.h {
                return false;
            }
            let (row, pos) = if self.columns { (x, y) } else { (y, x) };
            let guide = pixels[(row % period) * self.length + pos];
            let source = self.field.pixel(x, y);
            let adjacent = (y - 2..=y + 2).any(|v| {
                (x - 2..=x + 2).any(|u| {
                    data[v * r.w + u] == 1 && blended(source, guide, self.field.pixel(u, v))
                })
            });
            if !adjacent {
                return false;
            }
        }
        // Do not let an edge support another edge in this pass.
        for p in data {
            *p = u8::from(*p != 0);
        }
        true
    }
}

struct Ink {
    polarity: i16,
    separation: i16,
    marked: usize,
    solid: usize,
}

impl Ink {
    fn classify(&mut self, p: Pixel, guide: Rgb) -> Option<u8> {
        self.marked += 1;
        let lo = p[0].min(p[1]).min(p[2]);
        let hi = p[0].max(p[1]).max(p[2]);
        if p[3] != 255 || hi - lo > 4 {
            return Some(2);
        }
        let diff = |c: usize| i16::from(p[c]) - i16::from(guide[c]);
        let sign = if hi <= 40 && (0..3).all(|c| diff(c) <= -16) {
            -1
        } else if lo >= 215 && (0..3).all(|c| diff(c) >= 16) {
            1
        } else {
            return Some(2);
        };
        if self.polarity * sign < 0 {
            return None;
        }
        self.polarity = sign;
        self.solid += 1;
        self.separation = self.separation.min(sign * i16::from(p[1]));
        Some(1)
    }
}

fn blended(source: Pixel, paper: Rgb, ink: Pixel) -> bool {
    if source[3] != 255 {
        return false;
    }
    let mut dot = 0.;
    let mut energy = 0.;
    let contrast = |c: usize| f64::from(ink[c]) - f64::from(paper[c]);
    for c in 0..3 {
        dot += contrast(c) * (f64::from(source[c]) - f64::from(paper[c]));
        energy += contrast(c) * contrast(c);
    }
    if energy < 768. || dot <= 0. || dot >= energy {
        return false;
    }
    let opacity = dot / energy;
    (0..3).all(|c| {
        let predicted = f64::from(paper[c]) + opacity * contrast(c);
        (f64::from(source[c]) - predicted).abs() <= 2.
    })
}

fn lettering(word: Rect, data: &[u8]) -> Option<bool> {
    let mut work = data.to_vec();
    let mut marks = Vec::new();
    let mut letters = 0;
    let mut valid = true;
    scan(&mut work, word.w, Neighbors::Eight, 1, |p, _| {
        valid &= p.area >= 3 && detached(p, word, word);
        if valid {
            letters += usize::from(letter_body(p));
            if compact(p) {
                marks.push(p);
            }
        }
        Some(())
    })?;
    Some(valid && letters >= 3 && !repeated(&marks))
}

/// Probe the shortest period on each axis. The last slot is for smooth
/// two-axis paper and contains its full height if the four edges qualify.
pub fn periods(width: usize, src: &[u8], words: &[u32], choices: &mut [u32]) -> Option<usize> {
    let field = Field::read(width, src, words)?;
    if words.len() != 4 || choices.len() != MODES {
        return None;
    }
    for (mode, size) in choices.iter_mut().enumerate().take(SURFACE) {
        let lines = Lines::new(field, mode);
        *size = lines.periods().find(|&p| lines.matches(p)).unwrap_or(0) as u32;
    }
    choices[SURFACE] = if field.corners().is_some() {
        field.word.h as u32
    } else {
        0
    };
    Some(usize::from(choices.iter().any(|&p| p != 0)))
}

/// A rejected patch is discarded by the host before trying the next mode.
pub fn patch(
    width: usize,
    src: &[u8],
    words: &[u32],
    data: &mut [u8],
    values: &mut [u8],
) -> Option<usize> {
    let field = Field::read(width, src, words)?;
    let &[_, _, _, _, mode, period] = words else {
        return None;
    };
    let (mode, period) = (mode as usize, period as usize);
    let lines = Lines::new(field, mode);
    let (pixels, tail) = values.as_chunks_mut::<3>();
    if mode >= MODES
        || period == 0
        || period > lines.count
        || data.len() != field.word.pixels()?
        || !tail.is_empty()
        || pixels.len() != period * lines.length
    {
        return None;
    }
    if mode == SURFACE {
        if period != field.word.h {
            return None;
        }
        if !field.surface(pixels) {
            return Some(0);
        }
    } else if !lines.copy(period, pixels) {
        return None;
    }
    let Some(ink) = lines.coverage(period, pixels, data) else {
        return Some(0);
    };
    let n = data.len() as f64;
    if (ink.marked as f64) < 0.02 * n
        || ink.marked as f64 > 0.48 * n
        || 3 * ink.solid < ink.marked
        || (ink.solid < ink.marked && !lines.edges(period, pixels, data))
        || !lettering(field.word, data)?
        || pixels
            .iter()
            .any(|p| ink.separation - ink.polarity * i16::from(p[1]) < 12)
    {
        return Some(0);
    }
    Some(1)
}
