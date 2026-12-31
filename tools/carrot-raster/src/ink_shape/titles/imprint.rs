//! Newspaper-style colour stripes and the smaller outlined bylines below
//! them. The lower scan needs only one bit per outlined pixel.
use crate::{
    Rect,
    dialogue::packed::PackedRows,
    letter_art::bands::light,
    rgba::{Pair, Pixel, spread},
    white_halo::range,
};

pub mod paint;

const DARK: u8 = 4;
const BLANK: u8 = 5;
type Line = [u32; 5];

fn pigment(p: &Pixel) -> u8 {
    let (lo, hi) = range(p);
    let v = light(p);
    if hi - lo < 44 {
        return if v < 108 * 4 { DARK } else { BLANK };
    }
    if v < 97 * 4 {
        3
    } else if p[0].saturating_add(10) >= p[1].max(p[2]) {
        0
    } else if p[1] >= p[2] {
        1
    } else {
        2
    }
}
fn delta(pair: &Pair, i: usize) -> u8 {
    let &[r, g, b, _] = &pair.paper[i];
    spread(&pair.art.pixels[i], [r, g, b])
}

struct Run {
    y: usize,
    end: usize,
    tag: u8,
}
impl Run {
    fn height(&self) -> usize {
        self.end - self.y
    }

    fn span(&self, cols: &mut [u32]) -> Line {
        let floor = if self.tag == DARK {
            0.
        } else {
            self.height() as f64 * 0.17
        };
        let mut size = 0;
        for col in cols.iter_mut() {
            if f64::from(*col) < floor {
                *col = 0;
            }
            size += *col;
        }
        let at = |q: f64| {
            let mut target = f64::from(size) * q;
            for (x, &count) in cols.iter().enumerate() {
                if target < f64::from(count) {
                    return x as u32;
                }
                target -= f64::from(count);
            }
            0
        };
        let trim = if self.tag == 3 { 0.04 } else { 0.009 };
        let x = at(trim);
        [
            x,
            self.y as u32,
            at(1. - trim) - x + 1,
            self.height() as u32,
            u32::from(self.tag),
        ]
    }
}

fn stripes(tags: &[u8], minimum: f64) -> Vec<Run> {
    let mut runs: Vec<Run> = Vec::new();
    let mut y = 0;
    while y < tags.len() {
        let tag = tags[y];
        let start = y;
        while y < tags.len() && tags[y] == tag {
            y += 1;
        }
        if tag == BLANK || (minimum >= 9. && y - start < 2) {
            continue;
        }
        if let Some(last) = runs.last_mut()
            && last.tag == tag
            && (start - last.end) as f64 <= 2f64.max(minimum * 0.25)
        {
            last.end = y;
        } else {
            runs.push(Run {
                y: start,
                end: y,
                tag,
            });
        }
    }
    runs.retain(|row| row.height() as f64 >= minimum);
    runs
}

fn row_types(pair: &Pair) -> Option<Vec<u8>> {
    let w = pair.art.width;
    let mut rows = vec![[0u32; 5]; pair.art.height];
    let mut peak = 0;
    for (y, row) in rows.iter_mut().enumerate() {
        for i in y * w..(y + 1) * w {
            if delta(pair, i) < 36 {
                continue;
            }
            let k = pigment(&pair.art.pixels[i]);
            if k != BLANK {
                row[k as usize] += 1;
            }
        }
        peak = peak.max(row[..4].iter().sum::<u32>());
    }
    if f64::from(peak) < w as f64 * 0.125 {
        return None;
    }
    let cut = 5f64.max(f64::from(peak) * 0.067);
    Some(
        rows.into_iter()
            .map(|row| {
                if f64::from(row[..4].iter().sum::<u32>()) < cut {
                    return if f64::from(row[4]) > w as f64 * 0.065 {
                        DARK
                    } else {
                        BLANK
                    };
                }
                let mut best = 0;
                for i in 1..4 {
                    if row[i] > row[best] {
                        best = i;
                    }
                }
                best as u8
            })
            .collect(),
    )
}

fn masthead(pair: &Pair) -> Option<(usize, Vec<Line>)> {
    let w = pair.art.width;
    let h = pair.art.height as f64;
    let tags = row_types(pair)?;
    let top = tags.iter().rposition(|&v| v < DARK)? + 1;
    if (top as f64) < h * 0.31 || top as f64 > h * 0.75 {
        return None;
    }
    let runs = stripes(&tags[..top], 9f64.max(h * 0.058));
    if !(2..=4).contains(&runs.len())
        || runs[0].y as f64 > h * 0.21
        || runs
            .windows(2)
            .any(|r| (r[1].y - r[0].end) as f64 > h * 0.08)
    {
        return None;
    }
    let mut cols = vec![0u32; w];
    let mut lines = Vec::with_capacity(runs.len());
    for run in runs {
        cols.fill(0);
        let mut mass = 0;
        for y in run.y..run.end {
            for (x, col) in cols.iter_mut().enumerate() {
                let i = y * w + x;
                if delta(pair, i) >= 36 && pigment(&pair.art.pixels[i]) != BLANK {
                    *col += 1;
                    mass += 1;
                }
            }
        }
        let line = run.span(&mut cols);
        let (dx, dy) = (f64::from(line[2]), f64::from(line[3]));
        if dx < w as f64 * 0.16
            || dx < dy * 1.8
            || (run.tag == DARK && f64::from(mass) < dx * dy * 0.5)
        {
            return None;
        }
        lines.push(line);
    }
    Some((top, lines))
}

