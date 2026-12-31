//! Glyph placement and final lettering surface preparation.

use crate::{flow::Size, sound_nib};

pub mod anchors;
pub mod badges;
pub mod bitmap;
pub mod brush;
pub mod echo;
pub mod motion;
pub mod pen;
pub mod prints;
pub mod surface;
pub mod texture;
pub mod titles;

/// Match the slant of candidates still in contention after checking
/// stroke weight and legibility. No materialized RGBA image is needed.
pub fn glyph_profile(
    width: usize,
    mask: &[u8],
    settings: &[f64],
    histogram: &mut [f64],
) -> Option<usize> {
    Size::from_plane(mask.len(), width)?;
    let &[pen] = settings else {
        return None;
    };
    if !pen.is_finite() {
        return None;
    }
    sound_nib::mask_outline(width, mask, pen, histogram)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_malformed_trial_and_ray_buffers() {
        let mask = [0; 256];
        let mut data = [0.; 36];
        assert!(glyph_profile(16, &mask, &[f64::INFINITY], &mut data).is_none());
        assert!(glyph_profile(16, &mask, &[2., 1.], &mut data).is_none());
        assert!(glyph_profile(16, &mask, &[2.], &mut data[1..]).is_none());
        let src = [255; 1024];
        let mut stats = [0.; 10];
        assert!(brush::measure(16, &src, &[1.; 6], &mut [0], &mut stats).is_none());
        assert!(brush::measure(16, &src, &[f64::NAN; 7], &mut [0], &mut stats).is_none());
        assert!(brush::printed(16, &src, &mask[1..], &mut [0.; 2]).is_none());
        assert_eq!(data, [0.; 36]);
    }

    #[test]
    fn validates_surface_geometry_and_texture_before_painting() {
        let mut src = [255; 1024];
        let test = |paper: &[u8], axes: &mut [f64]| {
            surface::assess(
                16,
                &src,
                paper,
                axes,
                &mut [0; 8],
                &mut [0.; 4],
                &mut [0.; 11],
            )
        };
        assert!(test(&[2], &mut [0.; 64]).is_none());
        assert!(test(&[1], &mut [0.; 63]).is_none());
        assert_eq!(test(&[0], &mut [0.; 64]), Some(0));
        for values in [[1., 5., 2., 3., 0.], [1., 5., 2., 0., 0.9]] {
            assert!(texture::paint(16, &values, &[0.], &mut src).is_none());
        }
        assert_eq!(src, [255; 1024]);
    }
}
