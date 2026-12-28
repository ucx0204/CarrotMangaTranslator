import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { letteringLayout } from "../src/main/pipeline/ideogramLetteringGuide";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { brushLettering } from "../src/main/pipeline/ideogramLetteringBrushLayout";
import { compactStrokes } from "../src/main/pipeline/ideogramLetteringBrushSpacing";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { preservePanelTail } from "../src/main/pipeline/ideogramLetteringPanel";
import { contain } from "../src/main/pipeline/ideogramLetteringPlacement";

const width = 640,
  height = 352,
  scale = { x: 1, y: 1 };
function plate(depth = 196) {
  const source = new PNG({ width, height });
  function fill(x: number, y: number, w: number, h: number, t = 0) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++)
        source.data.set([t, t, t, 255], (j * width + i) * 4);
  }
  source.data.fill(255);
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++)
      if (
        Math.min(x, y, width - x - 1, height - y - 1) < 20 &&
        (x + 2 * y) % 5 < 2
      )
        fill(x, y, 1, 1, 120);
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 124; j++)
      fill(43 + 53 * i + Math.floor((124 - j) / 3), 34 + j, 12, 1);
  fill(58, 90, 312, 12);
  fill(0, depth, width, 3);
  fill(0, depth + 3, width, 10, 255);
  fill(0, depth + 13, width, 3);
  fill(270, depth + 16, width - 270, height - depth - 16);
  fill(355, 158, 12, 91);
  fill(320, 225, 130, 62, 20);
  for (let y = 226; y < 314; y++) {
    const x = 557 + Math.floor((y - 226) / 2);
    fill(x - 4, y, 19, 1, 255);
    fill(x, y, 11, 1);
  }
  const palette = measureLetteringPalette(source);
  if (!palette) throw Error("Missing ink");
  const original = [
    { x: 141, y: 126, w: 152, h: 198 },
    { x: 354, y: 181, w: 175, h: 152 },
    { x: 586, y: 276, w: 65, h: 74 },
  ];
  return { source, palette, original, fill };
}

it.each([188, 196, 205])(
  "restores the isolated outline below a gutter at %d only for automatic horizontal lettering",
  (depth) => {
    const { source, palette, original } = plate(depth);
    const before = Buffer.from(source.data);
    const cells = original.map((b) =>
      contain(
        palette.frame,
        b.x - width / 2,
        b.y - height / 2,
        0,
        { width: b.w, height: b.h },
        { x: 0, y: 0, w: 100, h: 100 },
        0.5,
      ),
    );
    const draw = (title: boolean) => {
      const mask = new Uint8Array(width * height);
      const result = brushLettering(
        source,
        palette,
        {
          text: "딸가닥",
          vertical: false,
          brush: { auto: true, panelGuards: title ? [] : undefined },
          title,
        },
        { cells, angle: 0.22 },
        scale,
        mask,
      );
      expect(result?.vertical).toBe(false);
      return mask;
    };
    const lifted = draw(true),
      folded = draw(false);
    const end = (mask: Uint8Array) =>
      mask.filter((a, i) => a > 128 && i % width > 520);
    expect(end(lifted).length).toBeGreaterThan(1000);
    expect(end(folded)).toHaveLength(0);
    expect(lifted.every((a, i) => i % width > 230 || a === folded[i])).toBe(
      true,
    );
    expect(lifted.every((a, i) => !a || i % width < width - 4)).toBe(true);
    expect(source.data.equals(before)).toBe(true);
  },
);

function pair() {
  const scene = plate();
  const folded = structuredClone(scene.original);
  expect(compactStrokes(folded, scene.source, scene.palette, scale)).toEqual(
    scene.original,
  );
  expect(folded[2].x).toBeLessThan(scene.original[2].x);
  return { ...scene, folded };
}
it("retains the first lift and derives the two lower placements from the original ink", () => {
  const { source, palette, original, folded } = pair();
  const prev = structuredClone(folded);
  preservePanelTail(source, palette, scale, original, folded);
  expect(folded[0]).toEqual(prev[0]);
  expect(folded[1].x).toBe(original[1].x);
  expect(folded[1].y).toBeLessThan(original[1].y);
  expect(folded[2].x).toBeGreaterThan(original[2].x);
  expect(folded[2].h).toBeGreaterThan(original[2].h);
  expect(folded[2].x + folded[2].w / 2).toBeLessThan(width);
});

