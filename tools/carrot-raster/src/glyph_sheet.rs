//! Rasterise individual upright, rotated and bent glyphs from a shared
//! sheet. The browser supplies font outlines. The projection uses the
//! renderer’s sine and cosine, avoiding platform libm discrepancies.
use crate::{Rect, flow::Size, rgba::Image};

mod tiles;
use tiles::Tile;

fn extent(src: Image<'_>, cell: Rect) -> Option<Rect> {
    let (mut x, mut y) = (cell.x + cell.w, cell.y + cell.h);
    let (mut right, mut bottom) = (0usize, 0usize);
    for j in cell.rows() {
        let row = &src.pixels[src.full().row(j, cell)];
        let Some(first) = row.iter().position(|p| p[3] >= 20) else {
            continue;
        };
        let last = row.iter().rposition(|p| p[3] >= 20)?;
        x = x.min(cell.x + first);
        right = right.max(cell.x + last + 1);
        y = y.min(j);
        bottom = j + 1;
    }
    if right == 0
        || x == cell.x
        || y == cell.y
        || right == cell.x + cell.w
        || bottom == cell.y + cell.h
    {
        return None;
    }
    Some(Rect {
        x,
        y,
        w: right - x,
        h: bottom - y,
    })
}

/// A clipped or blank cell is diagnosed by the host at its exact index.
/// The caller discards all scratch output on a refused sheet.
pub fn bounds(width: usize, src: &[u8], cells: &[u32], out: &mut [u32]) -> Option<usize> {
    let image = Image::new(width, src)?;
    if cells.is_empty() || cells.len() != out.len() || !cells.len().is_multiple_of(4) {
        return None;
    }
    let mut budget = image.pixels.len();
    for (cell, row) in cells
        .as_chunks::<4>()
        .0
        .iter()
        .zip(out.as_chunks_mut::<4>().0)
    {
        let rect = Rect::read(cell)?;
        if !rect.inside(width, image.height) {
            return None;
        }
        budget = budget.checked_sub(rect.pixels()?)?;
        let Rect { x, y, w, h } = extent(image, rect)?;
        row.copy_from_slice(&[x as u32, y as u32, w as u32, h as u32]);
    }
    Some(cells.len() / 4)
}

#[derive(Clone, Copy)]
struct Bend {
    lean: f64,
    tilt: f64,
    arc: f64,
    curl: f64,
    sx: f64,
    sy: f64,
}

impl Bend {
    fn project(self, mut u: f64, mut v: f64) -> (f64, f64) {
        let a = u - 0.5;
        let b = v - 0.5;
        u -= self.lean * b + self.arc * (b * b - 0.125);
        v -= self.tilt * a + self.curl * (a * a - 0.125);
        u += (u - 0.5) * self.sx;
        v += (v - 0.5) * self.sy;
        (u, v)
    }
}

struct Projection {
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
    c: f64,
    s: f64,
    from: [f64; 4],
    bend: Option<Bend>,
}

impl Projection {
    fn read(values: &[f64]) -> Option<Self> {
        let (&[x, y, rw, rh, left, top, w, h, c, s], tail) = values.split_at_checked(10)? else {
            return None;
        };
        if values.iter().any(|v| !v.is_finite() || v.abs() > 1e8)
            || w <= 0.0
            || h <= 0.0
            || rw <= 0.0
            || rh <= 0.0
            || c.abs() > 1.0
            || s.abs() > 1.0
        {
            return None;
        }
        let bend = match tail {
            [] => None,
            &[lean, tilt, arc, curl, sx, sy] => Some(Bend {
                lean,
                tilt,
                arc,
                curl,
                sx,
                sy,
            }),
            _ => return None,
        };
        Some(Self {
            cx: left + w / 2.0,
            cy: top + h / 2.0,
            w,
            h,
            c,
            s,
            from: [x, y, rw, rh],
            bend,
        })
    }

