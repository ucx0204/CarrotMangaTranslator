use super::complete;

const W: usize = 80;
const H: usize = 94;
const N: usize = W * H;
const PLAN: [u32; 14] = [10, 20, 80, 94, 20, 28, 64, 74, 16, 10, 20, 80, 94, 1];
const DOT: usize = 11 * W + 45;

struct Sheet {
    gray: Vec<u8>,
    mark: Vec<u8>,
    data: Vec<u8>,
    owner: Vec<u8>,
}

impl Sheet {
    fn read(&self) -> Vec<u32> {
        let mut out = vec![u32::MAX; 128];
        let n = complete(
            W,
            &self.gray,
            &self.mark,
            &self.owner,
            &PLAN,
            (&self.data, &[255; 3]),
            &mut out,
        )
        .unwrap();
        out.truncate(n);
        out
    }
}

// Three registered main letters to the left. The top half of the narrow
// annotation is covered. A light accent sits inside its bounding box.
fn clipped(height: usize) -> Sheet {
    let mut gray = vec![255; N];
    let mut mark = vec![0; N];
    let mut data = vec![0; N];
    for top in [10, 34, 58] {
        for y in top..top + 12 {
            for i in y * W + 24..y * W + 36 {
                gray[i] = 24;
                mark[i] = 1;
                data[i] = 1;
            }
        }
    }
    for y in 10..10 + height {
        let right = if y + 2 >= 10 + height { 47 } else { 43 };
        for i in y * W + 40..y * W + right {
            gray[i] = 102;
            data[i] = u8::from(y < 22);
            mark[i] = u8::from(y < 16);
        }
    }
    gray[DOT..DOT + 2].copy_from_slice(&[126, 139]);
    gray[DOT + W..DOT + W + 2].copy_from_slice(&[194, 144]);
    mark[DOT + W] = 1;
    Sheet {
        gray,
        mark,
        data,
        owner: vec![1; N],
    }
}

#[test]
fn a_partly_registered_note_can_include_its_own_marked_accent() {
    let mut sheet = clipped(18);
    let result = sheet.read();
    assert_eq!(result.len(), 30);
    for i in [DOT, DOT + 1, DOT + W, DOT + W + 1, 27 * W + 46] {
        assert!(result.contains(&(i as u32)));
    }
    sheet.owner[DOT] = 0;
    assert_eq!(sheet.read().len(), 26);
    sheet.owner[DOT] = 1;
    sheet.mark[DOT + W] = 0;
    let remaining = sheet.read();
    assert_eq!(remaining.len(), 26);
    assert!(remaining.iter().all(|&i| i as usize >= 22 * W));
    for y in 10..14 {
        sheet.gray[y * W + 45..y * W + 47].fill(72);
    }
    assert_eq!(sheet.read(), remaining);
}

#[test]
fn rounded_height_needs_ink_and_never_authorizes_nearby_dust() {
    assert!(clipped(19).read().is_empty());
    let mut sheet = clipped(18);
    for y in 20..22 {
        sheet.data[y * W + 40..y * W + 43].fill(0);
    }
    assert!(sheet.read().is_empty());
    let mut sheet = clipped(18);
    sheet.mark[15 * W + 40..15 * W + 43].fill(0);
    assert!(sheet.read().is_empty());
    let mut sheet = clipped(18);
    for i in [DOT, DOT + 1, DOT + W, DOT + W + 1] {
        sheet.gray.swap(i, i + 3);
        sheet.mark.swap(i, i + 3);
    }
    assert_eq!(sheet.read().len(), 26);
}

#[test]
fn a_faint_accent_needs_a_dark_pixel_and_white_surrounds() {
    let mut sheet = clipped(18);
    sheet.gray[DOT] = 135;
    assert_eq!(sheet.read().len(), 26);
    sheet.gray[DOT] = 134;
    assert_eq!(sheet.read().len(), 30);
    sheet.gray[DOT + 3] = 48;
    assert!(sheet.read().is_empty());
}
