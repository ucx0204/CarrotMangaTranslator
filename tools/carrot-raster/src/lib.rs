//! Raster primitives shared by native clients and the desktop host.
//! Buffers belong to the caller. No files, threads, runtime or GPU required.
#![deny(unsafe_op_in_unsafe_fn)]
pub mod adjacent_ink;
pub mod art_composite;
pub mod artwork;
pub mod backdrop;
pub mod background_brush;
mod balloon;
pub mod balloon_aside;
pub mod balloon_layout;
pub mod balloon_marks;
pub mod balloon_opacity;
pub mod balloon_support;
pub mod brush;
pub mod brush_grain;
pub mod brush_layers;
pub mod brush_lines;
pub mod bubble_gutter;
pub mod bubble_profile;
pub mod burst_paper;
mod byte_planes;
pub mod calibration;
pub mod caption;
pub mod caption_band;
pub mod caption_column;
pub mod caption_decode;
pub mod caption_residue;
pub mod change_stats;
mod chapter_blocks;
pub mod closed_paper;
pub mod colour_print;
mod components;
mod composite;
pub mod condition_ink;
pub mod contour_tips;
pub mod counter_walk;
pub mod cover;
pub mod crops;
pub mod dash;
mod detector;
mod dialogue;
pub mod dialogue_fields;
pub mod dialogue_marks;
pub mod dialogue_pen;
pub mod diamond;
pub mod display;
pub mod display_columns;
pub mod dotted;
pub mod drawing;
pub mod edge_boundary;
pub mod edge_tone;
pub mod edit_coverage;
pub mod edit_evidence;
pub mod edit_selection;
pub mod editor_layers;
pub mod editorial;
pub mod external_patch;
mod ffi;
pub mod flat_candidate;
mod flood;
mod flow;
mod font_ink;
mod font_view;
pub mod frame_corner;
pub mod framed;
pub mod glow;
pub mod glyph_bank;
pub mod glyph_sheet;
mod glyphs;
pub mod ink_field;
#[cfg(target_arch = "x86_64")]
mod ink_lanes;
pub mod ink_render;
pub mod ink_shape;
pub mod ink_surface;
pub mod jacket_lines;
pub mod jpeg_probe;
mod keyline;
pub mod knockout;
pub mod lattice;
mod layout;
pub mod layout_regions;
pub mod letter_art;
pub mod letter_edges;
pub mod letter_grid;
pub mod letter_islands;
pub mod letter_join;
pub mod letter_orientation;
pub mod letter_transfer;
mod lettering;
pub mod light_tint;
pub mod line_breaks;
pub mod margin_print;
pub mod mask_evidence;
mod masks;
pub mod matte;
pub mod model_frame;
pub mod model_resize;
mod ocr;
pub mod ocr_grid;
pub mod outline;
pub mod outline_guard;
pub mod owned_crop;
mod ownership;
mod packed_rgb;
pub mod page_codec;
pub mod page_context;
pub mod page_exchange;
mod paper;
pub mod paper_cells;
pub mod paper_checks;
pub mod paper_detail;
pub mod paper_donors;
pub mod paper_edges;
pub mod paper_ink;
pub mod paper_marks;
pub mod paper_patch;
pub mod paper_repair;
pub mod paper_retry;
pub mod paper_surface;
mod partition;
mod patch;
mod pattern;
mod pen;
pub mod pen_skeleton;
mod pigment;
pub mod plate_edge;
mod poisson;
pub mod press;
pub mod print;
pub mod print_chroma;
pub mod print_columns;
pub mod print_density;
pub mod print_finish;
pub mod print_noise;
pub mod print_owner;
pub mod print_shade;
pub mod print_wave;
pub mod printed_strokes;
pub mod prior_graph;
pub mod prior_pixels;
pub mod psd_plates;
pub mod psd_proof;
pub mod publisher;
pub mod reading_geometry;
pub mod reading_layout;
pub mod reading_proof;
pub mod redaction;
pub mod reference_rows;
mod registration;
pub mod repair_checks;
pub mod reviewed_sound;
pub mod rgba;
pub mod ruled_gutter;
pub mod rules;
pub mod sampled;
mod scanlines;
pub mod scene_lines;
pub mod screen;
pub mod screen_imprint;
pub mod screen_lattice;
pub mod screen_sample;
pub mod screen_texture;
pub mod screened_sound;
mod shoulders;
pub mod small_readings;
pub mod sound_carriage;
pub mod sound_contour;
pub mod sound_field;
pub mod sound_fit;
pub mod sound_lanes;
pub mod sound_nib;
pub mod sound_paper;
pub mod sound_points;
pub mod sound_separation;
pub mod source_paper;
pub mod speed_lines;
mod stock;
mod stroke;
pub mod stroke_paper;
pub mod style;
pub mod subtitle;
pub mod supernova;
mod support;
pub mod tensor_frame;
pub mod text_tails;
mod texture;
pub mod title_stock;
pub mod uniform_screen;
pub mod vertical;
pub mod voice_cluster;
pub mod voice_scores;
pub mod white_halo;
pub mod white_paper;
pub mod white_ringing;
pub mod window_ops;
mod windows;

