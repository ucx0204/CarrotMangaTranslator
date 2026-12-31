//! Print glow and white keylines. A connected group must contain at least
//! three independently measured letters. Its anchors live on actual ink,
//! which prevents nested bounding boxes from sharing another group's vote.
use crate::{
    Component, Neighbors,
    components::{plane, scan},
    knockout::pale_rings,
    masks::distances,
    press::Kernel,
};

struct Glyph {
    component: Component,
    first: usize,
    // Only the 4 extremal sets are needed for both tone passes.
    edges: Vec<Edge>,
}
struct Edge {
    origin: usize,
    horizontal: bool,
    positive: bool,
}
struct Ray {
    radius: usize,
    horizontal: bool,
    terminal: usize,
}
struct Anchor {
    first: usize,
    rays: Vec<Ray>,
}

impl Glyph {
    fn read(component: Component, mask: &[u8], stride: usize) -> Option<Self> {
        let r = component.rect();
        let first = r.index(mask.iter().position(|&v| v != 0)?, stride);
        let mut edges = Vec::new();
        for horizontal in [true, false] {
            let (along, across) = if horizontal { (r.w, r.h) } else { (r.h, r.w) };
            for line in (0..across).step_by(2) {
                let local = |i| {
                    if horizontal {
                        line * r.w + i
                    } else {
                        i * r.w + line
                    }
                };
                let ink = |&i: &usize| mask[local(i)] != 0;
                if let Some(last) = (0..along).rfind(ink) {
                    let start = (0..=last).find(ink)?;
                    for (at, positive) in [(last, true), (start, false)] {
                        edges.push(Edge {
                            origin: r.index(local(at), stride),
                            horizontal,
                            positive,
                        });
                    }
                }
            }
        }
        Some(Self {
            component,
            first,
            edges,
        })
    }
}

fn collect(ink: &[u8], width: usize) -> Option<Vec<Glyph>> {
    let mut work = ink.to_vec();
    let mut glyphs = Vec::new();
    scan(&mut work, width, Neighbors::Eight, 9, |component, runs| {
        if component.width().max(component.height()) <= 66
            && component.width().min(component.height()) >= 3
        {
            let mask = component.rect().raster(runs, width)?;
            glyphs.push(Glyph::read(component, &mask, width)?);
        }
        Some(())
    })?;
    Some(glyphs)
}

fn keyline(samples: &[f64]) -> Option<usize> {
    let edge = (2..=11).find(|&i| samples[i] <= 150.)?;
    let bank = &samples[edge..edge + 4];
    (samples[..edge].iter().sum::<f64>() / edge as f64 >= 239.
        && bank.iter().all(|&v| v <= 171.)
        && bank.iter().sum::<f64>() / 4. <= 107.)
        .then_some(edge + 1)
}

fn falloff(samples: &[f64; 32]) -> Option<usize> {
    let mut bank = [0.; 9];
    bank.copy_from_slice(&samples[23..]);
    bank.sort_unstable_by(f64::total_cmp);
    let base = bank[4];
    if 255. - base < 46. || bank[8] - bank[0] > 15. {
        return None;
    }
    let fraction =
        |i: usize| ((samples[i] + samples[i + 1] + samples[i + 2]) / 3. - base) / (255. - base);
    let (near, mid, outer) = (fraction(0), fraction(4), fraction(9));
    if near < 0.52
        || mid < 0.24
        || outer < 0.06
        || near - mid < 0.025
        || mid - outer < 0.09
        || outer - fraction(15) < 0.036
    {
        return None;
    }
    if (3..20).any(|i| (samples[i] - samples[i - 3]) / 3. > 4.) {
        return None;
    }
    let cutoff = base + 0.035 * (255. - base);
    let radius = samples.iter().rposition(|&v| v > cutoff)? + 1;
    (radius <= 27).then_some(radius)
}

