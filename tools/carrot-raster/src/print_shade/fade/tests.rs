use super::print_fade;

const W: usize = 80;
const H: usize = 176;
const PLAN: [u32; 9] = [21, 36, W as u32, H as u32, 33, 44, 56, 160, 32];

fn reverse(data: &[u8]) -> Vec<u8> {
    data.as_chunks::<W>()
        .0
        .iter()
        .flat_map(|row| row.iter().rev().copied())
        .collect()
}

// Independent exposed lines, a wider middle character, and a lighter
// gradient visible under the last character's white knockout.
fn sample() -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let mut gray = vec![255; W * H];
    let mut ink = vec![0; W * H];
    let mut mask = vec![0; W * H];
    for y in 12..164 {
        let i = y * W + 12;
        let (edge, bank, tone) = match y {
            12..52 => (23, 16, 217),
            52..102 => (12, 10 + y % 2, 207),
            _ => (8, 6 + y % 2, 222 + ((y - 102) / 3) as u8),
        };
        gray[i - 4..=i + bank].fill(tone);
        if y < 52 {
            gray[i + 11] = 162;
            gray[i + 15] = 173;
        }
        mask[i + edge..i + 56 - edge].fill(1);
        ink[i + edge + 2..i + 54 - edge].fill(1);
        gray[i + edge + 2..i + 54 - edge].fill(27);
    }
    (gray, ink, mask)
}

#[test]
fn one_sided_wash_respects_the_rim_and_reflects_exactly() {
    let (mut gray, ink, data) = sample();
    let mut mark = ink.clone();
    let rim = 120 * W + 12 + 7;
    mark[rim] = 1;
    gray[rim + 6 * W - 1] = 34;
    let mut tones = vec![255; W * H];
    assert_eq!(
        print_fade(W, &gray, &mark, &PLAN, &ink, &data, &mut tones),
        Some(1)
    );
    assert_eq!(tones[rim], 0);
    assert_eq!(tones[rim + 6 * W], 0);
    assert!((218..=240).contains(&tones[rim + 12 * W]));
    assert!((202..=220).contains(&tones[70 * W + 12 + 12]));
    for (i, &v) in tones.iter().enumerate().filter(|&(_, v)| *v != 0) {
        assert!(i % W < W / 2 && v >= 203);
        if data[i] == 0 {
            assert!(gray[i] >= 248 && mark[i] == 0);
            assert!(data[i + 1] != 0 || data[i + W] != 0 || data[i - W] != 0);
        }
    }
    let mut other = vec![0; W * H];
    let mirrored = print_fade(
        W,
        &reverse(&gray),
        &reverse(&mark),
        &PLAN,
        &reverse(&ink),
        &reverse(&data),
        &mut other,
    );
    assert_eq!(mirrored, Some(1));
    assert_eq!(other, reverse(&tones));
}

#[test]
fn abstains_on_ambiguous_banks_plain_paper_or_missing_support() {
    let (gray, ink, data) = sample();
    let mut both = gray.clone();
    for (v, r) in both.iter_mut().zip(reverse(&gray)) {
        *v = (*v).min(r);
    }
    let mut tones = vec![19; W * H];
    let mut uneven = gray.clone();
    let mut alternating = gray.clone();
    let mut plain = gray.clone();
    let mut single = gray.clone();
    for i in 0..gray.len() {
        if data[i] == 0 {
            if i / W >= 52 && gray[i] < 248 {
                alternating[i] = if (i / W).is_multiple_of(2) { 207 } else { 235 };
            }
            plain[i] = 255;
            uneven[i] = (180 + (i * 37 + i / W * 13) % 75) as u8;
            if i % W == 23 {
                single[i] = 217;
            }
        }
    }
    for image in [&both, &plain, &uneven, &single, &alternating] {
        assert_eq!(
            print_fade(W, image, &ink, &PLAN, &ink, &data, &mut tones),
            Some(0)
        );
    }
    let mut small = PLAN;
    small[8] = 24;
    assert_eq!(
        print_fade(W, &gray, &ink, &small, &ink, &data, &mut tones),
        Some(0)
    );
    let zero = vec![0; W * H];
    assert_eq!(
        print_fade(W, &gray, &zero, &PLAN, &ink, &data, &mut tones),
        Some(0)
    );
    assert_eq!(
        print_fade(W, &gray, &ink, &PLAN, &ink, &zero, &mut tones),
        Some(0)
    );
    assert_eq!(
        print_fade(W, &gray, &ink, &PLAN, &ink, &data, &mut tones[1..]),
        None
    );
    assert_eq!(
        print_fade(W, &gray, &ink, &PLAN[..8], &ink, &data, &mut tones),
        None
    );
    assert!(tones.iter().all(|&v| v == 19));
}
