//! A pale gradient can survive around the balloon while the model paints
//! the much darker sky behind it inside the mask. Estimate transmission
//! only on original paper away from the bright keyline. Keep the generated
//! texture beneath the glyphs and the actual scan outside their halo.
use super::{Panel, Pixel, gray};
use crate::patch::distance_field;

const SIDE: usize = 8;
const INNER: u16 = 6 * 6;
const OUTER: u16 = 10 * 10;

#[derive(Default, Clone, Copy)]
struct Sample {
    n: usize,
    original: u32,
    generated: u32,
}
impl Sample {
    fn record(&mut self, src: u8, dst: u8) {
        self.n += 1;
        self.original += u32::from(255 - src);
        self.generated += u32::from(255 - dst);
    }

    fn usable(self) -> bool {
        self.n >= SIDE * SIDE / 4 && self.generated >= 22 * self.n as u32
    }

    fn gain(self) -> f64 {
        f64::from(self.original) / f64::from(self.generated)
    }
}

struct Grid {
    cols: usize,
    rows: usize,
    cells: Vec<Sample>,
}

impl Grid {
    fn new(w: usize, h: usize) -> Self {
        let cols = w.div_ceil(SIDE);
        let rows = h.div_ceil(SIDE);
        Self {
            cols,
            rows,
            cells: vec![Sample::default(); rows * cols],
        }
    }
    fn add(&mut self, x: usize, y: usize, src: u8, dst: u8) {
        self.cells[(y / SIDE) * self.cols + x / SIDE].record(src, dst);
    }

    // Require agreement across the darker and lighter parts. White margins
    // and isolated stars should not set the opacity for adjacent letters.
    fn consensus(&mut self) -> Option<f64> {
        let mut slopes: Vec<_> = self
            .cells
            .iter()
            .filter(|s| s.usable())
            .map(|s| s.gain())
            .collect();
        let len = slopes.len();
        if len < 16 {
            return None;
        }
        let gain = *slopes.select_nth_unstable_by(len / 2, f64::total_cmp).1;
        if !(0.21..=0.68).contains(&gain) {
            return None;
        }
        let mut count = 0;
        let mut dark = 0;
        let mut light = 0;
        for s in &mut self.cells {
            if !s.usable() || (s.gain() - gain).abs() > 0.14 {
                *s = Sample::default();
                continue;
            }
            count += 1;
            dark += usize::from(s.generated >= 52 * s.n as u32);
            light += usize::from(s.generated <= 43 * s.n as u32);
        }
        (count * 4 >= 3 * len && dark.min(light) >= 4).then_some(gain)
    }

    // Compute a coarse surface once. A weak prior fills the centres of
    // large glyphs with the median when the nearest reliable tile is far.
    fn node(&self, x: usize, y: usize, median: f64) -> f64 {
        let mut total = 720.0 * median;
        let mut weight = 720.0;
        for row in y.saturating_sub(4)..(y + 4).min(self.rows) {
            for col in x.saturating_sub(4)..(x + 4).min(self.cols) {
                let cell = self.cells[row * self.cols + col];
                if cell.n == 0 {
                    continue;
                }
                let dx = col as f64 + 0.5 - x as f64;
                let dy = row as f64 + 0.5 - y as f64;
                let radius = dx * dx + dy * dy;
                if radius >= 16.0 {
                    continue;
                }
                let factor = (1.0 - radius / 16.0).powi(2);
                total += factor * f64::from(cell.original);
                weight += factor * f64::from(cell.generated);
            }
        }
        total / weight
    }
    fn surface(&mut self) -> Option<Surface> {
        let median = self.consensus()?;
        let stride = self.cols + 1;
        let mut nodes = Vec::with_capacity(stride * (self.rows + 1));
        for y in 0..=self.rows {
            for x in 0..=self.cols {
                nodes.push(self.node(x, y, median));
            }
        }
        Some(Surface { stride, nodes })
    }
}
struct Surface {
    stride: usize,
    nodes: Vec<f64>,
}
impl Surface {
    fn gain(&self, x: usize, y: usize) -> f64 {
        let index = y / SIDE * self.stride + x / SIDE;
        let fx = ((x % SIDE) as f64 + 0.5) / SIDE as f64;
        let fy = ((y % SIDE) as f64 + 0.5) / SIDE as f64;
        let row = |i: usize| self.nodes[i] * (1.0 - fx) + self.nodes[i + 1] * fx;
        row(index) * (1.0 - fy) + row(index + self.stride) * fy
    }
}

impl Panel<'_> {
    fn soft_paper(&self, core: &[u8]) -> bool {
        let mut bright = 0;
        let mut shaded = 0;
        let mut marks = 0;
        let mut n = 0;
        for i in self.indices(self.word) {
            if self.owner[i] == 0 {
                continue;
            }
            let value = self.image[i][1];
            // Coloured lettering or a dark line on the recovered drawing
            // needs a different fit. Never flatten it to a grey wash.
            if value < 134 || !gray(self.image[i]) {
                return false;
            }
            n += 1;
            bright += usize::from(value > 228);
            shaded += usize::from(value <= 201);
            marks += usize::from(core[i] != 0);
        }
        n >= 2800 && bright * 10 >= n && shaded * 100 >= 8 * n && marks * 1000 >= 45 * n
    }

    fn fit(&self, distances: &[u16]) -> Option<Surface> {
        let b = self.word;
        let mut grid = Grid::new(b.w, b.h);
        let mut halo = 0;
        let mut exposed = 0;
        let mut n = 0;
        for (j, i) in self.indices(b).enumerate() {
            if self.owner[i] == 0 {
                continue;
            }
            n += 1;
            let a = self.src[i][1];
            let d = self.image[i][1];
            let r = distances[j];
            if r > 9 && a < 150 {
                return None;
            }
            if (1..=9).contains(&r) && a > 242 && d < 215 {
                halo += 1
            }
            if r > INNER {
                exposed += 1;
                grid.add(j % b.w, j / b.w, a, d);
            }
        }
        if halo * 40 < n || exposed * 100 < 13 * n {
            return None;
        }
        grid.surface()
    }

    pub(super) fn restore_wash(&self, core: &[u8], pixels: &mut [Pixel]) -> bool {
        if self.word.w * self.word.h > 128000 || !self.soft_paper(core) {
            return false;
        }
        // The cropped plane bounds both the distance transform and the grid.
        let b = self.word;
        let mask: Vec<_> = self.indices(b).map(|i| core[i]).collect();
        let Some(distances) = distance_field(&mask, b.w, 10) else {
            return false;
        };
        let Some(surface) = self.fit(&distances) else {
            return false;
        };
        for (j, i) in self.indices(b).enumerate() {
            if self.owner[i] == 0 {
                continue;
            }
            let r = distances[j];
            if r >= OUTER {
                pixels[i][..3].copy_from_slice(&self.src[i][..3]);
                continue;
            }
            let gain = surface.gain(j % b.w, j / b.w);
            let tone = 255.0 - f64::from(255 - self.image[i][1]) * gain;
            let edge = f64::from(r.saturating_sub(INNER)) / f64::from(OUTER - INNER);
            let t = edge * edge * (3.0 - 2.0 * edge);
            let value = (tone * (1.0 - t) + f64::from(self.src[i][1]) * t).round() as u8;
            pixels[i][..3].fill(value);
        }
        true
    }
}