// A dark letter over a black plate can be proved only by a removed rim.
// On either side, stop at the first light pixel, changed or unchanged.
fn outlined(pair: &Pair, i: usize, step: usize, radius: usize) -> bool {
    let flank = |before: bool| {
        for j in 1..=radius {
            let k = if before { i - j * step } else { i + j * step };
            if light(&pair.art.pixels[k]) > 194 * 4 {
                return 1 + u8::from(delta(pair, k) >= 33);
            }
        }
        0
    };
    let a = flank(true);
    if a == 0 {
        return false;
    }
    let b = flank(false);
    b > 0 && (a + b > 2 || delta(pair, i) >= 36)
}

fn bylines(pair: &Pair, top: usize) -> Vec<Line> {
    let (w, h) = (pair.art.width, pair.art.height);
    let radius = 3usize.max((w.min(h) as f64 * 0.02).ceil() as usize);
    let mut points = PackedRows::<0>::new(w, h - top);
    let mut stats = vec![[0u32; 2]; h];
    let pixels = pair.art.pixels;
    let mut max_edges = 0;
    let mut max_count = 0;
    for (y, [count, edges]) in stats.iter_mut().enumerate().take(h - radius).skip(top) {
        for x in radius..w - radius {
            let i = y * w + x;
            if pigment(&pixels[i]) != DARK {
                continue;
            }
            let horizontal = outlined(pair, i, 1, radius);
            if !horizontal && !outlined(pair, i, w, radius) {
                continue;
            }
            *edges += u32::from(horizontal && light(&pixels[i - 1]) > 105 * 4);
            *count += 1;
            points.mark(y - top, x, 1, |_, _| {});
        }
        max_edges = max_edges.max(*edges);
        max_count = max_count.max(*count);
    }
    let cut = 4f64.max(f64::from(max_edges) * 0.235);
    let mass = 5f64.max(f64::from(max_count) * 0.22);
    let tags: Vec<_> = stats
        .into_iter()
        .map(|[n, edges]| {
            if f64::from(n) >= mass && f64::from(edges) >= cut {
                DARK
            } else {
                BLANK
            }
        })
        .collect();
    let mut cols = vec![0; w];
    stripes(&tags, 7f64.max(h as f64 * 0.028))
        .into_iter()
        .map(|run| {
            cols.fill(0);
            let window = Rect {
                x: 0,
                y: run.y,
                w,
                h: run.height(),
            };
            points.visit(
                window,
                |dy, j| points.line(run.y - top + dy)[j],
                |x, _| cols[x] += 1,
            );
            run.span(&mut cols)
        })
        .collect()
}

/// First output word is the number of heading stripes. The rest hold
/// heading lines followed by bylines, without any image-sized outputs.
pub fn scan(w: usize, src: &[u8], clean: &[u8], out: &mut [u32]) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let (heading, rest) = out.split_first_mut()?;
    let (rows, tail) = rest.as_chunks_mut::<5>();
    if !tail.is_empty() {
        return None;
    }
    if w < 140 || pair.art.height < 130 {
        return Some(0);
    }
    let Some((top, lines)) = masthead(&pair) else {
        return Some(0);
    };
    let foot = bylines(&pair, top);
    if foot.len() < 2 {
        return Some(0);
    }
    let n = lines.len() + foot.len();
    let dest = rows.get_mut(..n)?;
    *heading = lines.len() as u32;
    dest[..lines.len()].copy_from_slice(&lines);
    dest[lines.len()..].copy_from_slice(&foot);
    Some(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_seam_does_not_change_the_imprint_colour() {
        let mut tags = [1u8; 25];
        tags[7] = 2;
        tags[8] = BLANK;
        tags[12..15].fill(BLANK);
        let runs = stripes(&tags, 9.);
        assert_eq!(
            runs.iter().map(|r| (r.y, r.end, r.tag)).collect::<Vec<_>>(),
            [(0, 12, 1), (15, 25, 1)]
        );
    }

    #[test]
    fn equal_pigment_areas_follow_scan_order() {
        let mut src = [255; 16 * 16 * 4];
        let paper = src;
        src[4 * 29..4 * 29 + 3].copy_from_slice(&[170, 35, 37]);
        src[4 * 33..4 * 33 + 3].copy_from_slice(&[21, 25, 178]);
        let mut out = [0.; 6];
        assert_eq!(
            paint::inks(16, &src, &paper, &[1, 3], &[0., 16.], &mut out),
            Some(1)
        );
        assert_eq!(out[..3], [170., 35., 37.]);
        assert!(paint::inks(16, &src, &paper, &[15, 3], &[0., 16.], &mut out).is_none());
        assert!(paint::inks(16, &src, &paper, &[1, 3], &[0., f64::NAN], &mut out).is_none());
    }
}
