//! Recover print over the original workflow bounds. The caller owns
//! detector agreement, neighbouring selections and the final peer review.
//! Once registered, the public mask and the exact ink travel together.
use crate::{Rect, components::plane, pattern::Frame, rgba::Pixel, white_paper::Region};

pub mod flecks;
mod ink;
mod paint;
pub mod prefix;
pub mod rim;
mod surface;

struct Layout {
    bounds: Rect,
    word: Rect,
    em: f64,
}

impl Layout {
    fn read(stride: usize, layout: &[u32], em: f64, n: usize) -> Option<Self> {
        let bounds = Rect::read(layout)?;
        let mut word = Rect::read(layout.get(4..)?)?;
        if stride > 65535
            || !bounds.inside(stride, 65535)
            || bounds.pixels()? != n
            || bounds.intersection(word) != Some(word)
            || !(10.0..=65535.).contains(&em)
            || !(2..=640_000).contains(&n)
        {
            return None;
        }
        word.x -= bounds.x;
        word.y -= bounds.y;
        Some(Self { bounds, word, em })
    }
}

struct Field<'a> {
    page: Frame<'a>,
    bounds: Rect,
    // Local to the measurement, unlike the page and ownership mask.
    word: Rect,
    mark: &'a [u8],
    gray: &'a [u8],
    limit: Option<Region<'a>>,
    clipped: bool,
    em: f64,
}

impl Field<'_> {
    #[inline]
    fn at(&self, i: usize) -> &Pixel {
        self.page.pixel(
            self.bounds.x + i % self.bounds.w,
            self.bounds.y + i / self.bounds.w,
        )
    }

    #[inline]
    fn allowed(&self, x: usize, y: usize) -> bool {
        self.limit
            .is_none_or(|m| m.contains(self.bounds.x + x, self.bounds.y + y))
    }

    fn word_indices(&self) -> impl Iterator<Item = usize> {
        self.word.rows().flat_map(|y| {
            let start = y * self.bounds.w + self.word.x;
            start..start + self.word.w
        })
    }
}

enum Stock {
    Neutral,
    Reverse,
    Rule,
    Ramp(Vec<i16>),
    Solid,
    Strips,
    Lit,
}

impl Stock {
    fn colour(&self) -> bool {
        matches!(self, Self::Solid | Self::Strips)
    }

    fn padding(&self, em: f64) -> usize {
        match self {
            Self::Solid | Self::Strips => (0.22 * em).round().clamp(7., 10.) as usize,
            Self::Neutral => (0.16 * em).round().clamp(6., 10.) as usize,
            Self::Rule => 4,
            _ => 3,
        }
    }
}

// Distinct codes keep the common constant paints to three bytes. The
// host only materializes a dense BGR patch for a successful varying fill.
enum Paint {
    Rejected = 0,
    Lit = 1,
    Solid = 2,
    White = 3,
    NeutralRows = 4,
    Rows = 5,
    Columns = 6,
}

/// Select ink, check the unprinted boundary and return a compact palette.
/// Gray and limit each have a one-byte sentinel when absent. The optional
/// limit rectangle in the layout distinguishes a real one-pixel mask.
pub fn workflow_print(
    stride: usize,
    bitmap: &[u8],
    inputs: (&[u8], &[u8], &[u8]),
    layout: &[u32],
    params: &[f64],
    outputs: (&mut [u8], &mut [u8], &mut [u8]),
) -> Option<usize> {
    let (gray, mark, limit) = inputs;
    let (ink, data, palette) = outputs;
    let page = Frame::page(bitmap, stride)?;
    let (em, previous, clipped) = match *params {
        [em, previous @ (0. | 1.)] => (em, previous, false),
        [em, 0., 1.] => (em, 0., true),
        _ => return None,
    };
    let n = mark.len();
    let Layout { bounds, word, .. } = Layout::read(stride, layout, em, n)?;
    if !bounds.inside(page.w, page.h)
        || data.len() != n
        || ink.len() != n
        || palette.len() != 3 * bounds.w.max(bounds.h)
    {
        return None;
    }
    let limit = match layout.len() {
        8 if limit.len() == 1 => None,
        12 => Some(Region::read(page.w, page.h, limit, &layout[8..])?),
        _ => return None,
    };
    let gray = match gray.len() {
        1 => &[][..],
        size if size == n && previous == 0. => gray,
        // Previous neutral patches use the distinct gauge reservation path.
        _ => return None,
    };
    if clipped
        && (gray.is_empty()
            || limit.is_none()
            || (bounds.x + word.x != 0
                && bounds.y + word.y != 0
                && bounds.x + word.x + word.w != page.w
                && bounds.y + word.y + word.h != page.h))
    {
        return None;
    }
    let f = Field {
        clipped,
        page,
        bounds,
        word,
        gray,
        mark,
        limit,
        em,
    };
    let colours = palette.as_chunks_mut::<3>().0;
    let mut work = plane(n)?;
    let Some(stock) = surface::measure(&f, previous == 1., ink, &mut work, colours) else {
        return Some(0);
    };
    if !matches!(stock, Stock::Ramp(_)) && !ink::select(&f, &stock, ink, data, &mut work, colours)?
    {
        return Some(0);
    }
    paint::patch(&f, &stock, ink, data, &work, colours).map(|output| output as usize)
}
