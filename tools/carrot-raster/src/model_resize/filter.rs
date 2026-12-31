//! Filter coefficients for model frames. The pixel centre, the order of
//! the f32 operations, and the initial support before zero trimming all
//! affect the 14-bit weights. Reassociating the sine terms changes some
//! rounded pixels, which can change downstream print validation.
use std::f32::consts::PI;
pub(crate) const MAX_TAPS: usize = 52;
const ONE: i32 = 1 << 14;

fn lanczos(t: f32) -> f32 {
    if t.abs() >= 3. {
        return 0.;
    }
    if t.abs() < f32::EPSILON {
        return 1.;
    }
    let theta = t * PI;
    let window = theta / 3.;
    theta.sin() / theta * window.sin() / window
}

pub(crate) struct Kernel {
    pub(crate) start: usize,
    pub(crate) offset: usize,
    pub(crate) n: usize,
}
pub(crate) struct Axis {
    pub(crate) entries: Vec<Kernel>,
    weights: Vec<i16>,
    pub(crate) longest: usize,
}
impl Axis {
    pub(crate) fn new(full: usize, target: usize) -> Option<Self> {
        Self::with_limit(full, target, 6)
    }

    // Display layers can be much narrower than a generated frame.
    // Model inputs keep their separately validated sixfold limit.
    pub(crate) fn for_layer(full: usize, target: usize) -> Option<Self> {
        Self::with_limit(full, target, 8)
    }

    fn with_limit(full: usize, target: usize, reduction: usize) -> Option<Self> {
        if full == 0 || target == 0 || full > 8192 || target > 8192 || full > target * reduction {
            return None;
        }
        let ratio = target as f32 / full as f32;
        let inv = ratio.recip();
        let rate = ratio.min(1.);
        let span = 3. / rate;
        let mut bank = Self {
            entries: Vec::with_capacity(target),
            weights: Vec::with_capacity(target * 8),
            longest: 0,
        };
        let mut temp = [0f32; MAX_TAPS];
        for i in 0..target {
            let center = (i as f32 + 0.5) * inv;
            let lo = (center - span).floor() as usize;
            let end = full.min(1 + (center + span).ceil() as usize);
            let weights = temp.get_mut(..end.checked_sub(lo)?)?;
            let mut sum = 0.;
            for (tap, j) in weights.iter_mut().zip(lo..end) {
                *tap = lanczos((j as f32 + 0.5 - center) * rate);
                sum += *tap;
            }
            if !sum.is_normal() {
                return None;
            }
            let first = bank.weights.len();
            let mut remaining = ONE;
            for &value in weights.iter() {
                let fixed = (value / sum * ONE as f32) as i16;
                remaining -= i32::from(fixed);
                bank.weights.push(fixed);
            }
            // Correct drift on the centre of the *untrimmed* span, including
            // at the edge of a clipped page where the kernel is asymmetric.
            let pivot = &mut bank.weights[first + weights.len() / 2];
            *pivot = i16::try_from(i32::from(*pivot) + remaining).ok()?;
            let coeff = &bank.weights[first..];
            let first_active = coeff.iter().position(|&x| x != 0)?;
            let n = coeff.iter().rposition(|&x| x != 0)? + 1 - first_active;
            bank.longest = bank.longest.max(n);
            bank.entries.push(Kernel {
                start: lo + first_active,
                offset: first + first_active,
                n,
            });
        }
        Some(bank)
    }
    pub(crate) fn taps(&self, k: &Kernel) -> &[i16] {
        &self.weights[k.offset..k.offset + k.n]
    }
}
