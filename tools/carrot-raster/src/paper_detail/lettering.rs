//! Detector-backed title and balloon measurements.
use super::crop;
use crate::{
    Rect, components::plane, display, display_columns, glow::PrintedGlow,
    keyline::keyline_candidate, masks::distances, pattern::lettering_gray, press, project_mask,
    white_paper::Region,
};

fn projected(region: Region<'_>, target: Rect) -> Option<Vec<u8>> {
    let mut local = plane(target.pixels()?)?;
    project_mask(region.data, region.bounds, target, &mut local).then_some(local)
}

/// Opaque white faces and dark captions use opposite thresholds but
/// share the same clipped, unprojected detector and colour source.
pub fn caption_reading(
    stride: usize,
    bitmap: &[u8],
    instance: &[u8],
    layout: &[u32],
    output: &mut [u8],
    constraint: Option<&mut [u8]>,
) -> Option<usize> {
    if layout.len() != 8 {
        return None;
    }
    let bounds = Rect::read(layout)?;
    let view = crop(bitmap, stride, bounds)?;
    let instance = Region::read(stride, bitmap.len() / 4 / stride, instance, &layout[4..])?;
    let page = crate::caption::Print::page(view, stride, bounds, instance)?;
    match constraint {
        Some(limit) => page.envelope(output, limit),
        None => page.white_print(output),
    }
}

fn distance(region: Region<'_>, target: Rect) -> Option<Vec<f32>> {
    if region.bounds == target {
        return distances(region.data, target.w);
    }
    distances(&projected(region, target)?, target.w)
}

struct Detection<'a> {
    bounds: Rect,
    view: &'a [u8],
    instance: Region<'a>,
    selected: Rect,
}

impl<'a> Detection<'a> {
    fn read(
        stride: usize,
        bitmap: &'a [u8],
        instance: &'a [u8],
        layout: &[u32],
        len: usize,
    ) -> Option<Self> {
        let bounds = Rect::read(layout)?;
        if layout.len() != 12 || len != bounds.pixels()? || len > 1_500_000 {
            return None;
        }
        let view = crop(bitmap, stride, bounds)?;
        let instance = Region::read(stride, bitmap.len() / 4 / stride, instance, &layout[8..])?;
        Some(Self {
            bounds,
            view,
            instance,
            selected: Rect::read(&layout[4..])?,
        })
    }
}

/// Use the output as scratch for the paired-column test. The aligned
/// detector becomes the completed stencil only if both anchors can exist.
pub fn column_reading(
    stride: usize,
    bitmap: &[u8],
    instance: &[u8],
    layout: &[u32],
    data: &mut [u8],
) -> Option<usize> {
    let Detection {
        bounds,
        view,
        instance,
        selected,
    } = Detection::read(stride, bitmap, instance, layout, data.len())?;
    let page = crate::caption::Print::page(view, stride, bounds, instance)?;
    if !display_columns::possible(&page, bounds.w, selected, data)? {
        return Some(0);
    }
    let mut gray = plane(data.len())?;
    lettering_gray(view, stride, bounds.w, &mut gray).then_some(())?;
    display_columns::complete_columns(
        bounds.w,
        &gray,
        projected(instance, bounds)?,
        selected,
        data,
    )
}

/// Reuse the result buffer as the luminance window until the detector and
/// the independent title strokes agree on the missing ink. The projection
/// isn't needed for ordinary words without a title-shaped component.
pub fn display_reading(
    stride: usize,
    bitmap: &[u8],
    instance: &[u8],
    layout: &[u32],
    data: &mut [u8],
) -> Option<usize> {
    let Detection {
        bounds,
        view,
        instance,
        ..
    } = Detection::read(stride, bitmap, instance, layout, data.len())?;
    lettering_gray(view, stride, bounds.w, data).then_some(())?;
    let completed = display::selected(bounds.w, data, &layout[..8], || distance(instance, bounds))?;
    display::finish(&completed, bounds.w, data)
}

