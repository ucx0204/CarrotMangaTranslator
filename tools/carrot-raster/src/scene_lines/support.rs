use super::{Field, contours::Join};

#[derive(Default)]
struct Support {
    samples: usize,
    strokes: usize,
    missing: usize,
    deep: usize,
    black: usize,
    highlight: usize,
}

impl Support {
    // Light lettering on the other side of the caption, a heavy silhouette
    // or an interrupted panel frame need the marked image even if there is
    // also one valid match in this crop.
    fn reliable(&self) -> bool {
        let n = self.samples;
        n >= 120
            && self.highlight * 125 <= n
            && self.deep * 160 <= n
            && self.black * 240 <= n
            && self.missing * 10 <= 60.max(3 * self.strokes)
    }
}

impl Field {
    fn exposure(&self, p: usize) -> Option<i32> {
        let w = self.w;
        let mut samples = [0u8; 32];
        let mut n = 0;
        for delta in [1, w, w + 1, w - 1] {
            for step in 1..=4 {
                for i in [p - delta * step, p + delta * step] {
                    if self.ink[i] == 0 {
                        samples[n] = self.light[i];
                        n += 1;
                    }
                }
            }
        }
        if n < 5 {
            return None;
        }
        samples[..n].sort_unstable();
        Some(i32::from(samples[n * 5 / 8]) - i32::from(self.light[p]))
    }

    pub(super) fn supported(&self, joins: &[Join]) -> bool {
        if !joins.iter().any(|j| j.supported()) {
            return false;
        }
        let mut seen = vec![false; self.light.len()];
        for j in joins {
            let view = self.view(j.transpose);
            let start = j.first.y.saturating_sub(2);
            let stop = (j.last.y + 2).min(view.rows - 1);
            for y in start..=stop {
                let x = (j.first.x + (y as f64 - j.first.y as f64) * j.slope).round() as usize;
                for row in y.saturating_sub(3)..=(y + 3).min(view.rows - 1) {
                    for col in x.saturating_sub(3)..=(x + 3).min(view.cols - 1) {
                        seen[view.at(col, row)] = true;
                    }
                }
            }
        }
        let mut support = Support::default();
        for (i, dist) in self.distance.iter().copied().enumerate() {
            if dist == 0. || dist >= 2.5 {
                continue;
            }
            let Some(delta) = self.exposure(i) else {
                continue;
            };
            support.samples += 1;
            support.strokes += usize::from(delta > 38);
            if !seen[i] {
                support.missing += usize::from(delta > 44);
                support.black += usize::from(self.light[i] < 60);
                support.deep += usize::from(delta > 87);
                support.highlight += usize::from(delta < -30);
            }
        }
        support.reliable()
    }
}
