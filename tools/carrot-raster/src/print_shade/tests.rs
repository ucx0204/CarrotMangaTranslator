use super::*;

const W: usize = 108;
const H: usize = 156;
const N: usize = W * H;
const PLAN: [u32; 9] = [42, 58, W as u32, H as u32, 67, 78, 58, 116, 20];

fn caption(stock: impl Fn(usize, usize) -> u8) -> (Vec<u8>, Vec<u8>) {
    let mut gray: Vec<u8> = (0..N).map(|i| stock(i % W, i / W)).collect();
    let mut mark = vec![0; N];
    for cy in [35, 64, 93, 122] {
        for cx in [36, 70] {
            for y in cy - 11..=cy + 11 {
                for x in cx - 11..=cx + 11 {
                    let i = y * W + x;
                    let (dx, dy) = (x.abs_diff(cx), y.abs_diff(cy));
                    if (dx <= 2 && dy <= 8) || (dx <= 8 && dy <= 2) {
                        gray[i] = 20;
                        mark[i] = 1;
                    } else if dx <= 6 || dy <= 6 {
                        gray[i] = 255
                    }
                }
            }
        }
    }
    (gray, mark)
}

#[test]
fn outlined_reading_measures_the_background_and_clears_the_border() {
    for ramp in [false, true] {
        let level = |_: usize, y: usize| if ramp { 155 + (y / 2) as u8 } else { 222 };
        let (gray, mark) = caption(level);
        let mut masks = vec![9; N * 2];
        let mut pixels = vec![9; N * 3];
        assert_eq!(
            print_shade(W, &gray, &mark, &[0], &PLAN, &mut masks, &mut pixels),
            Some(1)
        );
        let (ink, write) = masks.split_at(N);
        assert_eq!(ink, mark);
        for i in 0..N {
            if mark[i] != 0 || gray[i] == 255 {
                assert_eq!(write[i], 1, "missing {i}")
            }
            if write[i] != 0 {
                assert!((15..H - 15).contains(&(i / W)));
                assert!(
                    pixels[i * 3..i * 3 + 3]
                        .iter()
                        .all(|v| v.abs_diff(level(i % W, i / W)) <= 3)
                );
            }
        }
    }
}

#[test]
fn registered_print_abstains_inside_another_owner_or_without_paper() {
    let (gray, mark) = caption(|_, _| 222);
    let mut owner = vec![1; N];
    owner[35 * W + 36] = 0;
    let plan = [&PLAN[..], &PLAN[..4]].concat();
    let bad = vec![0; N];
    let mut masks = vec![17; 2 * N];
    let mut pixels = vec![29; 3 * N];
    for (paper, detected, limit) in [
        (&gray, &mark, &owner),
        (&gray, &bad, &vec![1; N]),
        (&bad, &mark, &vec![1; N]),
    ] {
        assert_eq!(
            print_shade(W, paper, detected, limit, &plan, &mut masks, &mut pixels),
            Some(0)
        );
    }
    assert_eq!(
        print_shade(
            W,
            &gray,
            &mark,
            &owner,
            &plan[..10],
            &mut masks,
            &mut pixels
        ),
        None
    );
    assert_eq!(
        print_shade(W, &gray, &mark, &[0], &PLAN, &mut masks, &mut pixels[1..]),
        None
    );
    assert_eq!(
        print_shade(W, &gray, &mark[1..], &[0], &PLAN, &mut masks, &mut pixels),
        None
    );
    assert!(masks.iter().all(|&b| b == 17));
    assert!(pixels.iter().all(|&b| b == 29));
}

