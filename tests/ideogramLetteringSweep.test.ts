import { expect, it } from "vitest";
import { PNG } from "pngjs";
import { prepareLetteringPaint } from "../src/main/pipeline/ideogramLetteringPaint";
import { composeHangul } from "../src/main/pipeline/ideogramLetteringHangul";
import {
  writeChecked,
  penWorkspace,
} from "../src/main/pipeline/ideogramLetteringPenCheck";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";

function rings(slope: number, lean: number) {
  const width = 288,
    height = 480,
    source = new PNG({ width, height }),
    template = new PNG({ width, height });
  source.data.fill(255);
  const black = Buffer.from([0, 0, 0, 255]);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const dx = x - (y < height / 2 ? 126 : 162),
        dy = y - (y < height / 2 ? 125 : 355);
      const u = dx + lean * dy,
        v = dy + slope * dx,
        k = 4 * (y * width + x);
      const edge = Math.max(Math.abs(u) / 68, Math.abs(v) / 50);
      if (edge > 1.18) {
        const n = (x * 7 + y * 13) % 105;
        source.data.set([52 + n, 85 + n, 41 + n, 255], k);
      }
      if (edge <= 1 && edge > 0.75) source.data.set(black, k);
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 56)
        template.data.set(black, k);
    }
  return { source, template };
}

function parts(guide: PNG, threshold: number) {
  const { width: w, height: h, data } = guide;
  const upper = (w * h) / 2;
  const marked = Uint8Array.from({ length: upper }, (_, i) =>
    Number(data[(upper + i) * 4] >= threshold),
  );
  const bounds: { left: number; right: number; top: number; bottom: number }[] =
    [];
  visitLetteringCounters(marked, w, (queue, n) => {
    if (n < 40) return;
    let left = w,
      right = 0,
      top = h,
      bottom = 0;
    for (let j = 0; j < n; j++) {
      const x = queue[j] % w,
        y = Math.floor(queue[j] / w);
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
    }
    bounds.push({ left, right, top, bottom });
  });
  return bounds.sort((a, b) => b.left - a.left);
}
it("retains the source sweep in a crowded vertical run without joining the vowel and coda", () => {
  const { source, template } = rings(0.47, 0.44);
  const auto = { text: "움찔", vertical: false, brush: { auto: true } };
  const fixed = prepareLetteringPaint(source, template, auto);
  const inferred = prepareLetteringPaint(source, template, {
    ...auto,
    title: true,
  });
  if (!fixed || !inferred) throw Error("Missing stroke run");
  expect(inferred.paint.brush?.vertical).toBe(true);
  const top = (image: PNG) => image.data.subarray(0, image.data.length / 2);
  expect(top(fixed.guide).equals(top(inferred.guide))).toBe(true);
  for (const threshold of [90, 128]) {
    const before = parts(fixed.guide, threshold),
      after = parts(inferred.guide, threshold);
    expect(before).toHaveLength(4);
    expect(after).toHaveLength(4);
    expect(after[0].right - after[0].left).toBeGreaterThan(
      before[0].right - before[0].left + 5,
    );
  }
});

it("keeps the requested vertical direction and weakly angled source on the original pressure curve", () => {
  for (const vertical of [false, true]) {
    const { source, template } = rings(
      vertical ? 0.47 : 0.1,
      vertical ? 0.44 : 0.12,
    );
    const layout = { text: "움찔", vertical, brush: { auto: !vertical } };
    const render = (title: boolean) =>
      prepareLetteringPaint(source, template, { ...layout, title })?.guide.data;
    const earlier = render(false);
    if (!earlier) throw Error("Missing guide");
    expect(render(true)?.equals(earlier)).toBe(true);
  }
});

const reference = {
  tilt: -0.48,
  lean: -0.35,
  thickness: 14,
  taper: 0.69,
  bend: 0.91,
  rough: 0,
  dry: 0.5,
  round: 0.24,
  sharp: 1,
};
const narrow = { ...reference, tilt: -0.258, lean: -0.072, taper: 0.2 };
function renderMask(text: string, w: number, h: number, auto: boolean) {
  const glyph = composeHangul(text, 14.8)[0],
    before = structuredClone(glyph);
  const width = w + 16,
    height = h + 16,
    mask = new Uint8Array(width * height);
  expect(
    writeChecked(
      { mask, w: width, h: height },
      { x: width / 2, y: height / 2, w, h },
      glyph,
      narrow,
      2,
      penWorkspace(mask.length),
      auto ? reference : undefined,
    ),
  ).toBe(true);
  expect(glyph).toEqual(before);
  return Buffer.from(mask);
}
it("keeps small cells and ordinary syllables on the existing curve", () => {
  for (const [text, w, h] of [
    ["찔", 92, 104],
    ["지", 136, 136],
    ["림", 136, 136],
    ["빛", 136, 136],
  ] as const) {
    expect(
      renderMask(text, w, h, true).equals(renderMask(text, w, h, false)),
      text,
    ).toBe(true);
  }
});
it("rejects a retry that closes the open side of a stacked coda", () => {
  const mask = renderMask("찤", 154, 108, true);
  let counters = 0;
  visitLetteringCounters(
    mask.map((v) => Number(v >= 116)),
    170,
    (_, n) => {
      if (n >= 9) counters++;
    },
  );
  expect(counters).toBe(0);
});
