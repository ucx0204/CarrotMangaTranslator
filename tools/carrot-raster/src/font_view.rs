//! Colour foreground and SigLIP model views for the font selector.
//! Grayscale measurements intentionally live in a separate module.
use crate::{
    components::{Component, Neighbors, plane, scan},
    font_ink::crop_shape,
};

const SIDE: usize = 224;
const PLANE: usize = SIDE * SIDE;

fn border_color<const C: usize, const N: usize>(
    rgb: &[[u8; C]],
    stride: usize,
    width: usize,
    height: usize,
) -> [i32; N] {
    let mut channels = [[0usize; 256]; N];
    let mut count = 0;
    let mut add = |i: usize| {
        for (channel, &v) in channels.iter_mut().zip(&rgb[i]) {
            channel[v as usize] += 1;
        }
        count += 1;
    };
    for x in 0..width {
        add(x);
        if height > 1 {
            add((height - 1) * stride + x);
        }
    }
    for y in 1..height - 1 {
        add(y * stride);
        if width > 1 {
            add(y * stride + width - 1);
        }
    }
    // Twice the median preserves the half-integer background exactly.
    channels.map(|hist| {
        let level = |rank| {
            let mut n = 0;
            for (value, samples) in hist.iter().enumerate() {
                n += samples;
                if n > rank {
                    return value as i32;
                }
            }
            255
        };
        level((count - 1) / 2) + level(count / 2)
    })
}

fn color_distance(pixel: [u8; 3], background: [i32; 3]) -> Option<u8> {
    let [r, g, b] = std::array::from_fn(|i| (2 * i32::from(pixel[i]) - background[i]).abs());
    if r == g && g == b {
        // Math.hypot scales by the maximum argument first. The explicit
        // normalization matters at exactly half a gray level.
        if r % 2 == 0 {
            return Some((r / 2) as u8);
        }
        let len = 3f64.sqrt() * (r as f64 / 2.);
        return Some((len / (3f64 * 255. * 255.).sqrt() * 255.).round() as u8);
    }
    let d2 = r * r + g * g + b * b;
    // d^2 = d2/12. At an exact half-integer the host's compensated
    // three-channel hypot can round to either side. Defer the entire crop
    // in this rare case rather than shifting one pixel of the model input.
    if d2 % 12 == 3 {
        let z = (d2 / 3).isqrt();
        if 3 * z * z == d2 {
            return None;
        }
    }
    Some((f64::from(d2) / 12.).sqrt().round() as u8)
}

// The colour-distance threshold uses counts, unlike the grayscale OpenCV
// loop. Both the inclusive threshold and its floor are part of the recipe.
fn threshold(hist: &[u32; 256], n: usize) -> u8 {
    let total = hist
        .iter()
        .enumerate()
        .map(|(i, &v)| i * v as usize)
        .sum::<usize>();
    let mut weight = 0;
    let mut sum = 0;
    let mut best = -1.;
    let mut chosen = 0;
    for (i, &count) in hist[..255].iter().enumerate() {
        weight += count as usize;
        if weight == 0 {
            continue;
        }
        let rest = n - weight;
        if rest == 0 {
            break;
        }
        sum += i * count as usize;
        let diff = sum as f64 / weight as f64 - (total - sum) as f64 / rest as f64;
        let variance = weight as f64 * rest as f64 * (diff * diff);
        if variance > best {
            best = variance;
            chosen = i as u8;
        }
    }
    chosen.max(10)
}

/// Return false for a completed but empty or unreliable selection. None
/// requests the portable path, including numerical boundary cases.
pub fn font_foreground(rgb: &[u8], width: usize, output: &mut [u8]) -> Option<bool> {
    let height = crop_shape(rgb.len(), width)?;
    window_foreground(rgb.as_chunks::<3>().0, width, width, height, output)
        .map(|bounds| bounds.is_some())
}

/// The border median is channel-wise, and the distance is symmetric in
/// those three medians. A BGRA window can keep its BGR order throughout
/// this pass. The alpha channel never participates in the selection.
pub(crate) fn window_foreground<const C: usize>(
    source: &[[u8; C]],
    stride: usize,
    width: usize,
    height: usize,
    output: &mut [u8],
) -> Option<Option<Component>> {
    let pixels = width.checked_mul(height)?;
    if !matches!(C, 3 | 4)
        || width > stride
        || pixels == 0
        || output.len() != pixels
        || (height - 1).checked_mul(stride)?.checked_add(width)? > source.len()
    {
        return None;
    }
    let background = border_color(source, stride, width, height);
    let mut hist = [0; 256];
    let mut work = plane(pixels)?;
    for (y, row) in work.chunks_exact_mut(width).enumerate() {
        for (p, v) in source[y * stride..].iter().zip(row) {
            *v = color_distance([p[0], p[1], p[2]], background)?;
            hist[*v as usize] += 1;
        }
    }
    let limit = threshold(&hist, pixels);
    let mut selected = 0;
    for v in &mut work {
        *v = u8::from(*v >= limit);
        selected += usize::from(*v);
    }
    filter_frame(&mut work, width, selected, output)
}

