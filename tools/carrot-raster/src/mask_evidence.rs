//! Reject unsupported fills using the surrounding paper as evidence.
//! Statistics are measured on opaque pixels. A flat midtone in a pen
//! drawing needs stronger evidence than one on genuine grey stock.
use crate::{
    Rect,
    rgba::{Image, Pixel},
    source_paper::gap,
    white_halo::range,
};
const PATCH: usize = 16;

struct Proof<'a> {
    image: Image<'a>,
    mask: &'a [u8],
    fill: &'a [Pixel],
}
impl Proof<'_> {
    fn visit(&self, x: usize, y: usize, margin: usize, step: usize, mut f: impl FnMut(usize)) {
        let right = self.image.width.min(x + PATCH + margin);
        let bottom = self.image.height.min(y + PATCH + margin);
        for v in (y.saturating_sub(margin)..bottom).step_by(step) {
            for u in (x.saturating_sub(margin)..right).step_by(step) {
                let i = v * self.image.width + u;
                if self.image.pixels[i][3] == 255 {
                    f(i);
                }
            }
        }
    }
    fn flat(&self, i: usize, exposed: bool) -> bool {
        let w = self.image.width;
        if i.is_multiple_of(w) || i % w + 1 >= w || i < w || i + w >= self.mask.len() {
            return false;
        }
        let pixels = if exposed {
            self.image.pixels
        } else {
            self.fill
        };
        [i - 1, i + 1, i - w, i + w].into_iter().all(|q| {
            (!exposed || self.mask[q] == 0)
                && pixels[q][3] == 255
                && gap(&pixels[q], &pixels[i]) <= 18
        })
    }
    fn reference(&self, x: usize, y: usize) -> Bank {
        let mut bank = Bank::default();
        self.visit(x, y, 8, 2, |i| {
            if self.mask[i] != 0 {
                return;
            }
            let p = &self.image.pixels[i];
            let q = &self.fill[i];
            let neutral = midtone(p);
            bank.extremes += usize::from(neutral == Some(false));
            if self.flat(i, true) {
                bank.flat += 1;
                bank.mid += usize::from(neutral == Some(true));
                bank.drift += usize::from(gap(p, q) > 48);
            }
            for c in 0..3 {
                let v = f64::from(p[c]);
                bank.sum[c] += v;
                bank.squares[c] += v * v;
                bank.shift[c] += f64::from(q[c]) - v;
            }
            bank.n += 1;
        });
        bank
    }
    fn check(&self, x: usize, y: usize, total: &mut Review) {
        // Empty patches cannot contribute to the review. Skip building
        // their reference bank, including the eight-pixel outer margin.
        let right = self.image.width.min(x + PATCH);
        if !(y..self.image.height.min(y + PATCH)).any(|v| {
            let start = v * self.image.width;
            self.mask[start + x..start + right].iter().any(|&b| b != 0)
        }) {
            return;
        }
        let bank = self.reference(x, y);
        if bank.n < 12 {
            return;
        }
        let n = bank.n as f64;
        let mean = bank.sum.map(|s| s / n);
        let limit: [f64; 3] = std::array::from_fn(|c| {
            24. + 2.8 * (bank.squares[c] / n - mean[c] * mean[c]).max(0.).sqrt()
        });
        let drawing = bank.extremes as f64 >= 0.74 * n
            && bank.flat >= 12
            && bank.mid as f64 <= 0.025 * bank.flat as f64;
        let (mut count, mut wash) = (0, 0);
        self.visit(x, y, 0, 1, |i| {
            if self.mask[i] == 0 {
                return;
            }
            count += 1;
            let p = &self.fill[i];
            if drawing && midtone(p) == Some(true) && self.flat(i, false) {
                wash += 1;
            }
            if (0..3).any(|c| (f64::from(p[c]) - mean[c]).abs() > limit[c]) {
                total.outliers += 1;
            }
        });
        if count == 0 {
            return;
        }
        total.checked += count;
        if wash as f64 >= 0.12 * count as f64 {
            total.unsupported += wash
        }
        total.flat += bank.flat;
        total.mid += bank.mid;
        total.damaged += usize::from(bank.flat >= 24 && bank.drift as f64 > 0.3 * bank.flat as f64);
        total.shifted += usize::from(bank.shift.iter().any(|d| d.abs() > n * 32.));
        total.patches += 1;
    }
}
fn midtone(p: &Pixel) -> Option<bool> {
    let (lo, hi) = range(p);
    (hi - lo <= 20).then(|| (110..=440).contains(&(u16::from(hi) + u16::from(lo))))
}

#[derive(Default)]
struct Bank {
    n: usize,
    extremes: usize,
    mid: usize,
    flat: usize,
    drift: usize,
    sum: [f64; 3],
    squares: [f64; 3],
    shift: [f64; 3],
}
#[derive(Default)]
struct Review {
    checked: usize,
    outliers: usize,
    unsupported: usize,
    flat: usize,
    mid: usize,
    damaged: usize,
    patches: usize,
    shifted: usize,
}
impl Review {
    fn rejected(self) -> bool {
        let n = self.patches as f64;
        let pixels = self.checked as f64;
        self.patches == 0
            || self.damaged as f64 > (0.4 * n).max(1.)
            || (self.unsupported as f64 > (0.075 * pixels).max(31.)
                && (self.mid as f64) < 0.1 * self.flat as f64)
            || (self.shifted >= 2 && self.shifted as f64 > 0.35 * n)
            || (self.outliers >= 24 && self.outliers as f64 > 0.22 * pixels)
    }
}
pub fn unsupported(
    width: usize,
    src: &[u8],
    mask: &[u8],
    out: &[u8],
    params: &[u32],
) -> Option<usize> {
    let image = Image::new(width, src)?;
    let b = Rect::read(params)?;
    if params.len() != 4
        || src.len() != out.len()
        || image.pixels.len() != mask.len()
        || !b.inside(width, image.height)
    {
        return None;
    }
    let proof = Proof {
        image,
        mask,
        fill: out.as_chunks::<4>().0,
    };
    let mut total = Review::default();
    for y in b.rows().step_by(PATCH) {
        for x in (b.x..b.x + b.w).step_by(PATCH) {
            proof.check(x, y, &mut total);
        }
    }
    Some(usize::from(total.rejected()))
}