#[test]
fn diagonal_screen_rebuilds_the_same_phase_over_hidden_type() {
    for center in [148, 42] {
        let stock = |x: usize, y: usize| {
            let a = (x + y) % 8;
            let b = (x + H - y) % 8;
            let radius = a.min(8 - a).pow(2) + b.min(8 - b).pow(2);
            match radius {
                0 => center,
                1..=2 => {
                    if center < 100 {
                        160
                    } else {
                        194
                    }
                }
                3..=4 => 237,
                _ => 255,
            }
        };
        let (gray, mark) = caption(stock);
        let sheet = Field::read(W, &gray, &mark, &[0], &PLAN).unwrap();
        let patch =
            dots::restore(&sheet).expect("strong diagonal print surrounded by exposed stock");
        let mut hidden = 0;
        let mut error = 0usize;
        let mut samples = 0usize;
        for (i, &selected) in mark.iter().enumerate() {
            if selected != 0 {
                assert_eq!(patch.data[i], 1);
                let original = stock(i % W, i / W);
                hidden += usize::from(original < 210);
                // The interpolated tone table may soften a black centre.
                // Check phase independently of the small luminance error.
                let estimate = patch.tone[i];
                assert_eq!(original < 210, estimate < 210, "phase mismatch at {i}");
                let delta = usize::from(original.abs_diff(estimate));
                assert!(delta * 100 <= 6 * (255 - usize::from(center)));
                samples += 1;
                error += delta;
            }
        }
        assert!(hidden >= 40);
        assert!(error * 2 < samples * 3);
    }
    let (gray, mark) = caption(|x, y| if (x + y).is_multiple_of(6) { 174 } else { 255 });
    let lines = Field::read(W, &gray, &mark, &[0], &PLAN).unwrap();
    assert!(dots::restore(&lines).is_none());
}

fn supplement(flags: u32) -> Vec<u32> {
    [&PLAN[..], &PLAN[..4], &[flags]].concat()
}

#[test]
fn neighbouring_ruby_needs_registration_or_a_pair_and_white_owned_paper() {
    let (mut gray, mut mark) = caption(|_, _| 255);
    let data = mark.clone();
    let mut owner = vec![1; N];
    let mut indices = [u32::MAX; 64];
    let ruby = |y: usize| (y..y + 4).flat_map(|y| (48..52).map(move |x| y * W + x));
    let a = 32 * W + 49;
    for i in ruby(32) {
        gray[i] = 38
    }
    let apply =
        |gray: &[u8], mark: &[u8], owner: &[u8], flags: u32, stock: &[u8], out: &mut [u32]| {
            notes::complete(
                W,
                gray,
                mark,
                owner,
                &supplement(flags),
                (&data, stock),
                out,
            )
        };
    let white = &[255; 3];
    assert_eq!(apply(&gray, &mark, &owner, 1, white, &mut indices), Some(0));
    mark[a] = 1;
    assert_eq!(apply(&gray, &mark, &owner, 0, white, &mut indices), Some(0));
    assert_eq!(
        apply(&gray, &mark, &owner, 1, &[251; 3], &mut indices),
        Some(0)
    );
    owner[a] = 0;
    assert_eq!(apply(&gray, &mark, &owner, 1, white, &mut indices), Some(0));
    owner[a] = 1;
    assert_eq!(
        apply(&gray, &mark, &owner, 1, white, &mut indices[..15]),
        Some(0)
    );
    assert_eq!(apply(&gray, &mark, &owner, 4, white, &mut indices), None);
    assert_eq!(
        apply(&gray, &mark, &owner[..N - 1], 1, white, &mut indices),
        None
    );
    assert_eq!(
        apply(&gray, &mark, &owner, 1, &[255; 4], &mut indices),
        None
    );
    assert_eq!(indices, [u32::MAX; 64]);
    assert_eq!(
        apply(&gray, &mark, &owner, 1, white, &mut indices),
        Some(16)
    );
    for i in ruby(32) {
        assert!(indices[..16].contains(&(i as u32)))
    }
    mark[a] = 0;
    for i in ruby(40) {
        gray[i] = 45
    }
    gray[a - 2] = 239;
    assert_eq!(
        apply(&gray, &mark, &owner, 1, &vec![255; 3 * N], &mut indices),
        Some(33)
    );
    for i in ruby(32).chain(ruby(40)).chain([a - 2]) {
        assert!(indices[..33].contains(&(i as u32)))
    }
    gray[a - 3] = 10;
    assert_eq!(apply(&gray, &mark, &owner, 1, white, &mut indices), Some(0));
}

