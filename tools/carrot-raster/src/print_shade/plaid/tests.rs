use super::*;
use crate::{Rect, white_paper::Region};

// Non-square crop at a nonzero page origin, as received by Field::read.
const W: usize = 127;
const H: usize = 161;
const FRAME: Rect = Rect {
    x: 324,
    y: 177,
    w: W,
    h: H,
};
const WORD: Rect = Rect {
    x: 37,
    y: 27,
    w: 50,
    h: 107,
};

fn stripe(k: usize, bands: &[usize]) -> f32 {
    let d = bands
        .iter()
        .map(|&center| k.abs_diff(center))
        .min()
        .unwrap();
    match d {
        0..=4 => 0.05,
        5 => 0.5,
        17..=20 => 0.58,
        _ => 1.,
    }
}

fn paper(x: usize, y: usize) -> u8 {
    let a = stripe(x + y, &[32, 89, 153, 228]);
    let b = stripe(x + H - 1 - y, &[30, 97, 170, 224]);
    let level = 21. + x as f32 * 0.042 + y as f32 * 0.012;
    (255. - a * b * level).round() as u8
}

struct Sheet {
    stock: Vec<u8>,
    gray: Vec<u8>,
    mark: Vec<u8>,
    allow: Vec<u8>,
}

impl Sheet {
    fn new(background: impl Fn(usize, usize) -> u8) -> Self {
        let stock: Vec<_> = (0..W * H).map(|i| background(i % W, i / W)).collect();
        let mut selected = vec![0; W * H];
        // Two columns of outlined type, followed by an isolated stop.
        for left in [41, 69] {
            for top in [32, 54, 77, 100] {
                for y in 0..16 {
                    for x in 0..14 {
                        if (5..=7).contains(&x) || (3..=5).contains(&y) || (11..=13).contains(&y) {
                            selected[(top + y) * W + left + x] = 1;
                        }
                    }
                }
            }
        }
        for y in 125..129 {
            selected[y * W + 46..y * W + 50].fill(1);
        }
        let range = distances(&selected, W).unwrap();
        let mut gray = stock.clone();
        let mut mark = vec![0; W * H];
        for (i, d) in range.into_iter().enumerate() {
            if d <= 3.5 {
                gray[i] = if d == 0. { 10 } else { 255 };
                mark[i] = u8::from(d <= 1.);
            }
        }
        Self {
            stock,
            gray,
            mark,
            allow: vec![1; W * H],
        }
    }

    fn field(&self) -> Field<'_> {
        Field {
            gray: &self.gray,
            mark: &self.mark,
            frame: FRAME,
            word: WORD,
            em: 18,
            limit: Some(Region {
                bounds: FRAME,
                data: &self.allow,
            }),
        }
    }
}

#[test]
fn restores_uneven_bands_under_a_white_keyline_and_punctuation() {
    let s = Sheet::new(paper);
    let p = restore(&s.field()).expect("plaid");
    let mut count = 0;
    let mut error = 0;
    let mut dark = 0;
    let mut light = 0;
    for (i, &value) in s.stock.iter().enumerate() {
        if s.gray[i] < 120 {
            assert_eq!(p.ink[i], 1);
        }
        if s.gray[i] != value {
            assert_eq!(p.data[i], 1);
            count += 1;
            error += usize::from(p.tone[i].abs_diff(value));
            if value < 235 {
                dark += 1;
                assert!(p.tone[i] < 244, "gray changed at {i}");
            } else if value > 251 {
                light += 1;
                assert!(p.tone[i] > 244, "missing white stripe at {i}");
            }
        }
    }
    assert!(count > 2300 && dark > 450 && light > 400);
    assert!(
        error * 10 < 18 * count,
        "{error} levels over {count} redrawn pixels"
    );
}

#[test]
fn preserves_owner_and_frame_and_requires_support_under_ink() {
    let mut s = Sheet::new(paper);
    for y in 0..H {
        s.gray[y * W + 33] = 32;
        s.allow[y * W + 88..y * W + W].fill(0);
    }
    let patch = restore(&s.field()).expect("paper inside the frame");
    assert!(
        patch
            .data
            .iter()
            .enumerate()
            .all(|(i, &v)| v == 0 || (i % W < 88 && (i % W).abs_diff(33) > 2))
    );
    s.allow[41 * W + 47] = 0;
    assert!(restore(&s.field()).is_none());
    // Remove the visible continuation of one stripe through the ink.
    s.allow.fill(1);
    for i in 0..W * H {
        if i % W + i / W == 88 && s.mark[i] == 0 {
            s.allow[i] = 0;
        }
    }
    assert!(restore(&s.field()).is_none());
}

