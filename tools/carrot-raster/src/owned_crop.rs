//! Extract the two model inputs and apply completed tiles without allocating
//! full-page masks. All windows refer to the same unscaled page coordinates.
use crate::{
    Rect,
    patch::{Patch, blend_local},
    white_paper::Region,
};

struct Tile {
    height: usize,
    crop: Rect,
    write: Rect,
}

impl Tile {
    fn read(width: usize, plan: &[u32]) -> Option<Self> {
        let height = *plan.get(16)? as usize;
        if width > 65535 || height > 65535 {
            return None;
        }
        let crop = Rect::read(plan)?;
        let write = Rect::read(&plan[4..])?;
        (crop.inside(width, height) && crop.intersection(write) == Some(write)).then_some(Self {
            height,
            crop,
            write,
        })
    }
}

fn extract(src: Region<'_>, crop: Rect, clip: Rect, dst: &mut [u8]) -> bool {
    let Some(area) = src.bounds.intersection(clip) else {
        dst.fill(0);
        return false;
    };
    let mut next = 0;
    let mut any = 0u8;
    for y in area.rows() {
        let row = crop.row(y, area);
        dst[next..row.start].fill(0);
        next = row.end;
        let bytes = &src.data[src.bounds.row(y, area)];
        for (&ink, out) in bytes.iter().zip(&mut dst[row]) {
            *out = u8::from(ink != 0);
            any |= ink;
        }
    }
    dst[next..].fill(0);
    any != 0
}

/// Input includes padding, validation must omit both padding and tile overlap.
/// A tile with no model ink is skipped, even if some other tile owns ink.
pub fn crop_planes(
    width: usize,
    input: &[u8],
    core: &[u8],
    plan: &[u32],
    local: &mut [u8],
    validation: &mut [u8],
) -> Option<usize> {
    let Tile {
        height,
        crop,
        write,
    } = Tile::read(width, plan)?;
    if plan.len() != 17 || crop.pixels()? != local.len() || local.len() != validation.len() {
        return None;
    }
    let input = Region::read(width, height, input, &plan[8..])?;
    let core = Region::read(width, height, core, &plan[12..])?;
    let active = extract(input, crop, crop, local);
    extract(core, crop, write, validation);
    Some(usize::from(active))
}

/// Constraint pixels limit seeds as well as destination writes. A seed
/// outside the crop is still visible within the feather distance.
pub fn blend_owned_crop(
    width: usize,
    generated: &[u8],
    core: &[u8],
    allowed: &[u8],
    plan: &[u32],
    bitmap: &mut [u8],
) -> Option<usize> {
    let Tile {
        height,
        crop,
        write,
    } = Tile::read(width, plan)?;
    if plan.len() != 20
        || plan[18] > 1
        || plan[19] > 1
        || width.checked_mul(height)?.checked_mul(4)? != bitmap.len()
    {
        return None;
    }
    let mask = Region::read(width, height, core, &plan[8..])?;
    let allowed = if plan[19] != 0 {
        Some(Region::read(width, height, allowed, &plan[12..])?)
    } else {
        None
    };
    let patch = Patch {
        width,
        bounds: crop,
        write,
        generated,
        mask,
        allowed,
        feather: plan[17] as usize,
        generated_alpha: plan[18] != 0,
    };
    blend_local(bitmap, patch).then_some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_the_whole_pair_before_writing_and_normalizes_the_overlap() {
        let mut plan = [4, 5, 6, 4, 6, 6, 3, 2, 5, 5, 3, 3, 4, 6, 6, 2, 9];
        let input = [37; 9];
        let core = [200; 12];
        let mut local = [117; 24];
        let mut proof = [29; 24];
        for malformed in [15, 16] {
            let mut words = plan;
            words[malformed] = 0;
            assert_eq!(
                crop_planes(10, &input, &core, &words, &mut local, &mut proof),
                None
            );
            assert_eq!(local, [117; 24]);
            assert_eq!(proof, [29; 24]);
        }
        assert_eq!(
            crop_planes(10, &input, &core, &plan, &mut local, &mut proof),
            Some(1)
        );
        for i in 0..24 {
            assert_eq!(local[i], u8::from(i / 6 < 3 && (1..4).contains(&(i % 6))));
            assert_eq!(
                proof[i],
                u8::from((1..3).contains(&(i / 6)) && (2..5).contains(&(i % 6)))
            );
        }
        plan[8] = 0;
        assert_eq!(
            crop_planes(10, &input, &core, &plan, &mut local, &mut proof),
            Some(0)
        );
        assert_eq!(local, [0; 24]);
    }

    #[test]
    fn checks_every_output_plane_and_can_feather_from_outside_the_patch() {
        let mut bitmap = vec![20; 20 * 19 * 4];
        let generated = vec![220; 10 * 14 * 4];
        let plan = [
            6, 4, 10, 14, 6, 5, 8, 13, 5, 6, 1, 1, 5, 4, 5, 6, 19, 4, 1, 1,
        ];
        let mut limit = [1; 30];
        for (i, v) in [
            (0, 7),
            (11, 0),
            (12, 19),
            (16, 0),
            (17, 256),
            (18, 2),
            (19, 2),
        ] {
            let mut wrong = plan;
            wrong[i] = v;
            assert_eq!(
                blend_owned_crop(20, &generated, &[33], &limit, &wrong, &mut bitmap),
                None
            );
            assert!(bitmap.iter().all(|&v| v == 20));
        }
        limit[10] = 0;
        assert_eq!(
            blend_owned_crop(20, &generated, &[33], &limit, &plan, &mut bitmap),
            Some(1)
        );
        assert!(bitmap.iter().all(|&v| v == 20));
        limit[10] = 1;
        limit[12] = 0;
        assert_eq!(
            blend_owned_crop(20, &generated, &[33], &limit, &plan, &mut bitmap),
            Some(1)
        );
        assert_eq!(bitmap[(6 * 20 + 6) * 4 + 3], 170);
        assert_eq!(bitmap[(6 * 20 + 7) * 4], 20);
        assert_eq!(bitmap[(17 * 20 + 6) * 4], 20);
    }
}