    fn draw<const CHANNELS: usize>(
        &self,
        sheet: Image<'_>,
        width: usize,
        target: &mut [[u8; CHANNELS]],
    ) {
        let height = target.len() / width;
        let dx = (self.w * self.c.abs() + self.h * self.s.abs()) / 2.0;
        let dy = (self.h * self.c.abs() + self.w * self.s.abs()) / 2.0;
        let left = (self.cx - dx).floor() as usize;
        let right = width.min((self.cx + dx).ceil() as usize);
        if right <= left {
            return;
        }
        let top = (self.cy - dy).floor() as usize;
        let bottom = height.min((self.cy + dy).ceil() as usize);
        if bottom <= top {
            return;
        }
        let [x0, y0, w, h] = self.from;
        // The measured glyph normally has an untouched one-pixel border.
        // Only an edge/cropped cell needs four range checks at each sample.
        let clip = x0 < 0.5
            || y0 < 0.5
            || x0 + w >= (sheet.width - 1) as f64
            || y0 + h >= (sheet.height - 1) as f64;
        const TILE: usize = 8;
        let tiles = tiles::Alpha::prepare(self, sheet, clip, (right - left) * (bottom - top));
        let axis: Vec<_> = (left..left + (right - left).next_multiple_of(TILE))
            .map(|x| {
                let p = x as f64 + 0.5 - self.cx;
                (p * self.c, p * self.s)
            })
            .collect();
        for y1 in (top..bottom).step_by(TILE) {
            let y2 = (y1 + TILE).min(bottom);
            let q1 = y1 as f64 + 0.5 - self.cy;
            let q2 = (y2 - 1) as f64 + 0.5 - self.cy;
            for (block, dx) in axis.as_chunks::<TILE>().0.iter().enumerate() {
                let x1 = left + block * TILE;
                let x2 = (x1 + TILE).min(right);
                let tile = tiles.as_ref().map_or(Tile::Edge, |t| {
                    t.classify(self, dx[0], dx[x2 - x1 - 1], q1, q2)
                });
                let inside = match tile {
                    Tile::Empty => continue,
                    Tile::Opaque => {
                        for y in y1..y2 {
                            for px in &mut target[y * width + x1..y * width + x2] {
                                px[CHANNELS - 1] = 255;
                            }
                        }
                        continue;
                    }
                    Tile::Inside => true,
                    Tile::Edge => false,
                };
                for y in y1..y2 {
                    let q = y as f64 + 0.5 - self.cy;
                    let pixels = &mut target[y * width + x1..y * width + x2];
                    // Keep the independent coordinate calculations together. Mixing them
                    // with the data-dependent interpolation would force scalar divisions.
                    let mut uv = [(0., 0.); TILE];
                    for (dst, &(pc, ps)) in uv.iter_mut().zip(dx) {
                        *dst = (
                            0.5 + (pc + q * self.s) / self.w,
                            0.5 + (q * self.c - ps) / self.h,
                        );
                    }
                    if let Some(bend) = self.bend {
                        for p in &mut uv {
                            *p = bend.project(p.0, p.1);
                        }
                    }
                    // Interior tiles proved both texture axes are in range
                    // for the entire run. Convert the coordinates together
                    // and sample without individual clipping decisions.
                    if inside {
                        for p in &mut uv {
                            *p = (x0 + p.0 * w - 0.5, y0 + p.1 * h - 0.5);
                        }
                        for (px, &(x, y)) in pixels.iter_mut().zip(&uv) {
                            let opacity = &mut px[CHANNELS - 1];
                            *opacity = (*opacity).max(coverage(sheet, false, x, y));
                        }
                        continue;
                    }
                    for (px, &(u, v)) in pixels.iter_mut().zip(&uv) {
                        if !((0.0..1.0).contains(&u) & (0.0..1.0).contains(&v)) {
                            continue;
                        }
                        let a = coverage(sheet, clip, x0 + u * w - 0.5, y0 + v * h - 0.5);
                        let opacity = &mut px[CHANNELS - 1];
                        *opacity = (*opacity).max(a);
                    }
                }
            }
        }
    }
}

#[inline]
fn coverage(sheet: Image<'_>, clip: bool, x: f64, y: f64) -> u8 {
    let w = sheet.width;
    if clip && (x < 0.0 || y < 0.0 || x >= (w - 1) as f64 || y >= (sheet.height - 1) as f64) {
        return 0;
    }
    // All four samples are in range. Reuse the integer coordinates for
    // the fractions instead of two independent libm floor calls.
    let (col, row) = (x as u32, y as u32);
    let i = row as usize * w + col as usize;
    let ([a, b], [c, d]) = (
        [sheet.pixels[i][3], sheet.pixels[i + 1][3]],
        [sheet.pixels[i + w][3], sheet.pixels[i + w + 1][3]],
    );
    if (a ^ b) | (a ^ c) | (a ^ d) == 0 {
        return a;
    }
    let u = x - f64::from(col);
    let v = y - f64::from(row);
    let mix = |a, b| f64::from(a) * (1.0 - u) + f64::from(b) * u;
    let alpha = (1.0 - v) * mix(a, b) + v * mix(c, d);
    let base = alpha as u32;
    (base + u32::from(alpha - f64::from(base) >= 0.5)) as u8
}

fn project<const CHANNELS: usize>(
    width: usize,
    src: &[u8],
    plan: &[f64],
    target: &mut [[u8; CHANNELS]],
) -> Option<usize> {
    let (&stride, values) = plan.split_first()?;
    if stride.fract() != 0.0 {
        return None;
    }
    let sheet = Image::new(stride as usize, src)?;
    let projection = Projection::read(values)?;
    projection.draw(sheet, width, target);
    Some(1)
}

pub fn lay(width: usize, src: &[u8], plan: &[f64], dst: &mut [u8]) -> Option<usize> {
    Image::new(width, dst)?;
    project(width, src, plan, dst.as_chunks_mut::<4>().0)
}

/// Candidate faces need only opacity. Paint directly into the mask read
/// by the width, topology and direction measurements.
pub fn mask(width: usize, src: &[u8], plan: &[f64], dst: &mut [u8]) -> Option<usize> {
    Size::from_plane(dst.len(), width)?;
    project(width, src, plan, dst.as_chunks_mut::<1>().0)
}
