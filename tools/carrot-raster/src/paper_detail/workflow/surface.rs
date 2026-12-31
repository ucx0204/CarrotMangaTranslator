//! Measure the stock under the detector, retaining the original tie order
//! and upper order statistics without sorting every row and column.
use super::{Field, Stock};
use crate::{
    masks::dilate_disk,
    rgba::{Channels, bin, order_index, spread},
};

pub(super) fn measure(
    f: &Field<'_>,
    previous: bool,
    ink: &mut [u8],
    nearby: &mut [u8],
    colours: &mut [[u8; 3]],
) -> Option<Stock> {
    let r = f.word;
    let area = r.w * r.h;
    if f.gray.is_empty() {
        // A failed neutral probe can also mean transparency. Check the
        // entire measured rectangle before sampling coloured paper.
        if (0..f.mark.len()).any(|i| f.at(i)[3] != 255) {
            return None;
        }
        if let Some(solid) = panel_colour(f) {
            colours[0] = solid;
            return Some(Stock::Solid);
        }
        if side_colours(f, colours) {
            return Some(Stock::Strips);
        }
        return (!previous && area <= 64_000).then_some(Stock::Lit);
    }
    let (mut black, mut gray) = (0, 0);
    for i in f.word_indices() {
        match f.gray[i] {
            0..=18 => black += 1,
            19..=189 => gray += 1,
            _ => (),
        }
    }
    if black as f64 > 0.6 * area as f64 {
        return Some(Stock::Reverse);
    }
    if gray as f64 > 0.35 * area as f64
        && r.w >= 32
        && (30..=4096).contains(&r.h)
        && let Some(rows) = ramp_rows(f)
        && let Some(matched) = ramp_ink(f, &rows, ink, nearby)
    {
        if outlined_ramp_ink(f, &rows, ink, matched) {
            return None;
        }
        return Some(Stock::Ramp(rows));
    }
    if r.h >= 2 * r.w && rule_profile(f, colours) {
        return Some(Stock::Rule);
    }
    Some(Stock::Neutral)
}

fn chromatic([b, g, r]: [u8; 3]) -> bool {
    b.max(g).max(r) - b.min(g).min(r) >= 48
}

fn panel_colour(f: &Field<'_>) -> Option<[u8; 3]> {
    let mut bins = [0u32; 4096];
    let mut best = 0;
    for i in f.word_indices() {
        let v = bin(f.at(i));
        bins[v] += 1;
        if bins[v] > bins[best] {
            best = v;
        }
    }
    if f64::from(bins[best]) < (f.word.w * f.word.h) as f64 * 0.17 {
        return None;
    }
    let mut samples = Channels::default();
    for i in f.word_indices() {
        let p = f.at(i);
        if bin(p) == best {
            samples.add(p);
        }
    }
    let colour = samples.order(bins[best] as usize / 2);
    if !chromatic(colour) {
        return None;
    }
    let good = f
        .word_indices()
        .filter(|&i| spread(f.at(i), colour) <= 14)
        .count();
    (good as f64 > 0.33 * f.word.w as f64 * f.word.h as f64).then_some(colour)
}

fn strip(f: &Field<'_>, x: usize, y: usize) -> [u8; 3] {
    std::array::from_fn(|c| {
        let mut values: [_; 10] = std::array::from_fn(|k| f.page.pixel(x + k, y)[c]);
        values.sort_unstable();
        values[5]
    })
}

// Side samples deliberately extend beyond the measurement window but
// never beyond the page. Only the actual word rows must agree.
fn side_colours(f: &Field<'_>, colours: &mut [[u8; 3]]) -> bool {
    let r = f.word;
    let left = f.bounds.x + r.x;
    if r.w < 2 * r.h || left < 18 || left + r.w + 18 >= f.page.w {
        return false;
    }
    for (y, row) in colours[..f.bounds.h].iter_mut().enumerate() {
        let a = strip(f, left - 17, f.bounds.y + y);
        let b = strip(f, left + r.w + 7, f.bounds.y + y);
        if r.rows().contains(&y) && (!chromatic(a) || (0..3).any(|c| a[c].abs_diff(b[c]) > 15)) {
            return false;
        }
        *row = std::array::from_fn(|c| (u16::from(a[c]) + u16::from(b[c])).div_ceil(2) as u8);
    }
    true
}

// A ruled margin must be a single uninterrupted band beside the reading.
fn rule_profile(f: &Field<'_>, colours: &mut [[u8; 3]]) -> bool {
    let r = f.word;
    let rule = &mut colours[..f.bounds.w];
    rule.fill([255; 3]);
    let (mut first, mut last) = (rule.len(), 0);
    for (x, value) in rule.iter_mut().enumerate().skip(r.x).take(r.w) {
        let mut hist = [0; 256];
        for y in r.rows() {
            hist[f.gray[y * f.bounds.w + x] as usize] += 1;
        }
        let level = order_index(&hist, (0.85 * r.h as f64) as usize);
        if !(63..241).contains(&level) || order_index(&hist, r.h / 2) < level - 28 {
            continue;
        }
        *value = [level; 3];
        first = first.min(x);
        last = x;
    }
    last > first
        && (last - first) as f64 <= 0.2 * r.w as f64
        && ((first - r.x) as f64 >= 0.7 * r.w as f64 || (last - r.x) as f64 <= 0.3 * r.w as f64)
        && !rule[first..=last].contains(&[255; 3])
}

