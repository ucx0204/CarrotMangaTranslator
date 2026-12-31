//! Measure the thickness of the dark walls around bright closed faces.
use crate::{
    components::Run,
    rgba::{Image, Pixel, quantile},
    stroke::ink_pixels,
};

fn directions(w: usize) -> [isize; 4] {
    [-1, 1, -(w as isize), w as isize]
}

pub(super) fn attached(img: Image, clean: &[Pixel], runs: &[Run], perimeter: usize) -> bool {
    let changed = |i: usize| {
        clean
            .get(i)
            .is_some_and(|p| p[1].saturating_sub(img.pixels[i][1]) > 42)
    };
    let mut replaced = 0usize;
    for i in ink_pixels(runs) {
        for step in directions(img.width) {
            let at = i.wrapping_add_signed(step);
            if img.pixels[at][1] < 125 && (changed(at) || changed(at.wrapping_add_signed(step))) {
                replaced += 1;
            }
        }
    }
    (replaced as f64) < perimeter as f64 * 0.64
}

pub(super) struct Faces([[u32; 64]; 4]);
impl Faces {
    pub(super) fn new() -> Self {
        Self([[0; 64]; 4])
    }

    pub(super) fn add(&mut self, img: Image, runs: &[Run]) {
        let steps = directions(img.width);
        for i in ink_pixels(runs) {
            for (hist, d) in self.0.iter_mut().zip(steps) {
                let mut at = i.wrapping_add_signed(d);
                if img.pixels[at][1] >= 125 || img.pixels[i.wrapping_add_signed(-d)][1] < 125 {
                    continue;
                }
                let mut n = 1;
                while n < 64 && img.pixels.get(at).is_some_and(|p| p[1] < 125) {
                    at = at.wrapping_add_signed(d);
                    n += 1;
                }
                if n < 64 {
                    hist[n - 1] += 1;
                }
            }
        }
    }

    pub(super) fn measure(self) -> [f64; 3] {
        let [left, right, top, bottom] = self.0.map(|hist| {
            if hist.iter().sum::<u32>() < 20 {
                0.
            } else {
                quantile(&hist, 0.5) as f64
            }
        });
        let depth = |a: f64, b: f64| {
            if a == 0. || b == 0. || a.max(b) < a.min(b) * 1.8 || (a - b).abs() < 3. {
                0.
            } else {
                b - a
            }
        };
        [
            depth(left, right),
            depth(top, bottom),
            left.min(right).min(top).min(bottom).max(1.5),
        ]
    }
}