pub use balloon::{erode_one, fill_enclosed, source_font_core};
pub use byte_planes::reorder_byte_planes;
pub use chapter_blocks::chapter_block_ranges;
pub use components::{Component, Neighbors, mask_components};
pub use composite::{Layer, accumulate_alpha, blend_binary, blend_sparse, plan_alpha};
pub use detector::{DetectorSize, detector_input};
pub use dialogue::flat_dialogue;
pub use flood::{Flood, balloon_flood};
pub use flow::follow_ink;
pub use font_ink::{Grayscale, font_ink_components, font_morphology};
pub use font_view::{font_foreground, font_view};
pub use glyphs::printed_glyphs;
pub use keyline::printed_keyline;
pub use layout::{claim_logits, clip_logits, layout_mask, merge_logits};
pub use lettering::{align_ink, grow_alpha};
pub use masks::{boundary_distances, dilate_disk, mask_distances};
pub use ocr::{RegionMask, detection_mask, mask_intersection, mask_profile, union_into};
pub use ownership::{Partition, ownership_field, partition_mask};
pub use paper::fit_paper;
pub use partition::lossless_cut;
pub use patch::{Patch, blend_patch, dilate_square};
pub use pattern::{classify_pattern, lettering_gray, sample_pattern};
pub use pigment::printed_pigment;
pub use poisson::{poisson_plan, poisson_step};
pub use registration::{RegisteredPatch, composite_registered, fit_registration};
pub use scanlines::{filter_mask, filter_rgba, unfilter_mask, unfilter_rgb, unfilter_rgba};
pub use support::glyph_support;
pub use texture::{expression_cells, texture_cells};
pub use windows::{InstanceGrid, Rect, mask_bounds, project_mask, rasterize_instance};

const OUTSIDE: u16 = 4096;

const fn seed_table() -> [u16; 256] {
    let mut table = [OUTSIDE; 256];
    let mut i = 48;
    while i < 256 {
        table[i] = ((255 - i as u16) * 12 + 127) / 255;
        i += 1;
    }
    table
}

const SEEDS: [u16; 256] = seed_table();

/// Two-pass distance from a stroke or its inverse in twelfths of a pixel.
/// Exactly as in the renderer, the four edges keep their initial values.
/// Returns false on a malformed grid without modifying the destination.
pub fn ink_distances(mask: &[u8], width: usize, inside: bool, out: &mut [u16]) -> bool {
    if width == 0 || mask.len() != out.len() || !mask.len().is_multiple_of(width) {
        return false;
    }
    if inside {
        sweep::<true>(mask, width, out)
    } else {
        sweep::<false>(mask, width, out)
    }
}

// A seed is at most ten twelfths of a pixel away, so a neighbouring
// step (at least twelve) can never lower it. The inverse map has
// many such seeds on blank paper. For the outer halo keep the dense
// sweep so an empty row has no per-pixel branch.
fn sweep<const INSIDE: bool>(mask: &[u8], width: usize, out: &mut [u16]) -> bool {
    #[cfg(target_arch = "x86_64")]
    if width >= (if INSIDE { 48 } else { 26 })
        && mask.len() / width >= 3
        && is_x86_feature_detected!("avx2")
    {
        // SAFETY: AVX2 was checked and both planes have the same valid shape.
        unsafe {
            ink_lanes::run::<INSIDE>(mask, width, out);
        }
        return true;
    }
    sweep_scalar::<INSIDE>(mask, width, out)
}

fn sweep_scalar<const INSIDE: bool>(mask: &[u8], width: usize, out: &mut [u16]) -> bool {
    let invert = if INSIDE { u8::MAX } else { 0 };
    for (d, &opacity) in out.iter_mut().zip(mask) {
        *d = SEEDS[(opacity ^ invert) as usize];
    }
    let height = mask.len() / width;
    if width < 3 || height < 3 {
        return true;
    }
    for y in 1..height - 1 {
        let (prefix, suffix) = out.split_at_mut(y * width);
        let prev = &prefix[prefix.len() - width..];
        let row = &mut suffix[..width];
        let mut left = row[0];
        for (value, edge) in row[1..width - 1].iter_mut().zip(prev.windows(3)) {
            if INSIDE && *value <= 12 {
                left = *value;
                continue;
            }
            left = (*value)
                .min(left + 12)
                .min(edge[1] + 12)
                .min(edge[0].min(edge[2]) + 17);
            *value = left;
        }
    }
    for y in (1..height - 1).rev() {
        let (prefix, suffix) = out.split_at_mut((y + 1) * width);
        let next = &suffix[..width];
        let row = &mut prefix[y * width..];
        let mut right = row[width - 1];
        for (value, edge) in row[1..width - 1].iter_mut().zip(next.windows(3)).rev() {
            if INSIDE && *value <= 12 {
                right = *value;
                continue;
            }
            right = (*value)
                .min(right + 12)
                .min(edge[1] + 12)
                .min(edge[0].min(edge[2]) + 17);
            *value = right;
        }
    }
    true
}