it("keeps the folded word when either restored syllable would cover another caption", () => {
  for (const x of [0.58, 0.94]) {
    const { source, palette, original, folded } = pair();
    const before = structuredClone(folded);
    preservePanelTail(source, palette, scale, original, folded, [
      { x, y: 0.69, w: 0.05, h: 0.07 },
    ]);
    expect(folded).toEqual(before);
  }
  const { source, palette, original, folded } = pair();
  const guards = [
    { x: 0.18, y: 0.45, w: 0.06, h: 0.21 },
    { x: 0.92, y: 0.23, w: 0.07, h: 0.14 },
    { x: 0.5, y: 0.89, w: 0.04, h: 0.06 },
  ];
  preservePanelTail(source, palette, scale, original, folded, guards);
  expect(folded[2].x).toBeGreaterThan(original[2].x);
});

type Change = (q: ReturnType<typeof pair>) => void;
const blocked: [string, Change][] = [
  ["no panel", ({ fill }) => fill(0, 196, width, 13, 255)],
  ["unrelated captions", ({ fill }) => fill(355, 199, 12, 10, 255)],
  [
    "low central glyph",
    ({ original }) => {
      original[1].y = 218;
    },
  ],
  [
    "high central glyph",
    ({ original }) => {
      original[1].y = 75;
    },
  ],
  [
    "clipped upper margin",
    ({ original }) => Object.assign(original[1], { y: 138, h: 290 }),
  ],
  [
    "insufficient width",
    ({ original }) => {
      original[2].w = 25;
    },
  ],
  [
    "tail above lower panel",
    ({ original }) => {
      original[2].y = 236;
    },
  ],
  ["pale field", ({ fill }) => fill(550, 225, 85, 98, 255)],
  [
    "halftone field",
    ({ fill }) => {
      fill(550, 225, 85, 98);
      fill(580, 225, 19, 98, 140);
    },
  ],
  [
    "interrupted outline",
    ({ palette }) => {
      for (const s of palette.samples) s.opposite = 0;
    },
  ],
  [
    "narrow trace",
    ({ palette }) => {
      palette.samples = palette.samples.filter((s) => Math.abs(s.x - 580) < 5);
    },
  ],
  [
    "short trace",
    ({ palette }) => {
      for (const s of palette.samples) if (s.x > 550) s.y = 268;
    },
  ],
  [
    "touching the gutter",
    ({ palette }) => {
      for (const s of palette.samples) if (s.x > 550) s.y -= 23;
    },
  ],
  [
    "touching the bottom",
    ({ palette }) => {
      for (const s of palette.samples) if (s.x > 550) s.y += 37;
    },
  ],
  [
    "too little room on the right",
    ({ palette, original }) => {
      original[2].x += 22;
      for (const s of palette.samples) if (s.x > 550) s.x += 22;
    },
  ],
  ["new area contains screen tone", ({ fill }) => fill(560, 219, 70, 20, 140)],
  [
    "clear folded middle",
    ({ folded }) => Object.assign(folded[1], { x: 510, y: 120, w: 44, h: 40 }),
  ],
  [
    "clear folded tail",
    ({ folded }) => Object.assign(folded[2], { x: 510, y: 256, w: 44, h: 40 }),
  ],
];
it.each(blocked)("keeps both folded letters for %s", (_reason, alter) => {
  const scene = pair();
  alter(scene);
  const { source, palette, original, folded } = scene;
  const before = structuredClone(folded);
  preservePanelTail(source, palette, scale, original, folded);
  expect(folded).toEqual(before);
});

it("measures protected speech in the source frame before expanding an automatic panel run", () => {
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    translatedText: "딸가닥",
    textColor: "#111111",
    autoFitText: true,
    bboxSpace: "pixels" as const,
    bbox: { x: 100, y: 20, w: 400, h: 200 },
  };
  const peer = {
    ...makeBlock(),
    id: "peer",
    translatedText: "",
    bboxSpace: "pixels" as const,
    bbox: { x: 430, y: 150, w: 40, h: 40 },
  };
  const page = { ...makePage(), blocks: [block, peer] };
  const guards = (item: ReturnType<typeof makeBlock>) =>
    letteringLayout(page, item, item, item.translatedText)?.brush;
  expect(guards(block)).toMatchObject({
    panelGuards: [{ x: 322 / 400, y: 124 / 200, w: 56 / 400, h: 52 / 200 }],
  });
  for (const translatedText of [
    "딸깍",
    "후다다닥",
    "우르르르르",
    "후다닥!",
    "딸가닥！",
  ])
    expect(guards({ ...block, translatedText })).toEqual(guards(block));
  for (const update of [
    { fontFamily: "registered-test" },
    { renderBbox: block.bbox },
    { translatedText: "딸깍!" },
    { rotationDeg: 3 },
    { autoFitText: false },
    { translatedText: "딸" },
  ]) {
    expect(guards({ ...block, ...update }) ?? {}).not.toHaveProperty(
      "panelGuards",
    );
  }
});