/// When all pixels are neutral, the original colour distance is a
/// function of one channel. Fold the exact grayscale histogram, including
/// the half-level rule for an even number of border samples. The caller
/// supplies the validated contiguous crop and reuses it for the scan.
pub(crate) fn neutral_foreground(
    gray: &mut [u8],
    levels: &[u32; 256],
    width: usize,
    output: &mut [u8],
) -> Option<Option<Component>> {
    let height = gray.len() / width;
    let [background] = border_color(gray.as_chunks::<1>().0, width, width, height);
    let mut hist = [0; 256];
    let mut distances = [0u8; 256];
    for (level, &count) in levels.iter().enumerate() {
        let v = color_distance([level as u8; 3], [background; 3])?;
        distances[level] = v;
        hist[v as usize] += count;
    }
    let limit = threshold(&hist, gray.len());
    let selected = hist[limit as usize..].iter().sum::<u32>() as usize;
    if background % 2 == 0 {
        let mid = (background / 2) as u8;
        for out in gray.iter_mut() {
            let p = *out;
            *out = u8::from(p.abs_diff(mid) >= limit);
        }
    } else {
        for out in gray.iter_mut() {
            let p = *out;
            *out = u8::from(distances[p as usize] >= limit);
        }
    }
    filter_frame(gray, width, selected, output)
}

fn filter_frame(
    work: &mut [u8],
    width: usize,
    selected: usize,
    output: &mut [u8],
) -> Option<Option<Component>> {
    let pixels = work.len();
    let height = pixels / width;
    if !(0.003..=0.78).contains(&(selected as f64 / pixels as f64)) {
        return Some(None);
    }
    // An enclosing border must touch three sides and cover over 8%
    // of the crop. Neither can be true of a component if it is false
    // of their union. Keep the run limit for pathological bitmaps.
    let frame = |part: Component| {
        let edges = usize::from(part.left == 0)
            + usize::from(part.top == 0)
            + usize::from(part.right == width)
            + usize::from(part.bottom == height);
        edges >= 3 && part.area as f64 / pixels as f64 > 0.08
    };
    if selected <= crate::components::MAX_RUNS {
        let crop = crate::Rect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        let r = crate::windows::mask_bounds(work, width, crop)??;
        let union = Component {
            left: r.x,
            top: r.y,
            right: r.x + r.w,
            bottom: r.y + r.h,
            area: selected,
        };
        if !frame(union) {
            output.copy_from_slice(work);
            return Some(Some(union));
        }
    }
    output.fill(0);
    let mut bounds = Component {
        left: width,
        top: height,
        ..Component::default()
    };
    scan(work, width, Neighbors::Four, 1, |part, runs| {
        if !frame(part) {
            for r in runs {
                output[r.range()].fill(1);
            }
            bounds.left = bounds.left.min(part.left);
            bounds.top = bounds.top.min(part.top);
            bounds.right = bounds.right.max(part.right);
            bounds.bottom = bounds.bottom.max(part.bottom);
            bounds.area += part.area;
        }
        Some(())
    })?;
    Some((bounds.area as f64 / pixels as f64 >= 0.002).then_some(bounds))
}

#[derive(Clone, Copy)]
struct Kernel<'a> {
    first: usize,
    taps: &'a [f64],
}

fn integer(v: f64, limit: usize) -> Option<usize> {
    (v.is_finite() && v >= 0. && v <= limit as f64 && v.fract() == 0.).then_some(v as usize)
}

// The host supplies its exact Lanczos taps. The transcendental results
// can vary between JavaScript and the native math libraries on each OS.
// Reject non-monotone filters before using the rolling row cache.
fn kernels<'a>(packed: &mut &'a [f64], source: usize, target: usize) -> Option<Vec<Kernel<'a>>> {
    let mut result = Vec::with_capacity(target);
    let mut previous = 0;
    for _ in 0..target {
        let first = integer(*packed.first()?, source)?;
        let n = integer(*packed.get(1)?, source)?;
        if n == 0 || first + n > source || first < previous {
            return None;
        }
        let taps = packed.get(2..2 + n)?;
        if !taps.iter().all(|v| v.is_finite()) {
            return None;
        }
        result.push(Kernel { first, taps });
        previous = first;
        *packed = &packed[n + 2..];
    }
    Some(result)
}

