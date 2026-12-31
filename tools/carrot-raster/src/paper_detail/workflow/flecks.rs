//! Complete small detached brush islands on verified white stock. The
//! caller still decides whether the source text can justify a missing pair.
use super::Layout;
use crate::{
    components::{Component, Neighbors, plane, scan},
    masks::dilate_disk,
    white_paper::Region,
};

fn fits(f: &Layout, c: Component) -> bool {
    let r = f.word;
    c.left >= r.x
        && c.right <= r.x + r.w
        && c.top >= r.y
        && c.bottom <= r.y + r.h
        && c.area as f64 <= 18_f64.max(f.em * f.em * 0.018)
        && c.width().max(c.height()) as f64 <= 5_f64.max(f.em * 0.19)
}

fn at_edge(c: Component, em: f64) -> bool {
    em >= 23. && c.area as f64 <= em * em * 0.018 && c.width().max(c.height()) as f64 <= em * 0.19
}

/// Zero means no registered dark pixel survived. One means the dry brush
/// pass ran, so the caller may check terminal punctuation on this same crop.
pub fn workflow_flecks(
    stride: usize,
    gray: &[u8],
    mark: &[u8],
    owner: &[u8],
    layout: &[u32],
    params: &[f64],
    masks: (&mut [u8], &mut [u8]),
) -> Option<usize> {
    let &[em, edge @ (0. | 1.)] = params else {
        return None;
    };
    let n = gray.len();
    let f = Layout::read(stride, layout, em, n)?;
    let limit = match layout.len() {
        8 if owner.len() == 1 => None,
        12 => Some(Region::read(stride, 65535, owner, &layout[8..])?),
        _ => return None,
    };
    let (ink, data) = masks;
    if mark.len() != n || data.len() != n || ink.len() != n {
        return None;
    }
    if edge == 0. && !(0..n).any(|i| mark[i] != 0 && data[i] == 0 && gray[i] < 175) {
        return Some(0);
    }
    let w = f.bounds.w;
    let mut cover = plane(n)?;
    let mut remaining = plane(n)?;
    let radius = (em * 0.19).ceil().clamp(9., 12.) as usize;
    dilate_disk(ink, w, radius, &mut cover);
    for i in 0..n {
        remaining[i] = u8::from(gray[i] < 245 && data[i] == 0);
    }
    // Keep the borrowed masks unchanged until the whole scan succeeds.
    // Each disjoint island can reuse its own bytes of the binary cover.
    let mut found = false;
    scan(&mut remaining, w, Neighbors::Eight, 1, |c, runs| {
        if !fits(&f, c) {
            return Some(());
        }
        let mut marked = 0;
        for i in runs.iter().flat_map(|r| r.range()) {
            if cover[i] == 0
                || limit.is_some_and(|r| !r.contains(f.bounds.x + i % w, f.bounds.y + i / w))
            {
                return Some(());
            }
            marked += usize::from(mark[i]);
        }
        if marked * 5 >= c.area || (edge == 1. && at_edge(c, em)) {
            found = true;
            for run in runs {
                cover[run.range()].fill(2);
            }
        }
        Some(())
    })?;
    if found {
        for i in 0..n {
            if cover[i] == 2 {
                ink[i] = 1;
                data[i] = 1;
            }
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::workflow_flecks;

    const W: usize = 40;
    const N: usize = W * 36;
    const LAYOUT: [u32; 12] = [20, 30, 40, 36, 22, 32, 36, 32, 20, 30, 40, 36];
    const CENTER: usize = W * 16 + 16;

    #[test]
    fn islands_need_ownership_of_every_pixel_before_extending_both_planes() {
        let mut gray = [255; N];
        let mut mark = [0; N];
        for row in 15..18 {
            let i = row * W + 20;
            gray[i..i + 4].fill(50);
            mark[i] = 1;
        }
        let mut owner = [1; N];
        let mut ink = [0; N];
        ink[CENTER] = 1;
        let mut data = ink;
        for allowed in [0, 1] {
            owner[17 * W + 23] = allowed;
            assert_eq!(
                workflow_flecks(
                    96,
                    &gray,
                    &mark,
                    &owner,
                    &LAYOUT,
                    &[17., 0.],
                    (&mut ink, &mut data)
                ),
                Some(1)
            );
            assert_eq!(ink, data);
            assert_eq!(
                data.iter().filter(|&&v| v == 1).count(),
                1 + 12 * usize::from(allowed)
            );
        }
    }

    #[test]
    fn page_edge_exception_is_local_and_invalid_metadata_does_not_write() {
        let mut gray = [255; N];
        gray[CENTER + 5] = 80;
        gray[CENTER + 15] = 80;
        let mut ink = [0; N];
        ink[CENTER] = 1;
        let mut data = ink;
        for (edge, status) in [(2., None), (0., Some(0)), (1., Some(1))] {
            assert_eq!(
                workflow_flecks(
                    96,
                    &gray,
                    &[0; N],
                    &[0],
                    &LAYOUT[..8],
                    &[24., edge],
                    (&mut ink, &mut data)
                ),
                status
            );
            assert_eq!(ink, data);
            assert_eq!(ink[CENTER + 5], u8::from(edge == 1.));
            assert_eq!(ink[CENTER + 15], 0);
        }
    }
}
