import { expect, it } from "vitest";
import { finishDialogueContour } from "../src/main/inpainting/dialogueContour";
import { restoreSilhouette } from "../src/main/inpainting/dialogueContourSilhouette";
import type { ContourField } from "../src/main/inpainting/dialogueContourTrace";
import { paperScene, plane } from "./fixtures/dialoguePaper";

const word = { x: 152, y: 107, w: 44, h: 72 };

function inflatedHalo(mirror = false) {
  const o = paperScene({ x: mirror ? 220 : 54, y: 130, w: 64, h: 156 });
  const { width, height, page, b, bitmap, segmentation } = o;
  const owner = plane(word, 0),
    changed = new Uint8Array(width * height);
  const mask = o.detect("bubble", { x: 30, y: 30, w: 330, h: 295 }, false);
  const result = Buffer.from(bitmap);
  const address = (u: number, v: number) =>
    (word.y + v) * width + word.x + (mirror ? word.w - 1 - u : u);
  // The paper's actual boundary is analytic and curved. Two separate
  // white shapes obscure it where the vertical aside was just erased.
  for (let v = -17; v < word.h + 17; v++) {
    const ideal = v < 0 ? v / 0.47 : 0.06 * v + (24.5 * v) / (12 + v);
    const bulge =
      14 * Math.exp(-(((v - 19) / 13) ** 4)) +
      11 * Math.exp(-(((v - 56) / 8) ** 4));
    const edge = ideal + bulge;
    for (let u = -30; u < word.w + 24; u++) {
      const i = address(u, v);
      const d = u < 0 ? 0.47 * u - v : u - edge;
      const shade = Math.round(2 + 253 / (1 + Math.exp(2.4 * d)));
      if (u < ideal) mask[i] = 10;
      result.fill(shade, 4 * i, 4 * i + 3);
      const erased = bulge > 4 && u >= ideal - 1 && u < edge - 2;
      bitmap.fill(erased ? 6 : shade, 4 * i, 4 * i + 3);
      if (!erased) continue;
      owner.data[v * word.w + (mirror ? word.w - u - 1 : u)] = 1;
      changed[i] = 1;
    }
  }
  const field: ContourField = {
    page,
    block: b,
    readingBounds: word,
    owner,
    segmentation,
    changed,
    original: bitmap,
    result,
  };
  return { field, address, mask, bubbles: segmentation.detections };
}

it.each([false, true])(
  "continues a dark surround without flattening the bubble or copying the adjacent drawing (mirror %s)",
  (mirror) => {
    const { field, address } = inflatedHalo(mirror);
    const { result, original, changed } = field;
    const prior = Buffer.from(result),
      source = Buffer.from(original);
    expect(prior[4 * address(23, 19)]).toBeGreaterThan(235);
    finishDialogueContour(field);
    expect(result[4 * address(23, 19)]).toBeLessThan(26);
    expect(result[4 * address(30, 56)]).toBeLessThan(38);
    expect(result[4 * address(8, 19)]).toBeGreaterThan(240);
    let n = 0;
    for (let i = 0; i < changed.length; i++) {
      if (prior[4 * i] === result[4 * i]) continue;
      const x = i % field.page.width,
        y = Math.floor(i / field.page.width);
      if (
        x < word.x ||
        x >= word.x + word.w ||
        y < word.y ||
        y >= word.y + word.h ||
        !changed[i] ||
        result[4 * i + 3] !== 255
      )
        throw Error("Contour escaped the verified reading");
      n++;
    }
    expect(n).toBeGreaterThan(280);
    expect(source.equals(original)).toBe(true);
    const once = Buffer.from(result);
    finishDialogueContour(field);
    expect(once.equals(result)).toBe(true);
  },
);

it.each([
  "ordinary",
  "detached",
  "unconfirmed",
  "peer",
  "protected",
  "color",
  "bad tangent",
  "white exterior",
  "unregistered",
  "two balloons",
] as const)("rejects all silhouette replacement if %s", (kind) => {
  const { field, address, bubbles, mask } = inflatedHalo();
  const { result } = field,
    spot = address(23, 19);
  const peers: (typeof word)[] = [];
  switch (kind) {
    case "ordinary":
      field.readingBounds = undefined;
      break;
    case "unconfirmed":
      field.changed.fill(0);
      break;
    case "detached":
      field.owner.data.fill(0);
      break;
    case "peer":
      peers.push({ x: word.x + 20, y: word.y + 12, w: 15, h: 17 });
      break;
    case "protected":
      field.protectedMask = new Uint8Array(field.changed.length);
      field.protectedMask[spot] = 1;
      break;
    case "color":
      result[4 * spot] = 64;
      break;
    case "bad tangent":
      for (let v = -16; v < 17; v++)
        result.fill(255, 4 * address(-7, v), 4 * address(-7, v) + 3);
      break;
    case "white exterior":
      for (let v = 1; v < word.h; v++)
        result.fill(255, 4 * address(0, v), 4 * address(word.w + 4, v));
      break;
    case "unregistered":
      mask.fill(10);
      break;
    case "two balloons":
      bubbles.push({ ...bubbles[0] });
      break;
  }
  const prior = Buffer.from(result),
    before = Buffer.from(field.changed);
  expect(restoreSilhouette(field, word, bubbles, peers)).toBeUndefined();
  expect(prior.equals(result)).toBe(true);
  expect(before.equals(field.changed)).toBe(true);
});