fn follows_region(bounds: Rect, tone: &[f32], keyline: &[u8], owner: Region<'_>) -> Option<bool> {
    let region = projected(owner, bounds)?;
    let (mut covered, mut marked) = (0usize, 0usize);
    for (&v, &on) in keyline.iter().zip(&region) {
        marked += usize::from(v != 0);
        covered += usize::from(v != 0 && on != 0);
    }
    // The owner can extend outside the local crop. Count all its pixels,
    // then check the observed overlap in both directions.
    let area = owner.data.iter().filter(|&&v| v != 0).count();
    if (covered as f64) < 0.95 * area as f64 || (covered as f64) < 0.78 * marked as f64 {
        return Some(false);
    }
    let distance = distances(&region, bounds.w)?;
    let (mut samples, mut dark, mut transitions) = (0, 0usize, 0usize);
    for (i, d) in distance.into_iter().enumerate() {
        if !(1.0..=6.0).contains(&d) || i.is_multiple_of(bounds.w) || region[i - 1] != 0 {
            continue;
        }
        samples += 1;
        dark += usize::from(tone[i] < 150.);
        transitions += usize::from((tone[i] - tone[i - 1]).abs() > 22.);
    }
    Some(
        samples >= 40
            && dark as f64 > samples as f64 * 0.32
            && transitions as f64 > samples as f64 * 0.14,
    )
}

/// A balloon owner permits only the measured hard outline. Without an
/// owner, keep the original soft, hard, pale-ring and keyline ordering.
pub fn glow_reading(
    stride: usize,
    bitmap: &[u8],
    instance: &[u8],
    owner: &[u8],
    layout: &[u32],
    data: &mut [u8],
) -> Option<usize> {
    let bounds = Rect::read(layout)?;
    if data.len() != bounds.pixels()? || data.len() > 1_500_000 {
        return None;
    }
    let view = crop(bitmap, stride, bounds)?;
    let height = bitmap.len() / 4 / stride;
    let instance = Region::read(stride, height, instance, layout.get(4..)?)?;
    let owner = match layout.len() {
        8 if owner.len() == 1 => None,
        12 => Some(Region::read(stride, height, owner, &layout[8..])?),
        _ => return None,
    };
    let ink = projected(instance, bounds)?;
    let glow = PrintedGlow::detect(bounds.w, &ink, owner.is_some(), Some(data))?;
    if owner.is_some() && !glow.possible() {
        return Some(0);
    }
    let mut tone = vec![0.; data.len()];
    press::tone(bounds.w, view, &[stride as u32], &mut tone)?;
    if glow.measure(&tone, data)? {
        return match owner {
            Some(region) => follows_region(bounds, &tone, data, region).map(usize::from),
            None => Some(1),
        };
    }
    drop(glow);
    if owner.is_some() {
        return Some(0);
    }
    keyline_candidate(&ink, &tone, bounds.w, false, data).map(usize::from)
}

/// Both repairs test for detector ink outside the current owner. If all
/// detector ink is already claimed, no crop of the same two windows can
/// expose another pixel. Compare those shared rows in place.
pub fn balloon_owned(
    stride: usize,
    instance: &[u8],
    owner: &[u8],
    layout: &[u32],
) -> Option<usize> {
    let hit = Rect::read(layout)?;
    let paper = Rect::read(layout.get(4..)?)?;
    if layout.len() != 8
        || hit.x + hit.w > stride
        || paper.x + paper.w > stride
        || instance.len() != hit.pixels()?
        || owner.len() != paper.pixels()?
        || instance.len() > 4_000_000
    {
        return None;
    }
    let common = hit.intersection(paper);
    for (y, line) in hit.rows().zip(instance.chunks_exact(hit.w)) {
        let Some(shared) = common.filter(|r| r.rows().contains(&y)) else {
            if line.iter().any(|&v| v != 0) {
                return Some(0);
            }
            continue;
        };
        let start = shared.x - hit.x;
        let end = start + shared.w;
        if line[..start].iter().chain(&line[end..]).any(|&v| v != 0)
            || line[start..end]
                .iter()
                .zip(&owner[paper.row(y, shared)])
                .any(|(&on, &covered)| on != 0 && covered == 0)
        {
            return Some(0);
        }
    }
    Some(1)
}
