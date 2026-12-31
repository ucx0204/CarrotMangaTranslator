import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/geometry";
import {
  fixture,
  box as rowBox,
  at as rowAt,
} from "./ideogramTitleRow.fixture";
type Color = [number, number, number];
export const box = { x: 132, y: 153, w: 606, h: 144 };
export const width = 1200,
  height = 1200;
export const at = (x: number, y: number) => (y + box.y) * width + x + box.x;
export function source(mirror = false) {
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "sound";
  block.sourceText = "風雲";
  block.bbox = pixelsToBbox(
    { ...box, w: box.w + 0.25, h: box.h + 0.25 },
    width,
    height,
  );
  const dark: Color = [29, 25, 26],
    spot: Color = mirror ? [17, 236, 165] : [29, 206, 232],
    paper: Color = [242, 238, 233];
  const bitmap = Buffer.alloc(width * height * 4, Buffer.from([...dark, 255]));
  function rect(x: number, y: number, w: number, h: number, rgb: Color) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++)
        bitmap.set(rgb, 4 * at(mirror ? box.w - 1 - i : i, j));
  }
  rect(16, 14, 244, 116, spot);
  for (let x = 32; x < 200; x += 60) {
    rect(x, 27, 41, 84, dark);
    rect(x + 11, 110, 21, 35, dark);
    rect(x + 9, 38, 19, 56, spot);
  }
  for (const x of [309, 385, 462, 585]) {
    rect(x - 10, 18, 35, 108, [40, 72, 120]);
    rect(x, 28, 15, 88, paper);
  }
  rect(294, -6, 45, 18, paper);
  rect(364, 136, 152, 24, paper);
  return {
    rect,
    dark,
    spot,
    request: {
      page,
      width,
      height,
      bitmap,
      mode: "flux-region" as const,
      conditionOnTypography: true,
      measureIdeogramOutline: true,
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [],
      },
    },
  };
}
export function printedRow(variant = "") {
  const page = { ...makePage(), width: 800, height: 1150 };
  const box = { x: 118, y: 240, w: 366, h: 92 },
    { x, y, w, h } = box;
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = pixelsToBbox(box, page.width, page.height);
  page.blocks.push({
    ...block,
    id: "lower",
    bbox: pixelsToBbox({ ...box, y: 360 }, page.width, page.height),
  });
  const bitmap = Buffer.alloc(
    page.width * page.height * 4,
    Buffer.from([248, 215, 159, 255]),
  );
  const mask = new Uint8Array(w * h);
  const rectangle = (u: number, v: number, rw: number, rh: number) => {
    for (let row = v; row < v + rh; row++)
      mask.fill(1, row * w + u, row * w + u + rw);
  };
  for (const u of [16, 88, 150, 233, 301]) {
    rectangle(u, 31, 48, 12);
    rectangle(u + 14, 23, 16, 55);
    rectangle(u + 13, 64, 33, 9);
  }
  rectangle(166, 10, 20, 8);
  if (variant === "badge") rectangle(210, 16, 12, 11);
  if (variant === "bar") rectangle(0, 23, 346, 8);
  const d = distanceToMask(mask, w, h);
  for (let i = 0; i < mask.length; i++) {
    const u = i % w,
      v = Math.floor(i / w);
    const p = ((y + v) * page.width + x + u) * 4;
    if (mask[i])
      bitmap.set(
        variant === "mismatch" && u < 70 ? [74, 153, 124] : [74, 116, 162],
        p,
      );
    else if (variant !== "no rim" && d[i] <= 5) bitmap.set([252, 253, 251], p);
  }
  return {
    blockId: block.id,
    page,
    bitmap,
    width: page.width,
    height: page.height,
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: {
      imageWidth: page.width,
      imageHeight: page.height,
      detections: [],
    },
  };
}
const glowBox = { x: 160, y: 260, w: 600, h: 180 };
const shape = { inset: 26, rim: 11, start: 20, end: 590, linked: false };
function letterBand(options?: Partial<typeof shape>) {
  const { inset, rim, start, end, linked } = { ...shape, ...options };
  const { w, h } = glowBox;
  const face = new Uint8Array(w * h);
  const detections = [];
  for (let x = start; x < end; x += 120) {
    const left = glowBox.x + x,
      top = glowBox.y + 29;
    for (let y = inset; y < h - inset; y++)
      face.fill(1, y * w + x, y * w + x + 72);
    detections.push(
      makeFilledDetection("onomatopoeia", 1, [
        left + 4,
        top,
        left + 68,
        glowBox.y + h - 29,
      ]),
    );
  }
  if (linked) face.fill(1, 129 * w + start, 129 * w + end);
  return { face, detections, rim, d: distanceToMask(face, w, h) };
}