/// Binary mask of changed pixels. Small colour and alpha variations up to
/// two levels are rounding noise. Inputs may be views of a larger bitmap.
pub fn bitmap_difference(before: &[u8], after: &[u8], out: &mut [u8]) -> bool {
    if out.len() > before.len().min(after.len()) / 4 {
        return false;
    }
    let (before, _) = before.as_chunks::<4>();
    let (after, _) = after.as_chunks::<4>();
    let (left, rest_a) = before[..out.len()].as_chunks::<16>();
    let (right, rest_b) = after[..out.len()].as_chunks::<16>();
    let (groups, tail) = out.as_chunks_mut::<16>();
    // Most of the page was not touched. Skip whole cache lines and let
    // LLVM vectorize the fixed-size comparison in changed areas.
    for ((a, b), dst) in left.iter().zip(right).zip(groups) {
        if a == b {
            dst.fill(0);
        } else {
            for i in 0..16 {
                dst[i] = pixel_changed(&a[i], &b[i]);
            }
        }
    }
    for ((a, b), value) in rest_a.iter().zip(rest_b).zip(tail) {
        *value = pixel_changed(a, b);
    }
    true
}

fn pixel_changed(a: &[u8; 4], b: &[u8; 4]) -> u8 {
    let maximum = a[0]
        .abs_diff(b[0])
        .max(a[1].abs_diff(b[1]))
        .max(a[2].abs_diff(b[2]))
        .max(a[3].abs_diff(b[3]));
    u8::from(maximum > 2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distance_seeds_cover_all_opacity_values_and_inverse() {
        let ramp: Vec<_> = (0..=255u8).collect();
        let mut out = [0; 256];
        for inside in [false, true] {
            assert!(ink_distances(&ramp, 1, inside, &mut out));
            for (&input, actual) in ramp.iter().zip(out) {
                let a = if inside { 255 - input } else { input };
                let seed = if a < 48 {
                    4096
                } else {
                    ((255 - a) as f64 * 12. / 255.).round() as u16
                };
                assert_eq!(actual, seed);
            }
        }
    }

    #[test]
    fn distance_sweeps_both_ways_and_keeps_border() {
        let mut alpha = [0; 9 * 13];
        alpha[4 + 6 * 9] = 255;
        let mut out = [0; 9 * 13];
        assert!(ink_distances(&alpha, 9, false, &mut out));
        for (i, v) in out.into_iter().enumerate() {
            let x = (i % 9).abs_diff(4);
            let y = (i / 9).abs_diff(6);
            let d = x.min(y) * 17 + x.abs_diff(y) * 12;
            assert_eq!(v, if x == 4 || y == 6 { OUTSIDE } else { d as u16 });
        }
        assert!(!ink_distances(&alpha, 0, true, &mut out));
        assert!(!ink_distances(&alpha, 5, true, &mut out));
        assert!(!ink_distances(&alpha, 9, true, &mut out[1..]));
    }

    #[test]
    fn sparse_and_dense_masks_include_partial_last_groups() {
        let mut a = [22u8; 257];
        let mut b = [22u8; 265];
        for i in 64..a.len() {
            a[i] = (i as u8).wrapping_mul(173);
            b[i] = if i % 9 == 0 {
                a[i].wrapping_add(3)
            } else {
                a[i].saturating_sub(2)
            };
        }
        for n in 0..=64 {
            let mut out = [9u8; 65];
            assert!(bitmap_difference(&a[1..], &b[1..], &mut out[..n]));
            assert_eq!(out[n], 9);
            for (i, value) in out.iter().take(n).enumerate() {
                let diff = (1 + 4 * i..5 + 4 * i).any(|p| a[p].abs_diff(b[p]) > 2);
                assert_eq!(*value, u8::from(diff));
            }
        }
    }

    #[test]
    fn checks_all_four_channels_including_alpha() {
        let before = [120u8; 32];
        let mut after = before;
        for i in 0..8 {
            after[i * 4 + i % 4] = if i < 4 { 118 } else { 123 };
        }
        let mut out = [9u8; 8];
        assert!(!bitmap_difference(&before, &after[..31], &mut out));
        assert_eq!(out, [9; 8]);
        assert!(bitmap_difference(&before, &after, &mut out));
        assert_eq!(out, [0, 0, 0, 0, 1, 1, 1, 1]);
    }
}
