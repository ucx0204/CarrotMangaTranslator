//! Colour a generated window only after testing the original paper. The
//! surrounding colour belongs to the prediction context. On a clipped
//! balloon the displayed paper may instead follow the *inside* of the rim.
use crate::{
    Component, Rect,
    components::{Neighbors, Run, plane, scan},
    rgba::{Image, Pixel, Rgb, spread},
    white_paper::Region,
};

mod ramp;
mod ring;

struct Input<'a> {
    page: Image<'a>,
    occupied: Region<'a>,
    core: Option<Region<'a>>,
    crop: Rect,
    native: bool,
    context: bool,
}

enum Fill {
    Solid(Rgb),
    Ramp(ramp::Gradient),
}

struct Edit {
    bounds: Rect,
    runs: Vec<Run>,
    context: Option<Rgb>,
    final_fill: Option<Fill>,
}

impl Input<'_> {
    fn page_rect(&self, part: Component) -> Rect {
        Rect {
            x: self.occupied.bounds.x + part.left,
            y: self.occupied.bounds.y + part.top,
            ..part.rect()
        }
    }

    fn dominant(&self, part: Component, runs: &[Run], color: Rgb) -> bool {
        let limit = (part.area * 4).div_ceil(5);
        let mut passing = 0;
        let mut seen = 0;
        for run in runs {
            let section = run.range();
            let start = self.occupied.bounds.index(section.start, self.page.width);
            for px in &self.page.pixels[start..start + section.len()] {
                passing += usize::from(spread(px, color) <= 24);
            }
            seen += section.len();
            if passing >= limit {
                return true;
            }
            if passing + part.area - seen < limit {
                return false;
            }
        }
        false
    }

    fn decide(&self, part: Component, runs: &[Run], edits: &mut Vec<Edit>) -> Option<()> {
        let b = self.page_rect(part);
        if self.crop.intersection(b).is_none() {
            return Some(());
        }
        let exterior = self.exterior(b, runs)?;
        let unsupported = self.native
            && self.core.is_some()
            && exterior.is_some_and(|c| !self.dominant(part, runs, c));
        let mut color = exterior.filter(|_| !unsupported);
        if color.is_none()
            && let Some(core) = self.core
        {
            color = self.interior(part, runs, core)?;
        }
        let mut final_fill = color.map(Fill::Solid);
        if final_fill.is_none() && unsupported && part.area == b.pixels()? {
            final_fill = ramp::verified(self.page, b, self.core?).map(Fill::Ramp);
        }
        let context = exterior.filter(|_| self.context);
        if final_fill.is_some() || context.is_some() {
            let mut spans = Vec::new();
            spans.try_reserve_exact(runs.len()).ok()?;
            spans.extend_from_slice(runs);
            edits.try_reserve(1).ok()?;
            edits.push(Edit {
                bounds: b,
                runs: spans,
                context,
                final_fill,
            });
        }
        Some(())
    }

    fn apply(&self, edits: Vec<Edit>, pixels: &mut [Pixel], context: &mut [Pixel]) {
        let crop = self.crop;
        let source = self.occupied.bounds;
        for edit in edits {
            for run in edit.runs {
                let span = run.range();
                let y = source.y + span.start / source.w;
                if !crop.rows().contains(&y) {
                    continue;
                }
                let left = source.x + span.start % source.w;
                let end = (left + span.len()).min(crop.x + crop.w);
                for x in left.max(crop.x)..end {
                    let i = (y - crop.y) * crop.w + x - crop.x;
                    if let Some(c) = edit.context {
                        paint(&mut context[i], c, self.native);
                    }
                    match &edit.final_fill {
                        Some(Fill::Solid(c)) => paint(&mut pixels[i], *c, self.native),
                        Some(Fill::Ramp(profile)) => paint(
                            &mut pixels[i],
                            profile.sample(x - edit.bounds.x, y - edit.bounds.y),
                            true,
                        ),
                        None => {}
                    }
                }
            }
        }
    }
}

fn paint(pixel: &mut Pixel, color: Rgb, native: bool) {
    let alpha = if native { pixel[3] } else { 255 };
    for (dst, channel) in pixel[..3].iter_mut().zip(color) {
        *dst = channel.min(alpha);
    }
}

/// Flags are native alpha, speech bubble, supplied core and separate context.
/// All analysis and scratch allocation finish before either candidate changes.
pub fn flat_candidate(
    width: usize,
    source: &[u8],
    constraint: &[u8],
    core: &[u8],
    plan: &[u32],
    generated: &mut [u8],
    context: &mut [u8],
) -> Option<usize> {
    if plan.len() != 13 || plan[12] > 15 {
        return None;
    }
    let flags = plan[12];
    let page = Image::new(width, source)?;
    let crop = Rect::read(plan)?;
    let use_context = flags & 8 != 0;
    if !crop.inside(width, page.height)
        || crop.pixels()?.checked_mul(4)? != generated.len()
        || (if use_context { generated.len() } else { 1 }) != context.len()
    {
        return None;
    }
    let occupied = Region::read(width, page.height, constraint, &plan[4..])?;
    let core = if flags & 6 == 6 {
        Some(Region::read(width, page.height, core, &plan[8..])?)
    } else {
        None
    };
    let input = Input {
        page,
        occupied,
        core,
        crop,
        native: flags & 1 != 0,
        context: use_context,
    };
    let mut edits = Vec::new();
    let mut work = plane(constraint.len())?;
    work.copy_from_slice(constraint);
    scan(
        &mut work,
        occupied.bounds.w,
        Neighbors::Eight,
        16,
        |part, runs| input.decide(part, runs, &mut edits),
    )?;
    input.apply(
        edits,
        generated.as_chunks_mut::<4>().0,
        context.as_chunks_mut::<4>().0,
    );
    Some(1)
}