fn sample_across(line: &[[u8; 3]], columns: &[Kernel<'_>], channel: usize, out: &mut [f32]) {
    for (sample, kernel) in out.iter_mut().zip(columns) {
        let mut sum = 0f32;
        for (pixel, &tap) in line[kernel.first..].iter().zip(kernel.taps) {
            // The model input rounds to f32 after each multiply-add.
            sum = (f64::from(sum) + f64::from(pixel[channel]) * tap) as f32;
        }
        *sample = sum;
    }
}

// Every row shares the horizontal filter. Keep the individual accumulators
// independent and round each addition to f32, just as the model expects.
pub(crate) const LANES: usize = 8;

// A tile is already transposed when read from the original BGRA page.
// Legacy RGB buffers use the same filter and f32 rounding order.
#[inline(always)]
fn sample_tile(
    tile: &[[u8; LANES]],
    columns: &[Kernel<'_>],
    out: &mut [f32],
    white: Option<&[f32]>,
) {
    let mut scanned = 0;
    let mut last_ink = 0;
    for (x, kernel) in columns.iter().enumerate() {
        let end = kernel.first + kernel.taps.len();
        if white.is_some() {
            // A non-white input anywhere in the eight rows rules out a
            // shared result for that span. Visit each source column once.
            scanned = scanned.max(kernel.first);
            while scanned < end {
                if tile[scanned] != [255; LANES] {
                    last_ink = scanned + 1;
                }
                scanned += 1;
            }
        }
        let sums = if let Some(levels) = white
            && last_ink <= kernel.first
        {
            [levels[x]; LANES]
        } else {
            let mut values = [0f32; LANES];
            for (&tap, pixels) in kernel.taps.iter().zip(&tile[kernel.first..end]) {
                for (v, &pixel) in values.iter_mut().zip(pixels) {
                    *v = (f64::from(*v) + f64::from(pixel) * tap) as f32;
                }
            }
            values
        };
        for (lane, sum) in sums.into_iter().enumerate() {
            out[lane * columns.len() + x] = sum;
        }
    }
}

fn sample_rows(
    source: &[[u8; 3]],
    stride: usize,
    columns: &[Kernel<'_>],
    channel: usize,
    out: &mut [f32],
) {
    let lines: [&[[u8; 3]]; LANES] = std::array::from_fn(|n| &source[n * stride..(n + 1) * stride]);
    // A page crop is usually upsampled. Lay out eight neighbouring rows
    // together so the same source vector is reused by adjacent filters.
    // Large downscales keep the streaming path and its bounded footprint.
    const TILE: usize = 2 * SIDE;
    if stride <= TILE && stride <= 2 * columns.len() {
        let mut transposed = [[0u8; LANES]; TILE];
        for (lane, row) in lines.iter().enumerate() {
            for (slot, pixel) in transposed.iter_mut().zip(*row) {
                slot[lane] = pixel[channel];
            }
        }
        sample_tile(&transposed[..stride], columns, out, None);
        return;
    }
    for (x, kernel) in columns.iter().enumerate() {
        let mut sums = [0f32; LANES];
        for (j, &tap) in kernel.taps.iter().enumerate() {
            let index = kernel.first + j;
            for lane in 0..LANES {
                sums[lane] =
                    (f64::from(sums[lane]) + f64::from(lines[lane][index][channel]) * tap) as f32;
            }
        }
        for (row, sum) in out.chunks_exact_mut(columns.len()).zip(sums) {
            row[x] = sum;
        }
    }
}
struct RowCache<'a> {
    tags: Vec<usize>,
    samples: &'a mut [f32],
}
impl<'a> RowCache<'a> {
    fn new(
        width: usize,
        rows: &[Kernel<'_>],
        spare: &'a mut [f32],
        scratch: &'a mut Vec<f32>,
    ) -> Option<Self> {
        let groups = rows
            .iter()
            .map(|row| {
                let end = row.first + row.taps.len();
                end.div_ceil(LANES) - row.first / LANES
            })
            .max()?;
        let len = groups.checked_mul(LANES * width)?;
        if len > 4 * 1024 * 1024 {
            return None;
        }
        let samples = if len <= spare.len() {
            &mut spare[..len]
        } else {
            scratch.try_reserve_exact(len).ok()?;
            scratch.resize(len, 0.);
            scratch.as_mut_slice()
        };
        Some(Self {
            tags: vec![usize::MAX; groups],
            samples,
        })
    }
    #[inline(always)]
    fn row(
        &mut self,
        index: usize,
        w: usize,
        channel: usize,
        project: &mut impl FnMut(usize, usize, &mut [f32]),
    ) -> &[f32] {
        let block = index / LANES;
        let slot = block % self.tags.len();
        let base = slot * LANES * w;
        if self.tags[slot] != block {
            project(
                block * LANES,
                channel,
                &mut self.samples[base..base + LANES * w],
            );
            self.tags[slot] = block;
        }
        let start = base + index % LANES * w;
        &self.samples[start..start + w]
    }
}

pub fn font_view(rgb: &[u8], width: usize, mut packed: &[f64], output: &mut [f32]) -> bool {
    let Some(height) = crop_shape(rgb.len(), width) else {
        return false;
    };
    if output.len() != 3 * PLANE || packed.len() < 3 {
        return false;
    }
    let (Some(w), Some(h)) = (integer(packed[0], SIDE), integer(packed[1], SIDE)) else {
        return false;
    };
    if w == 0 || h == 0 || !matches!(packed[2], 1. | 3.) {
        return false;
    }
    let count = packed[2] as usize;
    packed = &packed[3..];
    let Some(columns) = kernels(&mut packed, width, w) else {
        return false;
    };
    let Some(rows) = kernels(&mut packed, height, h) else {
        return false;
    };
    if !packed.is_empty() {
        return false;
    }
    render(rgb, width, &columns, &rows, count, output)
}

fn render(
    rgb: &[u8],
    width: usize,
    columns: &[Kernel<'_>],
    rows: &[Kernel<'_>],
    count: usize,
    output: &mut [f32],
) -> bool {
    let source = rgb.as_chunks::<3>().0;
    render_rows(columns.len(), rows, count, output, |y, channel, target| {
        project_rgb(&source[y * width..], width, columns, channel, target);
    })
}

fn project_rgb(
    lines: &[[u8; 3]],
    width: usize,
    columns: &[Kernel<'_>],
    channel: usize,
    target: &mut [f32],
) {
    if lines.len() >= LANES * width {
        sample_rows(lines, width, columns, channel, target);
    } else {
        for (line, dst) in lines
            .chunks_exact(width)
            .zip(target.chunks_exact_mut(columns.len()))
        {
            sample_across(line, columns, channel, dst);
        }
    }
}

/// Read an original window in horizontal stripes. Only the 8-row tile
/// is materialized. Every vertical pass reuses the same bounded row cache.
pub(crate) fn render_window(
    [width, height]: [usize; 2],
    [w, h]: [usize; 2],
    (mut across, mut down): (&[f64], &[f64]),
    channels: usize,
    out: &mut [f32],
    mut read: impl FnMut(usize, usize, &mut [[u8; LANES]]),
) -> Option<usize> {
    if w == 0
        || h == 0
        || w.max(h) > SIDE
        || width.max(height) > 65535
        || width.checked_mul(height)? > crate::font_ink::MAX_CROP
        || !matches!(channels, 1 | 3)
        || out.len() != 3 * PLANE
    {
        return None;
    }
    let columns = kernels(&mut across, width, w)?;
    let rows = kernels(&mut down, height, h)?;
    if !across.is_empty() || !down.is_empty() {
        return None;
    }
    // A flat white input need not produce exactly 255. Each Lanczos tap
    // rounds independently, so precompute its response for each column.
    let mut white = [0f32; SIDE];
    for (dst, col) in white.iter_mut().zip(&columns) {
        *dst = col
            .taps
            .iter()
            .fold(0f32, |sum, &tap| (f64::from(sum) + 255. * tap) as f32);
    }
    let mut tile = vec![[0; LANES]; width];
    render_rows(w, &rows, channels, out, |y, channel, dst| {
        read(y, channel, &mut tile);
        sample_tile(&tile, &columns, dst, Some(&white));
    })
    .then_some(1)
}

fn render_rows(
    w: usize,
    rows: &[Kernel<'_>],
    count: usize,
    output: &mut [f32],
    project: impl FnMut(usize, usize, &mut [f32]),
) -> bool {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    if is_x86_feature_detected!("avx2") {
        // SAFETY: the only additional requirement is the CPU feature tested here.
        return unsafe { render_avx2(w, rows, count, output, project) };
    }
    render_planes(w, rows, count, output, project)
}

// Vectorize independent columns without reassociating taps or using fused
// multiply-add. Each addition must still round to f32 before the next tap.
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
#[target_feature(enable = "avx2")]
fn render_avx2(
    w: usize,
    rows: &[Kernel<'_>],
    count: usize,
    output: &mut [f32],
    project: impl FnMut(usize, usize, &mut [f32]),
) -> bool {
    render_planes(w, rows, count, output, project)
}

#[inline(always)]
fn render_planes(
    w: usize,
    rows: &[Kernel<'_>],
    count: usize,
    output: &mut [f32],
    mut project: impl FnMut(usize, usize, &mut [f32]),
) -> bool {
    let h = rows.len();
    // For mono input the other planes are available until the final copy.
    let (active, spare) = output.split_at_mut(count * PLANE);
    let mut scratch = Vec::new();
    let Some(mut cache) = RowCache::new(w, rows, spare, &mut scratch) else {
        return false;
    };
    let margin = ((SIDE - h) / 2) * SIDE + (SIDE - w) / 2;
    let mut sums = [0f32; SIDE];
    // The resampler writes the complete rectangle. Fill its outer margins
    // and the single gap between successive rows, leaving no stale pixels
    // when the caller reuses an output from a different aspect ratio.
    let end = margin + (h - 1) * SIDE + w;
    for plane in active.as_chunks_mut::<PLANE>().0 {
        plane[..margin].fill(1.);
        plane[end..].fill(1.);
        if w < SIDE {
            for gap in plane[margin + w..end].as_chunks_mut::<SIDE>().0 {
                gap[..SIDE - w].fill(1.);
            }
        }
    }
    for channel in 0..count {
        cache.tags.fill(usize::MAX);
        for (y, filter) in rows.iter().enumerate() {
            sums[..w].fill(0.);
            for (offset, &weight) in filter.taps.iter().enumerate() {
                let index = filter.first + offset;
                let values = cache.row(index, w, channel, &mut project);
                for (sum, &v) in sums.iter_mut().zip(values) {
                    *sum = (f64::from(*sum) + f64::from(v) * weight) as f32;
                }
            }
            let start = channel * PLANE + margin + y * SIDE;
            for (dst, &v) in active[start..start + w].iter_mut().zip(&sums) {
                *dst = (f64::from(v) / 127.5 - 1.).clamp(-1., 1.) as f32;
            }
        }
    }
    if count == 1 {
        output.copy_within(..PLANE, PLANE);
        output.copy_within(..PLANE, 2 * PLANE);
    }
    true
}

// Consume the exact Lanczos stream from the host in scan order. Fold
// off-image taps onto the endpoints before normalization, directly in
// the packed layout accepted by the legacy and window readers.
fn pack_axis(input: usize, output: usize, raw: &mut &[f64], out: &mut [f64]) -> Option<usize> {
    let scale = input as f64 / output as f64;
    let radius = 3. * scale.max(1.);
    let pixel = |j: isize| j.clamp(0, input as isize - 1) as usize;
    let mut offset = 0;
    for i in 0..output {
        let center = (i as f64 + 0.5) * scale - 0.5;
        let first = (center - radius).ceil() as isize;
        let last = (center + radius).floor() as isize;
        let start = pixel(first);
        let count = pixel(last) - start + 1;
        let (values, rest) = raw.split_at_checked((last - first + 1) as usize)?;
        *raw = rest;
        let row = out.get_mut(offset..offset + 2 + count)?;
        row[0] = start as f64;
        row[1] = count as f64;
        let taps = &mut row[2..];
        let mut sum = 0.;
        if values.len() == count {
            // No clamping in the interior. Include the initial +0 to
            // retain the sign of zero even for a host tap of -0.
            for (dst, &v) in taps.iter_mut().zip(values) {
                *dst = 0. + v;
                sum += *dst;
            }
        } else {
            taps.fill(0.);
            for (j, &v) in (first..=last).zip(values) {
                taps[pixel(j) - start] += v;
            }
            sum = taps.iter().sum();
        }
        // Non-finite input cannot produce a finite sum under addition.
        if !sum.is_finite() {
            return None;
        }
        if sum == 0. {
            taps.fill(0.);
        } else {
            for v in taps {
                *v /= sum;
            }
        }
        offset += count + 2;
    }
    Some(offset)
}

fn direct(rgb: &[u8], w: usize, h: usize, channels: usize, out: &mut [f32]) {
    out.fill(1.);
    let offset = (SIDE - h) / 2 * SIDE + (SIDE - w) / 2;
    let pixels = rgb.as_chunks::<3>().0;
    for c in 0..channels {
        for (y, row) in pixels.chunks_exact(w).enumerate() {
            let start = c * PLANE + offset + y * SIDE;
            for (p, v) in row.iter().zip(&mut out[start..start + w]) {
                *v = (f64::from(p[c]) / 127.5 - 1.) as f32;
            }
        }
    }
    if channels == 1 {
        out.copy_within(..PLANE, PLANE);
        out.copy_within(..PLANE, 2 * PLANE);
    }
}

pub fn samples(
    width: usize,
    rgb: &[u8],
    layout: &[u32],
    mut raw: &[f64],
    out: &mut [f32],
) -> Option<usize> {
    let height = crop_shape(rgb.len(), width)?;
    let &[w, h, channels] = layout else {
        return None;
    };
    let (w, h, channels) = (w as usize, h as usize, channels as usize);
    if w == 0
        || h == 0
        || w.max(h) > SIDE
        || width.max(height) > 65535
        || !matches!(channels, 1 | 3)
        || out.len() != 3 * PLANE
    {
        return None;
    }
    if width == w && height == h {
        if raw != [0.] {
            return None;
        }
        direct(rgb, w, h, channels, out);
        return Some(1);
    }
    // The legacy entry takes one contiguous raw stream. Reserve only
    // that stream and its headers, bounded before reading caller data.
    let dimensions = width.max(w) + height.max(h);
    if raw.len() > 6 * dimensions + 2 * (w + h) {
        return None;
    }
    let mut packed = vec![0.; 3 + raw.len() + 2 * (w + h)];
    packed[..3].copy_from_slice(&[w as f64, h as f64, channels as f64]);
    let y = 3 + pack_axis(width, w, &mut raw, &mut packed[3..])?;
    let end = y + pack_axis(height, h, &mut raw, &mut packed[y..])?;
    if !raw.is_empty() {
        return None;
    }
    font_view(rgb, width, &packed[..end], out).then_some(1)
}

/// Save normalized single-axis filters in the same layout read by the
/// original font_view entry. The JS owner may reuse them for a different
/// crop sharing that dimension. No native pointer survives this call.
pub fn font_axis(input: usize, target: &[u32], raw: &[f64], out: &mut [f64]) -> Option<usize> {
    let &[size] = target else { return None };
    let output = size as usize;
    if !(1..=65535).contains(&input) || !(1..=SIDE).contains(&output) {
        return None;
    }
    let mut raw = raw;
    let written = pack_axis(input, output, &mut raw, out)?;
    raw.is_empty().then_some(written)
}

pub fn font_planes(
    width: usize,
    rgb: &[u8],
    layout: &[u32],
    columns: &[f64],
    rows: &[f64],
    out: &mut [f32],
) -> Option<usize> {
    let height = crop_shape(rgb.len(), width)?;
    let &[w, h, channels] = layout else {
        return None;
    };
    let (w, h, count) = (w as usize, h as usize, channels as usize);
    if w == 0
        || h == 0
        || w.max(h) > SIDE
        || width.max(height) > 65535
        || !matches!(count, 1 | 3)
        || out.len() != 3 * PLANE
    {
        return None;
    }
    if width == w && height == h {
        if columns != [0.] || rows != [0.] {
            return None;
        }
        direct(rgb, w, h, count, out);
        return Some(1);
    }
    let (mut rows, mut columns) = (rows, columns);
    let x = kernels(&mut columns, width, w)?;
    let y = kernels(&mut rows, height, h)?;
    if !columns.is_empty() || !rows.is_empty() {
        return None;
    }
    render(rgb, width, &x, &y, count, out).then_some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packed_columns_fold_borders_before_normalizing_and_reset_reused_memory() {
        let raw = [
            1., 2., 3., 4., 5., 6., 7., 1., -1., 0., 0., 0., 0., 0., 7., 6., 5., 4., 3., 2., 1.,
        ];
        let mut packed = [17.; 17];
        assert_eq!(font_axis(3, &[3], &raw, &mut packed), Some(15));
        assert_eq!(
            packed,
            [
                0.,
                3.,
                10. / 28.,
                5. / 28.,
                13. / 28.,
                0.,
                3.,
                0.,
                0.,
                0.,
                0.,
                3.,
                13. / 28.,
                5. / 28.,
                10. / 28.,
                17.,
                17.,
            ]
        );
        assert_eq!(font_axis(3, &[3], &raw, &mut packed[..14]), None);
        assert_eq!(font_axis(3, &[3], &raw[..20], &mut packed), None);
        assert_eq!(font_axis(3, &[3], &[0.; 22], &mut packed), None);
        for bad in [f64::INFINITY, f64::NAN, f64::MAX] {
            let mut invalid = raw;
            invalid[0] = bad;
            invalid[1] = bad;
            assert_eq!(font_axis(3, &[3], &invalid, &mut packed), None);
        }
    }

    #[test]
    fn legacy_raw_stream_matches_the_reused_axis_plan() {
        let rgb: Vec<_> = (0..16 * 16 * 3).map(|i| (i * 107) as u8).collect();
        let mut actual = vec![0.; PLANE * 3];
        let mut expected = actual.clone();
        let weights: Vec<_> = (0..8 * 12).map(|i| ((i * 73) % 53) as f64 - 14.).collect();
        let mut plan = [0.; 112];
        let n = font_axis(16, &[8], &weights, &mut plan).unwrap();
        let packed = &plan[..n];
        let raw = weights.repeat(2);
        for channels in [1, 3] {
            let layout = [8, 8, channels];
            assert_eq!(samples(16, &rgb, &layout, &raw, &mut actual), Some(1));
            assert_eq!(
                font_planes(16, &rgb, &layout, packed, packed, &mut expected),
                Some(1)
            );
            assert_eq!(actual, expected);
            assert_eq!(samples(16, &rgb, &layout, &raw[1..], &mut actual), None);
            assert_eq!(samples(16, &rgb, &layout, &[0.; 1024], &mut actual), None);
        }
    }

    #[test]
    fn reused_planes_keep_white_padding_including_odd_and_single_pixel_margins() {
        let mut out = vec![f32::NAN; PLANE * 3];
        for (w, h) in [(224, 224), (223, 1), (1, 223), (224, 5), (1, 1), (133, 222)] {
            let rows = vec![
                Kernel {
                    first: 0,
                    taps: &[1.]
                };
                h
            ];
            for channels in [1, 3] {
                out.fill(f32::NAN);
                assert!(render_planes(w, &rows, channels, &mut out, |_, _, data| {
                    data.fill(0.)
                }));
                let left = (SIDE - w) / 2;
                let top = (SIDE - h) / 2;
                for (i, &v) in out.iter().enumerate() {
                    let (x, y) = (i % SIDE, i % PLANE / SIDE);
                    let written = (left..left + w).contains(&x) && (top..top + h).contains(&y);
                    assert_eq!(v, if written { -1. } else { 1. });
                }
            }
        }
    }

    #[test]
    fn colour_mask_excludes_a_border_but_retains_the_interior_mark() {
        let mut rgb = vec![255; 3 * 20 * 20];
        for y in 0..20 {
            for x in 0..20 {
                if (x < 2 || ((y == 0 || y == 19) && x <= 5)) || (x == 12 && (7..12).contains(&y)) {
                    rgb[3 * (y * 20 + x)..][..3].fill(2);
                }
            }
        }
        let mut out = vec![2; 400];
        assert_eq!(font_foreground(&rgb, 20, &mut out), Some(true));
        assert_eq!(out.iter().filter(|&&v| v == 1).count(), 5);
        assert_eq!(font_foreground(&[31; 12], 2, &mut [0; 4]), Some(false));
        assert_eq!(font_foreground(&rgb, 20, &mut out[..399]), None);
        assert_eq!(color_distance([2, 2, 2], [2, 2, 2]), Some(1));
    }

    #[test]
    fn keeps_half_integer_medians_and_unscaled_colour_values() {
        let colors = [[7, 19, 128], [8, 21, 129]];
        assert_eq!(border_color::<_, 3>(&colors, 1, 1, 2), [15, 40, 257]);
        assert_eq!(border_color::<_, 3>(&colors, 2, 2, 1), [15, 40, 257]);
        let mut out = vec![0.; PLANE * 3];
        let p = [1., 1., 3., 0., 2., 0.5, 0.5, 0., 1., 1.];
        assert!(font_view(&[0, 0, 0, 255, 200, 0], 2, &p, &mut out));
        let at = 111 * SIDE + 111;
        assert_eq!(out[at], 0.);
        assert_eq!(out[PLANE + at], (100. / 127.5 - 1.) as f32);
        assert_eq!(out[2 * PLANE + at], -1.);
        assert_eq!(out[at - 1], 1.);
        assert!(!font_view(&[0; 6], 2, &p[..9], &mut out));
        assert!(!font_view(&[0; 6], 2, &p, &mut out[1..]));
        let mut partial = p;
        partial[4] = f64::NAN;
        assert!(!font_view(&[0; 6], 2, &partial, &mut out));
        assert_eq!(out[at], 0.);
    }
    #[test]
    fn white_tiles_preserve_per_tap_rounding_and_distinct_boundary_pixels() {
        let taps = [-0.031, 0.14, 0.55331, 0.32, 0.0117, 0.00599];
        let columns = [(0, 6), (0, 4), (2, 4), (7, 5), (8, 2), (11, 3)].map(|(first, n)| Kernel {
            first,
            taps: &taps[..n],
        });
        let white = columns.map(|col| {
            col.taps
                .iter()
                .fold(0f32, |sum, &tap| (f64::from(sum) + 255. * tap) as f32)
        });
        let mut tile = [[255; LANES]; 14];
        for i in 0..14 {
            tile[i][i % LANES] = 254;
            let mut expected = [0.; 6 * LANES];
            let mut sampled = expected;
            sample_tile(&tile, &columns, &mut expected, None);
            sample_tile(&tile, &columns, &mut sampled, Some(&white));
            assert_eq!(sampled, expected);
            tile[i][i % LANES] = 255;
        }
    }

    #[test]
    fn interleaved_rows_match_scalar_at_block_and_crop_boundaries() {
        let taps = [-0.0003, 0.063, 0.83111, -0.37, 0.82, 0.01333];
        let columns: Vec<_> = (0..17)
            .map(|x| Kernel {
                first: x,
                taps: &taps[..1 + x % 6],
            })
            .collect();
        for height in [1, 3, 7, 8, 9, 15, 16, 17, 23, 24, 25, 47] {
            let stride = 22;
            let rgb: Vec<_> = (0..stride * height)
                .map(|i| [(i * 47 + 31) as u8, (i * 17) as u8, (i * 23 + 5) as u8])
                .collect();
            let vertical = [0.; 11];
            let rows: Vec<_> = (0..height)
                .map(|first| Kernel {
                    first,
                    taps: &vertical[..(height - first).min(11)],
                })
                .collect();
            for spare_len in [0, 2 * PLANE] {
                let mut spare = vec![f32::NAN; spare_len];
                let mut scratch = Vec::new();
                let mut cache =
                    RowCache::new(columns.len(), &rows, &mut spare, &mut scratch).unwrap();
                let mut scalar = vec![0f32; columns.len()];
                for channel in 0..3 {
                    cache.tags.fill(usize::MAX);
                    for row in &rows {
                        for y in (row.first..row.first + row.taps.len()).rev() {
                            let actual =
                                cache.row(y, columns.len(), channel, &mut |start, color, dst| {
                                    project_rgb(
                                        &rgb[start * stride..],
                                        stride,
                                        &columns,
                                        color,
                                        dst,
                                    );
                                });
                            sample_across(
                                &rgb[y * stride..(y + 1) * stride],
                                &columns,
                                channel,
                                &mut scalar,
                            );
                            assert_eq!(actual, scalar);
                        }
                    }
                }
                assert_eq!(scratch.is_empty(), spare_len != 0);
            }
        }
    }

    #[test]
    fn foreground_rejects_only_large_connected_borders() {
        // A disconnected set may touch all four edges without having
        // a single component large enough or spanning three of them.
        let (w, h) = (40, 40);
        for (sides, depth, bridge) in [
            (0, 1, false),
            (2, 3, false),
            (3, 1, true),
            (3, 2, true),
            (4, 2, false),
        ] {
            let mut bgra = vec![[255, 255, 255, 19]; (w + 7) * h];
            let mut expected = vec![0; w * h];
            let mut outer = Vec::new();
            for y in 0..h {
                for x in 0..w {
                    let reading = (14..25).contains(&x) && (11..29).contains(&y);
                    let top = sides >= 1
                        && y < depth
                        && (if bridge { x < 17 } else { (7..23).contains(&x) });
                    let bottom = sides >= 2
                        && y >= h - depth
                        && (if bridge {
                            x < 17
                        } else {
                            (11..21).contains(&x)
                        });
                    let left = sides >= 3 && x < depth && (bridge || (6..30).contains(&y));
                    let right = sides >= 4 && x >= w - depth && (9..31).contains(&y);
                    if top || bottom || left || right {
                        outer.push(y * w + x);
                    }
                    if reading || top || bottom || left || right {
                        bgra[y * (w + 7) + x] = [10, 10, 10, 222];
                        expected[y * w + x] = 1;
                    }
                }
            }
            if bridge && outer.len() > 128 {
                for i in outer {
                    expected[i] = 0;
                }
            }
            let mut out = vec![3; w * h];
            let got = window_foreground(&bgra, w + 7, w, h, &mut out)
                .unwrap()
                .unwrap();
            assert_eq!(out, expected);
            assert_eq!(got.area, expected.iter().filter(|&&x| x != 0).count());
        }
    }

    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    #[test]
    fn vector_rows_round_each_tap_before_the_next_and_preserve_padding() {
        if !is_x86_feature_detected!("avx2") {
            return;
        }
        let taps = [
            -0.0003, 0.062, 0.83111, -0.37, 0.82, 0.01333, -0.0144, 0.01, 0.002, 0.67, -0.211,
        ];
        let rows: Vec<_> = (0..31)
            .map(|y| Kernel {
                first: y * 3 / 2,
                taps: &taps[..1 + y % 11],
            })
            .collect();
        let mut a = vec![0.; 3 * PLANE];
        let mut b = vec![1.; 3 * PLANE];
        for w in [1, 7, 8, 17, 31, 96, 219, 224] {
            let project = |y: usize, c: usize, out: &mut [f32]| {
                for (i, p) in out.iter_mut().enumerate() {
                    *p = (((i * 103 + y * 7 + c * 19) % 312) as f32 - 21.) * 1.000_001;
                }
            };
            for channels in [1, 3] {
                assert!(render_planes(w, &rows, channels, &mut a, project));
                // SAFETY: checked AVX2 support above.
                assert!(unsafe { render_avx2(w, &rows, channels, &mut b, project) });
                assert!(a.iter().zip(&b).all(|(x, y)| x.to_bits() == y.to_bits()));
            }
        }
    }
}
