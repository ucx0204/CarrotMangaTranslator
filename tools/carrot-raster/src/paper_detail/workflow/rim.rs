//! Trace a clipped balloon reading. Work only inside the word and keep
//! borrowed page-space owners, peers and the original composite separate.
use super::Layout;
use crate::{Rect, components::plane, masks::dilate_disk, white_paper::Region};

#[derive(Default)]
struct Evidence {
    selected: usize,
    dark: usize,
    matched: usize,
    missing: usize,
    missing_ink: usize,
    clipped: usize,
    contrast: usize,
}

impl Evidence {
    fn enough(&self) -> bool {
        let area = self.selected as f64;
        let dark = self.dark as f64;
        dark >= (area * 0.07).max(90.)
            && dark < area * 0.44
            && self.matched as f64 >= dark * 0.6
            && self.clipped as f64 > dark * 0.08
            && self.missing as f64 > (dark * 0.016).max(16.)
            && self.contrast as f64 > dark * 0.4
    }

    fn clipped_print(&self) -> bool {
        let area = self.selected as f64;
        let dark = self.dark as f64;
        let matched = self.matched as f64;
        area >= 1200.
            && dark < area * 0.5
            && matched >= dark * 0.48
            && matched >= area * 0.12
            && self.missing_ink as f64 >= matched * 0.16
            && self.clipped as f64 >= dark * 0.3
            && self.contrast as f64 >= matched * 0.48
    }
}

fn high_contrast(gray: &[u8], i: usize, x: usize, w: usize) -> bool {
    gray[i] < 80
        && ((x >= 4 && gray[i - 4] > 205)
            || (x + 4 < w && gray[i + 4] > 205)
            || (i >= 4 * w && gray[i - 4 * w] > 205)
            || (i + 4 * w < gray.len() && gray[i + 4 * w] > 205))
}

fn trace(
    f: &Layout,
    gray: &[u8],
    mark: &[u8],
    owner: Region<'_>,
    core: Region<'_>,
    peers: &[Rect],
    ink: &mut [u8],
) -> Evidence {
    let mut seen = Evidence::default();
    let w = f.bounds.w;
    ink.fill(0);
    for y in f.word.rows() {
        let v = f.bounds.y + y;
        for x in f.word.x..f.word.x + f.word.w {
            let i = y * w + x;
            let u = f.bounds.x + x;
            if mark[i] == 0 && peers.iter().any(|p| p.contains(u, v, 0)) {
                continue;
            }
            seen.selected += 1;
            if gray[i] > 128 {
                continue;
            }
            ink[i] = 1;
            seen.dark += 1;
            seen.matched += usize::from(mark[i]);
            seen.clipped += usize::from(!owner.contains(u, v));
            if !core.contains(u, v) {
                seen.missing += 1;
                seen.missing_ink += usize::from(mark[i]);
            }
            seen.contrast += usize::from(high_contrast(gray, i, x, w));
        }
    }
    seen
}

pub fn workflow_rim(
    stride: usize,
    gray: &[u8],
    mark: &[u8],
    masks: (&[u8], &[u8]),
    layout: &[u32],
    params: &[f64],
    data: &mut [u8],
) -> Option<usize> {
    let &[em] = params else {
        return None;
    };
    let f = Layout::read(stride, layout, em, gray.len())?;
    let owner = Region::read(stride, 65535, masks.0, layout.get(8..)?)?;
    let core = Region::read(stride, 65535, masks.1, layout.get(12..)?)?;
    let (boxes, tail) = layout.get(16..)?.as_chunks::<4>();
    if !tail.is_empty() || boxes.len() > 128 || data.len() != gray.len() || mark.len() != gray.len()
    {
        return None;
    }
    let mut peers = Vec::with_capacity(boxes.len());
    for words in boxes {
        let rect = Rect::read(words)?;
        if !rect.inside(stride, 65535) {
            return None;
        }
        peers.push(rect);
    }
    let evidence = trace(&f, gray, mark, owner, core, &peers, data);
    let clipped = !evidence.enough();
    if clipped && !evidence.clipped_print() {
        return Some(0);
    }
    // A rejected reading never allocates a second full plane.
    let w = f.bounds.w;
    let mut work = plane(data.len())?;
    if clipped {
        dilate_disk(mark, w, 1, &mut work);
        for (bit, &near) in data.iter_mut().zip(&work) {
            *bit &= near;
        }
    }
    dilate_disk(
        data,
        w,
        (0.16 * em).round().clamp(3., 6.) as usize,
        &mut work,
    );
    if clipped {
        // Keep the ownership limit in the second bit only on the path
        // that needs it. The host clips after merging with the core.
        dilate_disk(mark, w, (0.25 * em).round().clamp(4., 10.) as usize, data);
        for (v, edge) in data.iter_mut().zip(work) {
            *v = (*v << 1) | edge;
        }
        return Some(2);
    }
    data.copy_from_slice(&work);
    Some(1)
}