struct Raster<'a> {
    width: usize,
    ink: &'a [u8],
    tone: &'a [f32],
    hard: bool,
}
impl Raster<'_> {
    fn ray(&self, edge: &Edge) -> Option<Ray> {
        let length = if self.hard { 16 } else { 32 };
        let (pos, size, step) = if edge.horizontal {
            (edge.origin % self.width, self.width, 1)
        } else {
            (
                edge.origin / self.width,
                self.ink.len() / self.width,
                self.width,
            )
        };
        if (edge.positive && pos + length >= size) || (!edge.positive && pos < length) {
            return None;
        }
        let mut values = [0.; 32];
        for (j, v) in values[..length].iter_mut().enumerate() {
            let offset = (j + 1) * step;
            let i = if edge.positive {
                edge.origin + offset
            } else {
                edge.origin - offset
            };
            if self.ink[i] != 0 {
                return None;
            }
            *v = f64::from(self.tone[i]);
        }
        let radius = if self.hard {
            keyline(&values)?
        } else {
            falloff(&values)?
        };
        let terminal = if edge.positive {
            pos + radius
        } else {
            pos - radius
        };
        Some(Ray {
            radius,
            horizontal: edge.horizontal,
            terminal,
        })
    }

    fn surround(&self, glyphs: &[Glyph], out: &mut [u8]) -> Option<bool> {
        let mut anchors = Vec::new();
        let mut radii = Vec::new();
        let minimum = if self.hard { 2 } else { 3 };
        for glyph in glyphs {
            let rays: Vec<_> = glyph.edges.iter().filter_map(|e| self.ray(e)).collect();
            if rays.len() >= minimum {
                radii.extend(rays.iter().map(|r| r.radius));
                anchors.push(Anchor {
                    first: glyph.first,
                    rays,
                });
            }
        }
        if anchors.len() < 3 {
            return Some(false);
        }
        let q = if self.hard { 0.5 } else { 0.88 };
        let rank = (q * (radii.len() - 1) as f64) as usize;
        let radius = *radii.select_nth_unstable(rank).1 + if self.hard { 1 } else { 2 };
        let distances = distances(self.ink, self.width)?;
        let mut field = plane(out.len())?;
        for (bit, d) in field.iter_mut().zip(distances) {
            *bit = u8::from(d <= radius as f32);
        }
        anchors.sort_unstable_by_key(|a| a.first);
        out.fill(0);
        let mut selected = false;
        scan(&mut field, self.width, Neighbors::Eight, 1, |part, runs| {
            if part.area < 3 {
                return Some(());
            }
            let mut edges = Group::default();
            for run in runs {
                let range = run.range();
                let start = anchors.partition_point(|a| a.first < range.start);
                for a in anchors[start..].iter().take_while(|a| a.first < range.end) {
                    edges.add(a);
                }
                if edges.matches(self.hard) {
                    for row in runs {
                        out[row.range()].fill(1);
                    }
                    selected = true;
                    break;
                }
            }
            Some(())
        })?;
        Some(selected)
    }
}

#[derive(Default)]
struct Group {
    count: usize,
    horizontal: Vec<usize>,
    vertical: Vec<usize>,
}
impl Group {
    fn add(&mut self, anchor: &Anchor) {
        self.count += 1;
        for ray in &anchor.rays {
            let bins = if ray.horizontal {
                &mut self.horizontal
            } else {
                &mut self.vertical
            };
            let index = (ray.terminal + 1) / 3;
            if bins.len() < 4 && !bins.contains(&index) {
                bins.push(index);
            }
        }
    }
    fn matches(&self, hard: bool) -> bool {
        self.count >= 3 && (!hard || (self.horizontal.len() >= 4 && self.vertical.len() >= 4))
    }
}

pub fn measure(
    width: usize,
    ink: &[u8],
    tone: &[f32],
    flag: &[u8],
    out: &mut [u8],
) -> Option<usize> {
    if width == 0
        || !ink.len().is_multiple_of(width)
        || ink.len() > 1_500_000
        || ink.len() != tone.len()
        || ink.len() != out.len()
        || !matches!(flag, [0] | [1])
    {
        return None;
    }
    let letters = collect(ink, width)?;
    if letters.len() < 3 {
        return Some(0);
    }
    let hard = Raster {
        width,
        ink,
        tone,
        hard: true,
    };
    if flag[0] == 1 {
        return Some(usize::from(hard.surround(&letters, out)?));
    }
    let mut smooth = vec![0.; tone.len()];
    Kernel::Glow.apply(width, tone, &mut smooth)?;
    let soft = Raster {
        width,
        ink,
        tone: &smooth,
        hard: false,
    };
    if soft.surround(&letters, out)? || hard.surround(&letters, out)? {
        return Some(1);
    }
    let parts: Vec<_> = letters.iter().map(|g| g.component).collect();
    Some(usize::from(pale_rings(width, tone, ink, &parts, out)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_flat_ramps_and_art_edges() {
        let mut ramp = [170.; 32];
        for (i, v) in ramp.iter_mut().enumerate().take(16) {
            *v += 5. * (16 - i) as f64;
        }
        assert_eq!(falloff(&ramp), Some(16));
        ramp[9] = 250.;
        assert_eq!(falloff(&ramp), None);
        let mut line = [244.; 16];
        line[5..].fill(41.);
        assert_eq!(keyline(&line), Some(6));
        line[7] = 175.;
        assert_eq!(keyline(&line), None);
    }

    #[test]
    fn disconnected_letters_on_the_page_boundary_do_not_wrap() {
        for w in [3, 4, 5, 11, 20] {
            let ink: Vec<_> = (0..w * 44).map(|i| u8::from(i / w % 5 < 3)).collect();
            let mut out = vec![8; ink.len()];
            assert_eq!(
                measure(w, &ink, &vec![249.; ink.len()], &[0], &mut out),
                Some(0)
            );
        }
    }
}
