use super::{Image, Rect, Region, Rgb};

pub(super) struct Gradient {
    table: Vec<u8>,
    across: bool,
}
impl Gradient {
    pub(super) fn sample(&self, x: usize, y: usize) -> Rgb {
        [self.table[if self.across { x } else { y }]; 3]
    }

    fn measure(page: Image<'_>, b: Rect, across: bool) -> Option<Self> {
        let start = b.y * page.width + b.x;
        let (n, step) = if across { (b.w, 1) } else { (b.h, page.width) };
        let get = |i: usize| page.pixels[start + i * step][0];
        let span = i32::from(get(n - 1)) - i32::from(get(0));
        if span.abs() < 12 {
            return None;
        }
        let mut table = Vec::with_capacity(n);
        table.push(get(0));
        for i in 1..n {
            let value = get(i);
            let delta = (i32::from(value) - i32::from(table[i - 1])) * span.signum();
            if !(0..=4).contains(&delta) {
                return None;
            }
            table.push(value);
        }
        Some(Self { table, across })
    }
    fn agrees(&self, page: Image<'_>, b: Rect, core: Region<'_>) -> bool {
        let (mut marked, mut lighter, mut darker) = (0usize, 0usize, 0usize);
        for y in 0..b.h {
            let row = (b.y + y) * page.width + b.x;
            for x in 0..b.w {
                let [v, g, r, a] = page.pixels[row + x];
                if a != 255 || v.abs_diff(g) > 1 || v.abs_diff(r) > 1 {
                    return false;
                }
                let selected = core.contains(b.x + x, b.y + y);
                marked += usize::from(selected);
                let target = self.sample(x, y)[0];
                if v.abs_diff(target) <= 2 {
                    continue;
                }
                if !selected {
                    return false;
                }
                darker += usize::from(v < target);
                lighter += usize::from(v > target);
            }
        }
        let ink = darker + lighter;
        (darker == 0 || lighter == 0) && ink >= 8 && 5 * ink <= 3 * marked
    }
}

// Only a full opaque rectangle can establish a caption ramp. Both edges
// and every unowned pixel must follow the same monotone reference profile.
pub(super) fn verified(page: Image<'_>, b: Rect, core: Region<'_>) -> Option<Gradient> {
    let c = core.bounds;
    if b.pixels()? > 65536
        || c.x < b.x + 2
        || c.y < b.y + 2
        || c.x + c.w + 2 > b.x + b.w
        || c.y + c.h + 2 > b.y + b.h
    {
        return None;
    }
    [true, false]
        .into_iter()
        .filter_map(|across| Gradient::measure(page, b, across))
        .find(|profile| profile.agrees(page, b, core))
}
