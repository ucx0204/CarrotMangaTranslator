//! Compare print against the proposed fill without expanding the writable
//! outline or changing the colour thresholds used by the local engines.
use crate::{edit_coverage::checked_pixels, rgba::Pixel};

struct Edges<'a> {
    original: &'a [Pixel],
    replacement: &'a [Pixel],
    selected: &'a [u8],
    width: usize,
}

impl<'a> Edges<'a> {
    fn new(
        width: usize,
        original: &'a [u8],
        replacement: &'a [u8],
        selected: &'a [u8],
    ) -> Option<Self> {
        Some(Self {
            original: checked_pixels(width, original, selected.len())?,
            replacement: checked_pixels(width, replacement, selected.len())?,
            width,
            selected,
        })
    }
    // Source and candidate pairs must both stay on the same row for a
    // horizontal offset. In a one-column crop the old 3-byte test excludes
    // a vertical displacement of three as well.
    #[inline]
    fn paired(
        &self,
        i: usize,
        minimum: u8,
        dark: u8,
        light: u8,
        count: &mut usize,
        seen: &mut usize,
    ) {
        let cols = self.width;
        if cols == 1 {
            return;
        }
        let x = i % cols;
        let mut test = |j: usize| {
            if self.selected[j] == 0 || self.original[j][1] < minimum {
                return;
            }
            *count += 1;
            if self.replacement[i][1] < dark && self.replacement[j][1] > light {
                *seen += 1;
            }
        };
        if x >= 3 {
            test(i - 3);
        }
        if x + 3 < cols {
            test(i + 3);
        }
        if i >= 3 * cols {
            test(i - 3 * cols);
        }
        if i + 3 * cols < self.selected.len() {
            test(i + 3 * cols);
        }
    }
}

pub fn rim(
    width: usize,
    original: &[u8],
    replacement: &[u8],
    stencil: &[u8],
    owner: &[u8],
) -> Option<usize> {
    let edges = Edges::new(width, original, replacement, owner)?;
    if stencil.len() != owner.len() {
        return None;
    }
    let (mut n, mut seen) = (0, 0);
    for (i, (&allowed, &inside)) in owner.iter().zip(stencil).enumerate() {
        if allowed != 0 && inside == 0 && edges.original[i][1] <= 75 {
            edges.paired(i, 218, 116, 182, &mut n, &mut seen);
        }
    }
    Some(usize::from(seen >= 160 && seen as f64 >= 0.8 * n as f64))
}

pub fn guide(width: usize, stencil: &[u8], replacement: &[u8]) -> Option<usize> {
    let pixels = checked_pixels(width, replacement, stencil.len())?;
    let (mut count, mut tint, mut flat) = (0usize, 0usize, 0usize);
    for (&active, &[b, g, r, _]) in stencil.iter().zip(pixels) {
        if active != 0 {
            count += 1;
            tint += usize::from(g.saturating_sub(b.max(r)) > 45);
            flat += usize::from(g.abs_diff(153) < 7);
        }
    }
    Some(usize::from(
        tint as f64 > count as f64 * 0.01 || flat as f64 > count as f64 * 0.55,
    ))
}

#[derive(Default)]
struct Print {
    dark: usize,
    bright: usize,
    retained: usize,
    white: usize,
    pairs: usize,
    matched: usize,
    contrast: usize,
    colour: usize,
    changed: bool,
}

impl Print {
    fn add(&mut self, a: Pixel, b: Pixel) {
        let [blue, green, red, _] = a;
        let v = b[1];
        self.colour += usize::from(blue.max(green).max(red) - blue.min(green).min(red) > 12);
        self.contrast += usize::from(green.abs_diff(v) >= 128);
        self.changed |= u16::from(blue.abs_diff(b[0]))
            + u16::from(green.abs_diff(v))
            + u16::from(red.abs_diff(b[2]))
            >= 8;
        if green < 64 {
            self.dark += 1;
            self.retained += usize::from(v < 96);
        }
        if green > 220 {
            self.bright += 1;
            self.white += usize::from(v > 188);
        }
    }

    fn kept(&self, n: usize) -> bool {
        let count = n as f64;
        n >= 10600
            && self.colour as f64 <= 0.05 * count
            && self.dark as f64 >= 0.1 * count
            && self.bright as f64 >= 0.12 * count
            && self.pairs >= 500
            && self.retained as f64 >= 0.9 * self.dark as f64
            && self.white as f64 >= 0.9 * self.bright as f64
            && self.matched as f64 >= 0.85 * self.pairs as f64
            && (self.contrast as f64) < 0.03 * count
    }
}

/// Distinguish a denoised copy from an exact copy. Only the former
/// is eligible for the second brush proposal.
pub fn sound(
    width: usize,
    original: &[u8],
    replacement: &[u8],
    stencil: &[u8],
    owner: &[u8],
) -> Option<usize> {
    let e = Edges::new(width, original, replacement, stencil)?;
    if stencil.len() != owner.len() {
        return None;
    }
    if stencil.len() < 10600 {
        return Some(0);
    }
    let mut s = Print::default();
    let mut count = 0;
    for (i, (&ink, &owned)) in stencil.iter().zip(owner).enumerate() {
        if ink == 0 {
            continue;
        }
        let (a, b) = (e.original[i], e.replacement[i]);
        if owned == 0 || a[3] != 255 || b[3] != 255 {
            return Some(0);
        }
        s.add(a, b);
        if a[1] < 64 {
            e.paired(i, 221, 96, 188, &mut s.pairs, &mut s.matched);
        }
        count += 1;
    }
    Some(if s.kept(count) {
        1 + usize::from(s.changed)
    } else {
        0
    })
}