pub(super) fn smooth(rows: &[i16]) -> Vec<i16> {
    (0..rows.len())
        .map(|y| {
            let mut window = [0; 9];
            let mut n = 0;
            for &v in &rows[y.saturating_sub(4)..(y + 5).min(rows.len())] {
                if v > 0 {
                    window[n] = v;
                    n += 1;
                }
            }
            if n == 0 {
                return -1;
            }
            window[..n].sort_unstable();
            window[n / 2]
        })
        .collect()
}

fn ramp_rows(f: &Field<'_>) -> Option<Vec<i16>> {
    let r = f.word;
    let mut raw = vec![-1; f.bounds.h];
    for y in r.rows() {
        let mut hist = [0; 256];
        let mut n = 0;
        let start = y * f.bounds.w + r.x;
        for &value in &f.gray[start..start + r.w] {
            if value <= 196 {
                hist[value as usize] += 1;
                n += 1;
            }
        }
        if (n as f64) < 0.26 * r.w as f64 {
            continue;
        }
        let level = order_index(&hist, n / 2) as usize;
        let good: u32 = hist[level.saturating_sub(12)..=level + 12].iter().sum();
        if f64::from(good) > 0.58 * n as f64 {
            raw[y] = level as i16;
        }
    }
    let mut rows = smooth(&raw);
    let (mut low, mut high, mut stable) = (255, 0, 0);
    for (y, level) in rows.iter_mut().enumerate() {
        let value = raw[y];
        if value >= 0 && level.abs_diff(value) < 8 {
            stable += 1;
            low = low.min(value);
            high = high.max(value);
        }
        if value > *level + 14
            || *level < 24
            || (value < 0 && (y == 0 || y + 1 == raw.len() || raw[y - 1] < 0 || raw[y + 1] < 0))
        {
            *level = -1;
        } else if value >= 0 && value < *level - 12 {
            // Keep a dark panel rule where a letter reaches the frame.
            *level = value;
        }
    }
    (stable as f64 >= 0.85 * r.h as f64 && high - low >= 24).then_some(rows)
}

fn ramp_ink(f: &Field<'_>, rows: &[i16], ink: &mut [u8], nearby: &mut [u8]) -> Option<usize> {
    let r = f.word;
    let w = f.bounds.w;
    let radius = (0.12 * f.em).ceil().min(16.) as usize;
    dilate_disk(f.mark, w, radius, nearby);
    ink.fill(0);
    let (mut marked, mut matched, mut unmatched) = (0, 0, 0);
    for (y, &level) in rows.iter().enumerate() {
        if level < 0 {
            continue;
        }
        let threshold = f64::from(level) + 0.45 * f64::from(255 - level);
        for x in r.x.saturating_sub(4)..(r.x + r.w + 5).min(w) {
            if !f.allowed(x, y) {
                continue;
            }
            let i = y * w + x;
            marked += usize::from(f.mark[i]);
            if f64::from(f.gray[i]) > threshold {
                matched += usize::from(f.mark[i]);
                if nearby[i] != 0 {
                    ink[i] = 1;
                } else {
                    unmatched += 1;
                }
            }
        }
    }
    (matched as f64 >= 0.52 * marked as f64
        && matched as f64 > 0.08 * r.w as f64 * r.h as f64
        && (unmatched as f64) < 0.18 * matched as f64)
        .then_some(matched)
}

// The paint protects dark rules. If the registered white pixels flank
// substantial dark strokes in both dimensions, painting just the white
// layer would strand the text. Decline the whole proposal instead.
fn outlined_ramp_ink(f: &Field<'_>, rows: &[i16], ink: &[u8], matched: usize) -> bool {
    let (w, h) = (f.bounds.w, f.bounds.h);
    let white = |i: usize| ink[i] != 0 && f.gray[i] > 203;
    let enclosed = |i: usize, step: usize, reach: usize| {
        (1..=reach.min(4)).any(|d| white(i - step * d) && white(i + step * d))
    };
    let (mut dark, mut strokes) = (0, 0);
    let (mut left, mut top, mut right, mut bottom) = (w, h, 0, 0);
    for i in f.word_indices() {
        if f.mark[i] == 0 || f.gray[i] >= 77 {
            continue;
        }
        let (x, y) = (i % w, i / w);
        // A crossbar can hide two consecutive paper levels. Consult
        // both sides only for the veto, never for filling those rows.
        let mut tone = rows[y];
        if tone < 0 && y >= 2 && y + 2 < h {
            tone = rows[y - 2].min(rows[y + 2]);
        }
        if i16::from(f.gray[i]) >= tone - 27 || !f.allowed(x, y) {
            continue;
        }
        dark += 1;
        if enclosed(i, 1, x.min(w - 1 - x)) || enclosed(i, w, y.min(h - 1 - y)) {
            strokes += 1;
            left = left.min(x);
            top = top.min(y);
            right = right.max(x);
            bottom = bottom.max(y);
        }
    }
    right >= left + 4
        && bottom >= top + 4
        && f64::from(strokes) >= 16_f64.max(0.08 * matched as f64).max(0.4 * f64::from(dark))
}