#[test]
fn partial_clearing_and_joint_balloon_endings_retain_the_original_registration() {
    let (mut gray, mut mark) = caption(|_, _| 255);
    let owner = vec![1; N];
    for y in 114..131 {
        for i in y * W + 28..y * W + 45 {
            mark[i] = 0;
            gray[i] = 255;
        }
    }
    let mut data = mark.clone();
    let mut out = [0; 256];
    let i = 35 * W + 36;
    data[i] = 0;
    let run = |flags, gray: &[u8], mark: &[u8], out: &mut [u32]| {
        notes::complete(
            W,
            gray,
            mark,
            &owner,
            &supplement(flags),
            (&data, &[255; 3]),
            out,
        )
    };
    assert_eq!(run(0, &gray, &mark, &mut out), Some(1));
    assert_eq!(out[0] as usize, i);
    let end = |y: usize| y * W + 30..y * W + 43;
    for y in 104..116 {
        for k in end(y) {
            gray[k] = 23;
        }
    }
    assert_eq!(run(2, &gray, &mark, &mut out), Some(1));
    for y in 104..106 {
        for k in end(y) {
            mark[k] = 1;
        }
    }
    assert_eq!(run(0, &gray, &mark, &mut out), Some(1));
    assert_eq!(run(2, &gray, &mark, &mut out), Some(1 + 13 * 12));
}

#[test]
fn tight_paper_does_not_cut_through_a_neighbouring_panel_rule() {
    let (width, height) = (72, 96);
    let n = width * height;
    let plan = [0, 0, width as u32, height as u32, 14, 14, 38, 68, 15];
    let mut gray = vec![255; n];
    let mut mark = vec![0; n];
    for y in 4..86 {
        for x in [16, 32, 48] {
            gray[y * width + x] = 33;
        }
    }
    for center in [24, 40] {
        for top in [20, 35, 50, 65] {
            for y in top..top + 9 {
                for x in center - 3..center + 4 {
                    if x != center && y != top + 4 && x != center + 1 && y != top + 5 {
                        continue;
                    }
                    let i = y * width + x;
                    gray[i] = 12;
                    mark[i] = 1;
                }
            }
        }
    }
    let mut masks = vec![0; n * 2];
    let run = |g: &[u8], masks: &mut [u8]| loose::loose_print(width, g, &mark, &plan, masks);
    assert_eq!(run(&gray, &mut masks), Some(1));
    for i in 0..n {
        if mark[i] != 0 {
            assert_eq!(masks[n + i], 1);
        }
        if gray[i] == 33 {
            assert_eq!(masks[n + i], 0);
        }
    }
    // A pale keyline on a shaded vertical surface can look like a
    // narrow balloon. Its wider bank must not be painted white.
    let mut keyline = gray.clone();
    let distances = crate::masks::distances(&mark, width).unwrap();
    for (i, v) in keyline.iter_mut().enumerate() {
        if *v == 255 && distances[i] >= 4. {
            *v = 201;
        }
    }
    masks.fill(19);
    assert_eq!(run(&keyline, &mut masks), Some(0));
    assert!(masks.iter().all(|&x| x == 19));
    let mut uneven = gray.clone();
    for (i, v) in uneven.iter_mut().enumerate() {
        if (i % width) < 35 && *v == 255 {
            *v = 218;
        }
    }
    masks.fill(19);
    assert_eq!(run(&uneven, &mut masks), Some(0));
    assert!(masks.iter().all(|&x| x == 19));
}
