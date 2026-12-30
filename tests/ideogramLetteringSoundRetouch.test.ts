import { PNG } from "pngjs";
import { assert, expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import {
  letteringEdits,
  letteringOnPaper,
  retouchSound,
} from "../src/main/pipeline/ideogramLetteringSoundRetouch";
import type { SoundComposition } from "../src/main/pipeline/ideogramLetteringSoundLayout";
import { strokeDrawing } from "../src/main/pipeline/ideogramLetteringSoundContour";
import { printedDetail } from "../src/main/pipeline/ideogramLetteringSoundCoverage";

type Box = [number, number, number, number];
const lines: Box[] = [
  [16, 24, 58, 13],
  [16, 24, 13, 61],
  [16, 73, 58, 12],
  [92, 14, 12, 80],
  [100, 38, 22, 12],
  [20, 112, 85, 12],
  [20, 112, 12, 40],
  [20, 141, 85, 11],
];
function paint(strokes: Box[], clear = false, width = 142, height = 176) {
  const result = new PNG({ width, height });
  if (!clear) result.data.fill(255);
  for (const [x, y, w, h] of strokes)
    for (let j = y; j < y + h; j++)
      result.data.fill(
        Buffer.from([0, 0, 0, 255]),
        (j * width + x) * 4,
        (j * width + x + w) * 4,
      );
  return result;
}
function erase(a: PNG, b: Box) {
  const [x, y, w, h] = b;
  for (let i = y; i < y + h; i++)
    a.data.fill(255, 4 * (i * a.width + x), 4 * (i * a.width + x + w));
}
function wider(r: number): Box[] {
  return lines.map(([x, y, w, h]) => [x - r, y - r, w + r * 2, h + r * 2]);
}
const style: SoundComposition = {
  keepText: true,
  fontFamily: "kkubulim",
  cells: [],
  arrangement: "sloping downward",
  hand: {
    weight: 12,
    across: 3,
    stem: 9,
    pen: 0.058,
    swing: 0.66,
    narrow: 0.3,
    hollow: false,
    energy: 0.45,
    density: 0.19,
  },
  display: (layer) => layer,
};
function prepare(steps: (PNG | Error)[], text = "단", target = style) {
  const controller = new AbortController();
  const guide = paint(lines);
  const source = paint([
    [25, 23, 80, 8],
    [43, 13, 12, 115],
    [75, 12, 8, 120],
  ]);
  const seq = steps.slice();
  const edit = vi.fn(async (job: IdeogramEdit) => {
    if (job.signal.aborted) throw new Error("stopped");
    const next = seq.shift();
    assert(next);
    if (next instanceof Error) throw next;
    return PNG.sync.write(next);
  });
  const draw = letteringEdits(
    { edit },
    { guide, source, prompt: "paint" },
    true,
    controller.signal,
  );
  const paintAgain = retouchSound(target, paint(lines, true), text);
  assert(paintAgain);
  return {
    controller,
    guide,
    source,
    edit,
    render: () => paintAgain(draw, 12, 13, controller.signal),
  };
}
it("feeds a viable first drawing to a single further pass, keeping the source as its style reference", async () => {
  const first = paint(lines);
  const second = paint(wider(1));
  const { render, edit, source } = prepare([first, second], "단단");
  const result = await render();
  assert(result);
  expect(edit).toHaveBeenCalledTimes(2);
  const [a, b] = edit.mock.calls.map(([job]) => job);
  expect([a.seed, b.seed]).toEqual([12, 13]);
  expect(b.refs[0].equals(PNG.sync.write(first))).toBe(true);
  expect(b.refs[1].equals(PNG.sync.write(source))).toBe(true);
  expect(b.width).toBe(a.width);
  expect(b.height).toBe(a.height);
  expect(b.steps).toBe(a.steps);
  expect(b.signal).toBe(a.signal);
  expect(JSON.stringify(b.prompt)).toContain("2 Hangul syllables");
});
it("a damaged first attempt supplies no text to the second attempt", async () => {
  const { render, edit, guide, source } = prepare([paint([]), paint(lines)]);
  const result = await render();
  assert(result);
  expect(result.retry).toBe(13);
  const [a, b] = edit.mock.calls.map(([job]) => job);
  expect(b.refs[0]).toBe(a.refs[0]);
  expect(b.refs[0].equals(PNG.sync.write(guide))).toBe(true);
  const fragments = PNG.sync.read(b.refs[1]);
  expect(fragments.data.equals(source.data)).toBe(false);
  expect(fragments.width).toBe(source.width);
  expect(JSON.stringify(b.prompt)).toContain("1 Hangul syllable,");
});
it("does not ship an empty guide when neither drawing registers", async () => {
  const { render, edit } = prepare([paint([]), paint([])]);
  expect(await render()).toBeUndefined();
  expect(edit).toHaveBeenCalledTimes(2);
  expect(
    retouchSound({ ...style, hand: undefined }, paint(lines, true), "딱"),
  ).toBeUndefined();
});
it.each([new Error("decode failed"), paint([]), paint(lines)])(
  "keeps accepted ink if finishing does not improve it %#",
  async (last) => {
    const { render, edit } = prepare([paint(lines), last]);
    const result = await render();
    assert(result);
    expect(edit).toHaveBeenCalledTimes(2);
    expect(result.retry).toBeUndefined();
    expect(result.layer.data[(30 * 142 + 20) * 4 + 3]).toBe(255);
  },
);
it("does not swallow aborts or a failing last attempt without a usable first drawing", async () => {
  const e = new Error("cancel");
  e.name = "AbortError";
  await expect(prepare([paint(lines), e]).render()).rejects.toBe(e);
  await expect(
    prepare([paint([]), new Error("offline")]).render(),
  ).rejects.toThrow(/offline/);
  const { render, edit, controller } = prepare([paint(lines)]);
  edit.mockImplementationOnce(async () => PNG.sync.write(paint(lines)));
  edit.mockImplementationOnce(async () => {
    controller.abort(e);
    return PNG.sync.write(paint(lines));
  });
  await expect(render()).rejects.toBe(e);
});
it("takes one good pass without retrying every word", async () => {
  assert(style.hand);
  const { edit, render } = prepare([paint(wider(1)), paint([])], "앗!", {
    ...style,
    hand: { ...style.hand, narrow: 0, hollow: true },
  });
  const chosen = await render();
  assert(chosen);
  expect(edit).toHaveBeenCalledOnce();
});
it("keeps separated strokes and small enclosed spaces in the registered drawing", () => {
  const loop: Box[] = [
    [22, 22, 14, 83],
    [22, 22, 63, 13],
    [73, 22, 12, 83],
    [22, 95, 63, 10],
    [106, 18, 11, 117],
  ];
  const drawing = strokeDrawing(paint(loop, true));
  const closed = paint([...loop, [23, 24, 53, 79]]);
  const changed = drawing.fit(closed);
  expect(changed?.layer.data[4 * (71 * 142 + 48) + 3] ?? 0).toBeLessThan(50);
  expect(drawing.fit(paint([]))).toBeUndefined();
  expect(drawing.fit(paint([[1, 2, 140, 169]]))).toBeUndefined();
  const late = drawing.fit(
    paint(loop.map(([x, y, w, h]) => [x + 14, y + 17, w, h])),
  );
  assert(late);
  expect(late.layer.data[4 * (71 * 142 + 48) + 3]).toBeLessThan(50);
  expect(late.measured.area).toBeGreaterThan(1800);
  expect(drawing.loss("미", 1)).toBe(0);
  expect(drawing.loss("미", 0.46)).toBe(0);
});
it("varies only registered strokes while retaining the spaces between them", () => {
  const drawn = strokeDrawing(paint(lines, true));
  for (const strokes of [
    lines.slice(0, -3),
    wider(2),
    [...lines, [78, 25, 15, 11] as Box],
    lines.slice(1),
  ]) {
    const match = drawn.fit(paint(strokes));
    if (!match) continue;
    expect(match.layer.data[(128 * 142 + 70) * 4 + 3]).toBeLessThan(100);
  }
  const near = paint(wider(1));
  erase(near, [19, 20, 8, 7]);
  expect(drawn.fit(near)?.strength).toBeGreaterThan(0);
});
it("preserves gaps at page resolution while adding weight on the outside", () => {
  const ink = paint(lines, true);
  const drawing = strokeDrawing(ink);
  drawing.press(0.3, 0.5, false);
  expect(ink.data.equals(paint(lines, true).data)).toBe(true);
  drawing.press(7, 0.44, true);
  expect(strokeDrawing(ink).base.area).toBeGreaterThan(drawing.base.area);
  expect(ink.data[(55 * 142 + 83) * 4 + 3]).toBe(0);
});
it("accepts a change of weight in the same places but rejects a different arrangement", () => {
  const a = paint(lines);
  expect(printedDetail(a, paint(wider(2)))).toBe(true);
  expect(
    printedDetail(
      a,
      paint([
        [3, 92, 85, 8],
        [121, 112, 10, 51],
      ]),
    ),
  ).toBe(false);
});

it("recovers lost syllables with a Korean-only layout after two incompatible readings", async () => {
  const cells = [
    { x: 16, y: 18, w: 108, h: 74 },
    { x: 20, y: 109, w: 94, h: 45 },
  ];
  const a = prepare([paint([]), paint([]), paint(wider(1))], "단단", {
    ...style,
    cells,
  });
  const result = await a.render();
  assert(result);
  expect(result.retry).toBe(14);
  const [first, , last] = a.edit.mock.calls.map(([v]) => v);
  expect(last.refs[1]).toBe(first.refs[0]);
  expect(last.width).toBe(first.width);
  expect(last.height).toBe(first.height);
  expect(last.signal).toBe(first.signal);
  expect(last.seed).toBe(14);
  const b = prepare([paint([]), paint([]), paint([])], "단단", {
    ...style,
    cells,
  });
  expect(await b.render()).toBeUndefined();
  expect(b.edit).toHaveBeenCalledTimes(3);
});

it("sends dark guides for white title strokes without changing the light artwork", () => {
  const layer = paint(lines, true),
    template = paint(lines, true);
  for (let i = 0; i < layer.data.length; i += 4) layer.data.fill(253, i, i + 3);
  const original = Buffer.from(layer.data);
  const guide = letteringOnPaper(layer, template);
  expect(guide.data.equals(paint(lines).data)).toBe(true);
  expect(printedDetail(guide, paint(wider(1)))).toBe(true);
  expect(layer.data.equals(original)).toBe(true);
  expect(template.data.equals(paint(lines, true).data)).toBe(true);
  expect(letteringOnPaper(layer).data.equals(guide.data)).toBe(false);
});

it("keeps the measured colour, keyline and opacity when the print is already visible", () => {
  const layer = paint(lines, true),
    template = paint(lines, true);
  for (let i = 0; i < layer.data.length; i += 4) {
    layer.data[i] = 250;
    layer.data[i + 1] = 225;
    layer.data[i + 2] = 39;
  }
  const expected = letteringOnPaper(layer);
  for (const ink of [template, paint([], true), paint([], true, 164)])
    expect(letteringOnPaper(layer, ink).data.equals(expected.data)).toBe(true);
});