#[test]
fn declines_solid_paper_gradients_single_hatching_and_dots() {
    let paint = |white| if white { 255 } else { 230 };
    fn reject(label: &str, background: impl Fn(usize, usize) -> u8) {
        let s = Sheet::new(background);
        assert!(restore(&s.field()).is_none(), "{label}");
    }
    reject("white", |_, _| 255);
    reject("flat gray", |_, _| 227);
    reject("gradient", |_, y| 211 + (y / 4) as u8);
    reject("hatching", |x, y| paint((x + y) % 58 < 10));
    reject("axis-aligned grid", |x, y| {
        paint(x % 54 < 10 || y % 62 < 10)
    });
    reject("predominantly white", |x, y| {
        paint((x + y) % 20 < 9 || (x + H - y) % 20 < 9)
    });
    reject(
        "halftone",
        |x, y| if x % 4 == 1 && y % 4 == 1 { 209 } else { 251 },
    );
    reject("single crossing", |x, y| {
        paint((x + y).abs_diff(95) <= 5 || (x + H - y).abs_diff(130) <= 5)
    });
    reject("white diamonds", |x, y| {
        paint((x + y) % 37 < 9 && (x + H - y) % 29 < 9)
    });
    reject("noise", |x, y| paint((x * 19 + y * 31 + x * y) % 13 < 5));
    reject("dark ink", |x, y| if paper(x, y) > 245 { 255 } else { 154 });
}

#[test]
fn carries_broad_highlights_past_the_white_keyline() {
    let s = Sheet::new(|x, y| {
        let r = (x.abs_diff(48).pow(2) + y.abs_diff(65).pow(2)) as f32;
        let depth = f32::from(255 - paper(x, y)) * (0.25 + 0.75 * (r / 1350.).min(1.));
        let noise = ((x * 11 + y * 7) % 3) as f32 - 1.;
        (255. - depth + noise).round() as u8
    });
    let patch = restore(&s.field()).expect("variable light");
    let mut count = 0;
    let mut total = 0;
    for (i, &value) in s.stock.iter().enumerate() {
        if patch.ink[i] != 0 && (i % W).abs_diff(48) < 11 && (i / W).abs_diff(65) < 11 {
            total += usize::from(value.abs_diff(patch.tone[i]));
            count += 1;
        }
    }
    assert!(
        count >= 70 && total < 5 * count,
        "{total} error at {count} pixels in soft light"
    );
}

#[test]
fn joins_short_secondary_stripes_only_when_both_ends_are_visible() {
    let mid = 68 * W + 47;
    for two_ends in [true, false] {
        let level: Vec<_> = (0..W * H)
            .map(|i| {
                let (x, y) = (i % W, i / W);
                if (112..=118).contains(&(x + y)) {
                    if (43..=52).contains(&x) {
                        return UNKNOWN;
                    }
                    if (34..43).contains(&x) || (two_ends && (53..62).contains(&x)) {
                        return 1;
                    }
                }
                255 - paper(x, y)
            })
            .collect();
        let background = Paper {
            w: W,
            h: H,
            level,
            base: 26.,
            white: 255.,
        };
        let plaid = Plaid::fit(&background).expect("plaid");
        let glow = joins::read(&background, &plaid, &vec![1.; W * H]);
        assert_eq!(glow[mid] > 0.55, two_ends, "beam strength {}", glow[mid]);
    }
}

#[test]
fn uses_the_white_point_of_the_stock_instead_of_the_keyline() {
    let s = Sheet::new(|x, y| paper(x, y) - 7);
    let patch = restore(&s.field()).expect("slightly dim scan");
    let mut count = 0;
    let mut error = 0;
    for (i, &v) in s.stock.iter().enumerate() {
        if s.gray[i] == 255 {
            assert_eq!(patch.data[i], 1);
            assert!(patch.tone[i] <= 248);
            count += 1;
            error += usize::from(v.abs_diff(patch.tone[i]));
        }
    }
    assert!(count > 1200 && error < 2 * count);
}