export function spread(variant = "", options?: Partial<typeof shape>) {
  const width = 1000,
    height = 1000;
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = { ...glowBox };
  const bitmap = Buffer.alloc(
    4 * width * height,
    Buffer.from([103, 96, 98, 255]),
  );
  const { w } = glowBox;
  const { face, detections, rim, d } = letterBand(options);
  const dark = [90, 24, 205],
    light = variant === "other channel" ? [246, 105, 101] : [170, 105, 246];
  for (let i = 0; i < face.length; i++) {
    const x = i % w,
      y = Math.floor(i / w);
    const ink = x < w / 2 || variant === "one tone" ? dark : light;
    const white = d[i] <= rim || variant === "paper";
    const colour = face[i] ? ink : white ? [249, 252, 247] : [201, 191, 194];
    // One line reaches the exposed edge, a second stays under the glow.
    const cord = x > 96 && x < 105 && y < 102;
    const spot = x > 216 && x < 225 && y > 72 && y < 86;
    bitmap.set(
      cord || spot ? [44, 42, 41] : colour,
      4 * ((glowBox.y + y) * width + glowBox.x + x),
    );
  }
  if (variant === "partial") detections.splice(1);
  if (variant === "missing") detections.length = 0;
  return {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections,
    },
  };
}

export const frame = { x: 17, y: 31, w: 646, h: 93 };
export const cyan = [216, 144, 23, 255],
  purple = [104, 19, 204, 255];
export const dark = [42, 46, 104, 255],
  white = [192, 196, 200, 255];
export const index = (x: number, y: number) => y * frame.w + x;
export const pageAt = (x: number, y: number) => rowAt(x + frame.x, y + frame.y);
export function splitStock() {
  const s = fixture();
  const { a, b, page, review, bitmap, seg } = s;
  a.bbox = rowBox(frame.x, frame.y, frame.w, frame.h);
  review.manualRegions[0].bbox = { ...a.bbox };
  a.sourceText = "春の駅、帰り道";
  page.blocks = [a, b];
  seg.detections = [];
  const face = new Uint8Array(frame.w * frame.h);
  const code = (x: number, y: number) =>
    (x - 12) % 78 < 24 && x >= 12 && x < 12 + 8 * 78 && y >= 12 && y < 82;
  for (let k = 0; k < face.length; k++)
    face[k] = Number(code(k % frame.w, Math.floor(k / frame.w)));
  const d = distanceToMask(face, frame.w, frame.h);
  const data = d.map((v) => Number(v <= 7));
  const mask = { bounds: frame, data: Uint8Array.from(data) };
  const paint = (x: number, y: number, c: number[]) =>
    bitmap.set(c, 4 * pageAt(x, y));
  for (let k = 0; k < face.length; k++) {
    const x = k % frame.w,
      y = Math.floor(k / frame.w);
    paint(x, y, face[k] ? (x < 312 ? cyan : purple) : d[k] < 5 ? white : dark);
  }
  const clip = (x: number) => {
    for (let j = 35; j < 47; j++)
      mask.data.fill(0, index(x, j), index(x + 12, j));
  };
  clip(31);
  clip(421);
  return { ...s, mask, paint, face, d };
}
