import { clippedCaptionEnd } from "../src/main/inpainting/clippedCaptionEnd";
import { expect, it } from "vitest";
import { scene } from "./captionEndScene.fixture";

it.each([
  ["vertical", 132],
  ["horizontal", 171],
] as const)(
  "completes the registered column regardless of OCR orientation %s",
  (direction, x) => {
    const f = scene(direction, x),
      was = Buffer.from(f.bitmap);
    const { plan, mask, composite, allowed, run, result, pos } = f;
    expect(composite.data[pos(3, 21)]).toBe(0);
    run();
    const actual = result();
    expect(actual[pos(3, 21)]).toBe(1);
    expect(actual[pos(22, 23)]).toBe(1);
    expect(actual[pos(27, 18)]).toBe(0);
    expect(actual[pos(4, -48)]).toBe(1);
    expect(plan.modelMask).toBe(mask);
    expect(plan.constraint).toBe(allowed);
    expect(mask.data[pos(22, 23)]).toBe(0);
    expect(f.bitmap.equals(was)).toBe(true);
    const prior = plan.compositeMask;
    run();
    expect(plan.compositeMask).toBe(prior);
  },
);
it("never crosses the approved region even when it only excludes the nearby white halo", () => {
  const f = scene();
  f.allowed.data[f.pos(5, 18)] = 0;
  f.run();
  expect(f.result()[f.pos(5, 18)]).toBe(0);
  expect(f.result()[f.pos(4, 18)]).toBe(1);
});
it("keeps an unpaired stroke with the same baseline", () => {
  const f = scene();
  for (let i = 13; i < 24; i++) f.mask.data[f.pos(i, 8)] = 0;
  f.run();
  expect(f.result()[f.pos(21, 23)]).toBe(0);
  expect(f.result()[f.pos(3, 20)]).toBe(1);
});
it("keeps the old core when only the white edging is truncated", () => {
  const f = scene();
  f.line(3, 0, 2, 24, 8, 24);
  f.line(10, 16, 2, 8);
  f.line(10, 22, 15, 2);
  f.run();
  expect(f.result()[f.pos(2, 21)]).toBe(1);
  expect(f.mask.data[f.pos(2, 21)]).toBe(0);
});
type Scene = ReturnType<typeof scene>;
const rejects: Record<string, (f: Scene) => void> = {
  noRegistration: (f) => f.mask.data.fill(0),
  singleRow: (f) => f.mask.data.fill(0, 0, f.pos(0, -31)),
  noConsent: (f) => (f.allowed.data[f.pos(4, 21)] = 0),
  peer: (f) => f.detect("bubble", { ...f.word, y: 211 }),
  weak: (f) => (f.detection.score = 0.2),
  thin: (f) => f.line(4, 21, 1, 35, 0),
  coloured: (f) => (f.bitmap[f.sample(1, 1)] = 23),
  transparent: (f) => (f.bitmap[f.sample(0, 1) + 3] = 220),
  manual: (f) => (f.o.hasProtectedMask = true),
  wrongSize: (f) => (f.b.sourceFontFacePx = 72),
  stale: (f) => (f.b.translatedText = "새 번역"),
  onTexture: (f) => f.paint(121, 180, 45, 37, 155),
  blurry: (f) => f.line(3, 0, 2, 24, 8, 17, 125),
};
it.each(Object.keys(rejects))(
  "ignores insufficient or protected evidence for %s",
  (key) => {
    const f = scene();
    rejects[key](f);
    f.run();
    expect(f.plan.compositeMask).toBe(f.composite);
  },
);

it("declines unbounded ends, border rules and crowded screentone", () => {
  const s = scene();
  const { bounds } = s.mask;
  const find = (plan: typeof s.plan) =>
    clippedCaptionEnd(s.o, plan, bounds, 24, s.word.y + s.word.h - bounds.y);
  expect(find({ ...s.plan, constraint: null })).toBeUndefined();
  s.paint(110, 85, 86, 2, 20);
  expect(find(s.plan)?.data[s.pos(3, 21)]).toBe(1);
  for (let y = 91; y < 130; y += 4)
    for (let x = 101; x < 215; x += 5) s.paint(x, y, 3, 3, 20);
  expect(find(s.plan)).toBeUndefined();
});
