use super::select;

const W: usize = 90;
const H: usize = 160;
const WORD: [u32; 5] = [8, 8, 74, 144, 26];

struct Scene {
    a: Vec<u8>,
    print: Vec<u8>,
    own: Vec<u8>,
    peers: Vec<u8>,
}

fn scene() -> Scene {
    let mut s = Scene {
        a: vec![255; W * H],
        print: vec![0; W * H],
        own: vec![0; W * H],
        peers: vec![0; W * H],
    };
    // Two short columns with the inner one over a sloping oval, and the
    // outer one entirely on the ramp. Leave both ends of the rule visible.
    for y in 0..H {
        let edge = 57. + (y as f64 - 75.).powi(2) / 700.;
        let bank = 40. + 1.3 * y as f64;
        for x in 0..W {
            let i = y * W + x;
            let dx = x as f64 - edge;
            s.own[i] = u8::from(dx >= 0.);
            s.a[i] =
                (bank * (-dx - 1.5).clamp(0., 1.) + 255. * (dx + 0.5).clamp(0., 1.)).round() as u8;
        }
    }
    for (x, y) in [
        (25, 23),
        (24, 46),
        (26, 69),
        (25, 92),
        (26, 115),
        (25, 137),
        (61, 24),
        (59, 45),
        (57, 66),
    ] {
        for v in y - 10..=y + 10 {
            for u in x - 10..=x + 10 {
                let i = v * W + u;
                let stroke = (v + 6 >= y && v <= y + 6) && (u + 6 >= x && u <= x + 6);
                s.print[i] = u8::from(stroke);
                s.a[i] = if stroke { 11 } else { 255 };
            }
        }
    }
    s
}

impl Scene {
    fn run(&self) -> (usize, Vec<u8>) {
        let mut out = vec![0; W * H];
        let verdict = select(
            W,
            &self.a,
            &self.print,
            &self.own,
            &self.peers,
            &WORD,
            &mut out,
        )
        .unwrap();
        (verdict, out)
    }

    fn mirror(&mut self) {
        for plane in [&mut self.a, &mut self.print, &mut self.own, &mut self.peers] {
            for row in plane.as_chunks_mut::<W>().0 {
                row.reverse()
            }
        }
    }
}

#[test]
fn the_visible_banks_and_both_tangents_predict_the_hidden_rule() {
    let mut s = scene();
    let (verdict, map) = s.run();
    assert_eq!(verdict, 2);
    for (i, &v) in map.iter().enumerate() {
        if v > 0 {
            assert!((8..82).contains(&(i % W)) && (8..152).contains(&(i / W)))
        }
        if s.print[i] != 0 {
            assert_ne!(v, 0)
        }
    }
    for y in [23, 46, 69, 92, 115, 137] {
        let target = (40. + 1.3 * y as f64).round() as u8;
        assert_eq!(map[y * W + 25], target);
    }
    let restored = |i: usize| if map[i] == 0 { s.a[i] } else { map[i] };
    for y in 16..74 {
        let edge = 57. + (y as f64 - 75.).powi(2) / 700.;
        let pos = (edge - 1.).round() as usize;
        let k = y * W + pos;
        assert!(restored(k) < 105, "missing rim on row {y}");
        assert_eq!(restored(k + 4), 255);
    }
    s.mirror();
    let (v, mirror) = s.run();
    assert_eq!(v, 2);
    let back: Vec<_> = mirror
        .as_chunks::<W>()
        .0
        .iter()
        .flat_map(|r| r.iter().rev().copied())
        .collect();
    assert_eq!(map, back);
}

#[test]
fn flat_ink_is_never_extrapolated_through_art_or_an_unproven_gap() {
    let mut s = scene();
    s.peers[115 * W + 25] = 1;
    assert_ne!(s.run().0, 2);
    let mut s = scene();
    s.a[45 * W + 13] = 0;
    assert_ne!(s.run().0, 2);
    let mut s = scene();
    s.a[90 * W + 6] = 0;
    assert_ne!(s.run().0, 2);
    let mut s = scene();
    s.own.fill(0);
    assert_eq!(s.run().0, 0);
    let mut s = scene();
    s.print[40 * W + 82] = 1;
    assert_ne!(s.run().0, 2);
    let mut s = scene();
    s.a[..9 * W].fill(255);
    assert_ne!(s.run().0, 2);
}
