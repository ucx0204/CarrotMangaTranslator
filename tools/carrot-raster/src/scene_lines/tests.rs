use super::*;

const W: usize = 144;
const H: usize = 210;

fn interrupted_line(end: bool) -> (Vec<u8>, Vec<u8>) {
    let mut page = vec![255; W * H * 4];
    let mut mask = vec![0; W * H];
    for y in 0..H {
        for x in 0..W {
            let pos = y * W + x;
            let v = if [50, 95, 140].iter().any(|&cy| y.abs_diff(cy) < 10) && x.abs_diff(70) < 12 {
                mask[pos] = 1;
                if x.abs_diff(70) < 4 { 17 } else { 255 }
            } else if x == 70 && (end || y < 50) {
                74
            } else {
                175 + (y / 6) as u8
            };
            page[4 * pos..4 * pos + 3].fill(v);
        }
    }
    (page, mask)
}

#[test]
fn reconnects_supported_line_over_shaded_paper_only_in_the_mask() {
    let (page, mask) = interrupted_line(true);
    let mut result = vec![2; page.len()];
    assert_eq!(restore_scene_lines(W, &page, &mask, &mut result), Some(1));
    for (i, &m) in mask.iter().enumerate() {
        let p = 4 * i;
        if m == 0 {
            assert_eq!(result[p..p + 4], page[p..p + 4]);
        } else {
            let v = result[p];
            assert_eq!(result[p..p + 4], [v, v, v, 255]);
            if i % W == 70 {
                assert!(v < 136, "center {i}: {v}");
            }
            if (i % W).abs_diff(70) > 4 {
                assert!(v.abs_diff(175 + (i / W / 6) as u8) < 5);
            }
        }
    }
}

#[test]
fn unsupported_scene_does_not_publish_a_partial_patch() {
    let (page, mask) = interrupted_line(false);
    let mut out = vec![33; page.len()];
    assert_eq!(restore_scene_lines(W, &page, &mask, &mut out), Some(0));
    let (mut page, mut mask) = interrupted_line(true);
    assert_eq!(restore_scene_lines(W, &page, &mask[1..], &mut out), None);
    assert_eq!(restore_scene_lines(W, &page, &mask, &mut out[4..]), None);
    page[(44 * W + 50) * 4] = 0;
    assert_eq!(restore_scene_lines(W, &page, &mask, &mut out), Some(0));
    mask[0] = 1;
    assert_eq!(restore_scene_lines(W, &page, &mask, &mut out), Some(0));
    assert!(out.iter().all(|&v| v == 33));
}
