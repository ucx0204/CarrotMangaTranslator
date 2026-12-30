import { expect, it, vi } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { completePaperOwners } from "../src/main/inpainting/qwenPaperOwnership";
import {
  clippedDialogueColumn,
  probeCaptionRules,
  verifiedColumnPaper,
} from "../src/main/inpainting/framedDialoguePaper";
import { screenedCaptionCorner } from "../src/main/inpainting/screenedCaptionCorner";
import { sharedPrintMargin } from "../src/main/inpainting/crossingDialogueInk";
import { restoreCaptionOpacity } from "../src/main/inpainting/ideogramCaptionOpacity";

it("joins detached crossing print without moving the selected owner or a frame rule", () => {
  const word = { x: 120, y: 70, w: 80, h: 136 };
  const {
    b,
    layout,
    page,
    paint,
    bitmap,
    selection,
    detect,
    segmentation,
    width,
  } = paperScene(word);
  b.bubbleLayout = layout;
  const owner = plane({ x: 160, y: 44, w: 128, h: 196 });
  const logits = detect("text", word, false);
  for (const x of [130, 168])
    for (const y of [86, 112, 138, 164]) {
      paint(x, y, 15, 14, 15);
      for (let i = y; i < y + 14; i++)
        logits.fill(10, i * width + x, i * width + x + 15);
    }
  paint(154, 0, 2, 320, 0);
  const original = Buffer.from(bitmap);
  const patch = {
    blockId: b.id,
    bubbleLayout: layout,
    sourceEraseConstraint: owner,
    sharedInpaintGroupIds: ["related"],
  };
  const measure = (ids: string[]) =>
    completePaperOwners(
      page,
      [patch],
      bitmap,
      new AbortController().signal,
      ids,
      segmentation,
    )[0];
  expect(measure([])).toBe(patch);
  b.inpaintExcluded = true;
  const excluded = measure([b.id]);
  expect(excluded.sourceEraseConstraint?.outlinedReading).toBeUndefined();
  b.inpaintExcluded = false;
  const marked = measure([b.id]).sourceEraseConstraint;
  expect(marked?.outlinedReading).toBeDefined();
  if (!marked?.outlinedReading) throw Error("Missing crossing print");
  expect(readWindowMaskPixel(marked.outlinedReading, 134, 90)).toBe(1);
  expect(readWindowMaskPixel(marked.outlinedReading, 154, 90)).toBe(0);
  const options = {
    ...selection,
    mode: "flux-region" as const,
    sourceEraseConstraintsByBlock: { [b.id]: marked },
  };
  const first = buildPatternPageMask(options);
  const repeat = buildPatternPageMask(options);
  expect(Buffer.from(first.pageMask).equals(repeat.pageMask)).toBe(true);
  expect(bitmap.equals(original)).toBe(true);
  expect(owner.bounds.x).toBe(160);
  b.bubbleLayout = { ...layout, origin: "manual" };
  expect(measure([b.id])).toBe(patch);
});

it("reclaims a shared margin only from an empty second owner, on a uniquely attributed stroke", () => {
  const word = { x: 84, y: 110, w: 86, h: 134 },
    other = { x: 160, y: 46, w: 92, h: 100 };
  const { page, bitmap, b, detect, segmentation } = paperScene(word);
  const owner = plane(word),
    peer = plane(other, 0);
  const info = {
    page,
    bitmap,
    word,
    owner,
    reading: b.sourceText,
    peers: [other],
  };
  detect("text", word);
  detect("text", { ...other, x: other.x + 6, w: other.w - 6 });
  const allow = sharedPrintMargin(segmentation, info, new Map([[other, peer]]));
  expect(allow?.(other, 160, 134)).toBe(true);
  expect(allow?.(other, 163, 134)).toBe(false);
  peer.data.fill(1);
  expect(allow?.(other, 160, 134)).toBe(false);
  expect(sharedPrintMargin(segmentation, info, new Map())).toBeUndefined();
});

it("uses a narrower paper probe only when both rails and all registered text agree", () => {
  const word = { x: 120, y: 66, w: 90, h: 150 };
  const { selection, paint, b, layout, detect } = paperScene(word);
  const owner = plane({ ...word, x: 126, w: 78 });
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  b.bubbleLayout = layout;
  detect("text", { ...word, x: 128, w: 74 });
  paint(122, 66, 1, 150, 7);
  const patch = {
    ...owner,
    pixels: new Uint8Array(3 * owner.data.length).fill(255),
  };
  const probe = vi.fn(() => patch);
  const read = () => probeCaptionRules(selection, b, word, undefined, probe);
  expect(read()).toBeUndefined();
  paint(207, 66, 1, 150, 9);
  expect(read()).toBe(patch);
  expect(probe).toHaveBeenCalledWith(owner.bounds);
  b.bubbleLayout = { ...layout, origin: "manual" };
  expect(read()).toBeUndefined();
});

it("requires repeated stems, no neighbouring reading and white source paper for a clipped column", () => {
  const word = { x: 120, y: 66, w: 90, h: 150 };
  const { selection, page, bitmap, b, detect, paint, segmentation } =
    paperScene(word);
  const info = {
    page,
    bitmap,
    word,
    reading: b.sourceText,
    peers: [],
    owner: plane(word),
  };
  detect("text", { x: 126, y: 70, w: 78, h: 134 });
  const probe = () => clippedDialogueColumn(info, b, segmentation);
  paint(207, 89, 9, 7, 0);
  expect(probe()).toBeUndefined();
  for (const y of [113, 137, 161]) paint(207, y, 9, 7, 0);
  const column = probe();
  expect(column).toEqual({ ...word, w: 106 });
  if (!column) throw Error("Expected the full column");
  const patch = {
    ...plane(column, 0),
    pixels: new Uint8Array(3 * column.w * column.h).fill(255),
  };
  for (let y = 0; y < column.h; y++)
    patch.data.fill(1, y * column.w + 86, y * column.w + 98);
  expect(verifiedColumnPaper(selection, column, patch)).toBe(true);
  paint(120, 110, 60, 50, 182);
  expect(verifiedColumnPaper(selection, column, patch)).toBe(false);
  expect(
    clippedDialogueColumn(
      { ...info, peers: [{ x: 212, y: 109, w: 30, h: 60 }] },
      b,
      segmentation,
    ),
  ).toBeUndefined();
});

it("extends a clipped column only while the complete column is verified plain paper", () => {
  const word = { x: 120, y: 66, w: 90, h: 150 };
  const { b, bitmap, detect, layout, page, paint, segmentation, width } =
    paperScene(word);
  b.bubbleLayout = layout;
  detect("text", { x: 126, y: 70, w: 78, h: 134 });
  const owner = plane(word);
  const patch = {
    blockId: b.id,
    bubbleLayout: layout,
    sourceEraseConstraint: owner,
    sharedInpaintGroupIds: ["shared"],
  };
  for (const y of [89, 113, 137, 161]) {
    paint(207, y, 9, 7, 0);
    paint(156, y, 10, 9, 12);
    paint(182, y, 10, 9, 18);
  }
  const measure = () =>
    completePaperOwners(
      page,
      [patch],
      bitmap,
      new AbortController().signal,
      [b.id],
      segmentation,
    )[0];
  const expanded = measure().sourceEraseConstraint;
  if (!expanded) throw Error("Missing paper owner");
  expect(expanded.clippedReading).toEqual({ ...word, w: 106 });
  expect(readWindowMaskPixel(expanded, 215, 91)).toBe(1);
  expect(readWindowMaskPixel(expanded, 215, 79)).toBe(0);
  expect(readWindowMaskPixel(owner, 215, 91)).toBe(0);
  const enclosing = plane({ ...word, w: 106 });
  patch.sourceEraseConstraint = enclosing;
  const covered = measure().sourceEraseConstraint;
  expect(covered?.clippedReading).toEqual(enclosing.bounds);
  expect(covered?.data).toBe(enclosing.data);
  patch.sourceEraseConstraint = owner;
  const sample = 4 * (110 * width + 122);
  bitmap[sample] = 170;
  expect(measure()).toBe(patch);
  bitmap[sample] = 255;
  paint(210, 0, 1, 320, 0);
  expect(measure()).toBe(patch);
});

it("recovers the antialiased edge within the OCR region without replacing empty paper", () => {
  const word = { x: 120, y: 66, w: 90, h: 150 };
  const { b, page, layout, bitmap, paint } = paperScene(word);
  for (const y of [80, 107, 134, 161]) {
    paint(140, y, 13, 13, 8);
    paint(186, y, 11, 13, 10);
    paint(197, y, 2, 13, 205);
  }
  const owner = plane({ ...word, w: 77 });
  const [patch] = completePaperOwners(
    page,
    [{ blockId: b.id, bubbleLayout: layout, sourceEraseConstraint: owner }],
    bitmap,
    new AbortController().signal,
    [b.id],
  );
  const completed = patch.sourceEraseConstraint;
  if (!completed) throw Error("Missing paper owner");
  expect(completed.clippedReading).toBeUndefined();
  expect(readWindowMaskPixel(owner, 198, 86)).toBe(0);
  expect(readWindowMaskPixel(completed, 198, 86)).toBe(1);
  expect(readWindowMaskPixel(completed, 198, 100)).toBe(0);
});

function captionScenario(mirror: boolean, flat = false) {
  const bounds = { x: 70, y: 104, w: 140, h: 154 };
  const scene = paperScene(bounds);
  const { bitmap, width, height, detect, page } = scene;
  const dx = (x: number) => (mirror ? width - 1 - x : x);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const caption = x >= 118 && y <= 198;
      const line = x === 86 || (caption && (x === 118 || y === 198));
      const screen = flat ? 165 : (x + y) % 6 < 3 ? 127 : 205;
      const c = line ? 12 : x < 86 || caption ? 255 : screen;
      const p = 4 * (y * width + dx(x));
      bitmap.fill(c, p, p + 3);
    }
  detect("bubble", {
    x: mirror ? width - 1 - 327 : 118,
    y: 12,
    w: 209,
    h: 186,
  });
  const box = mirror ? { ...bounds, x: width - bounds.x - bounds.w } : bounds;
  const edge = plane(box, 0);
  for (let y = 16; y < 130; y++)
    for (let x = 26; x < 105; x++)
      edge.data[y * bounds.w + (mirror ? bounds.w - 1 - x : x)] = 1;
  const read = {
    word: box,
    page,
    bitmap,
    peers: [],
    reading: scene.b.sourceText,
    owner: plane(box),
  };
  return { scene, read, edge, dx };
}

it("registers just the printed outer pixel of a shared caption corner and honours its neighbour's current ownership", () => {
  const { scene } = captionScenario(false);
  const {
    page,
    b,
    layout,
    width,
    height,
    bitmap,
    paint,
    detect,
    segmentation,
  } = scene;
  const word = { x: 84, y: 118, w: 112, h: 126 };
  const other = { x: 193, y: 155, w: 84, h: 95 };
  b.bbox = pixelsToBbox(word, width, height);
  b.bubbleLayout = layout;
  const peer = { ...b, id: "second", bbox: pixelsToBbox(other, width, height) };
  page.blocks.push(peer);
  const owner = plane({ ...word, x: 134, w: 59 });
  const margin = plane(other, 0);
  const patch = {
    blockId: b.id,
    bubbleLayout: layout,
    sourceEraseConstraint: owner,
    sharedInpaintGroupIds: ["caption"],
  };
  const neighbour = {
    ...patch,
    blockId: peer.id,
    sourceEraseConstraint: margin,
  };
  for (let i = 0; i < bitmap.length; i += 4) {
    if (bitmap[i] === 127) bitmap.fill(141, i, i + 3);
    else if (bitmap[i] === 205) bitmap.fill(218, i, i + 3);
  }
  for (const x of [94, 138, 178]) {
    for (const y of [128, 158, 178, 212]) paint(x, y, 14, 13, 10);
  }
  detect("text", word);
  detect("text", { ...other, x: 199, w: 78 });
  const active = (ids = [b.id, peer.id]) =>
    completePaperOwners(
      page,
      [patch, neighbour],
      bitmap,
      new AbortController().signal,
      ids,
      segmentation,
    )[0].sourceEraseConstraint;
  const read = (ids?: string[]) => {
    const result = active(ids)?.captionPaper;
    if (!result) throw new Error("Missing screened corner");
    expect(readWindowMaskPixel(result, 191, 160)).toBe(1);
    expect(readWindowMaskPixel(result, 196, 160)).toBe(0);
    return readWindowMaskPixel(result, 193, 160);
  };
  expect(read()).toBe(1);
  expect(read([b.id])).toBe(0);
  neighbour.sharedInpaintGroupIds = ["unrelated"];
  expect(read()).toBe(0);
  neighbour.sharedInpaintGroupIds = ["caption"];
  margin.data.fill(1);
  expect(read()).toBe(0);
  page.inpaintedImagePath = "prior.png";
  expect(active()?.captionPaper).toBeUndefined();
  expect(active()?.outlinedReading).toBeDefined();
});
it.each([false, true])(
  "keeps the two frame rules and phase of the original screen (mirror=%s)",
  (mirror) => {
    const { scene, read, edge, dx } = captionScenario(mirror);
    const patch = screenedCaptionCorner(read, scene.segmentation, edge);
    expect(patch).toBeDefined();
    if (!patch) throw Error("Missing screen patch");
    for (const [x, y] of [
      [118, 145],
      [152, 198],
      [141, 148],
      [125, 218],
      [109, 135],
    ]) {
      const at = (y - edge.bounds.y) * edge.bounds.w + dx(x) - edge.bounds.x;
      expect(patch.data[at]).toBe(1);
      expect(patch.pixels[3 * at]).toBe(
        scene.bitmap[4 * (y * scene.width + dx(x))],
      );
    }
    const blank = captionScenario(mirror, true);
    expect(
      screenedCaptionCorner(blank.read, blank.scene.segmentation, blank.edge),
    ).toBeUndefined();
  },
);

type Screen =
  | "shift"
  | "unchanged"
  | "flat"
  | "frame"
  | "faint"
  | "uniform"
  | "partial"
  | "colour"
  | "corrected"
  | "darker"
  | "sparse";
function shiftedScreen(kind: Screen) {
  const width = 264,
    height = 240,
    inkBounds = { x: 24, y: 24, w: 216, h: 192 };
  const stencil = new Uint8Array(width * height);
  const original = Buffer.alloc(stencil.length * 4, 255),
    decoded = Buffer.from(original);
  function shade(x: number, y: number) {
    const light = kind !== "uniform" && y < 120;
    const high = kind === "darker" ? 6 : 76;
    if (kind === "flat") return 86;
    if (light) return (x + y) % 4 === 0 ? high : 255;
    return (x + y) % 2 === 0 ? high : 218;
  }
  const density = (x: number) => (kind === "partial" && x > 132 ? 0.86 : 0.38);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        k = i * 4,
        d = shade(x, y),
        gain = density(x);
      const source = Math.round(255 - gain * (255 - shade(x + 1, y)));
      const visible = kind === "unchanged" ? source : d;
      const marked =
        x >= 24 &&
        x < 240 &&
        y >= 24 &&
        y < 216 &&
        (kind === "frame" || x % 12 < 6);
      stencil[i] = Number(marked && (kind !== "sparse" || y < 72));
      const dark = stencil[i] && kind !== "faint" && x % 3 === 0;
      decoded.fill(visible, k, k + 3);
      original.fill(dark ? 8 : source, k, k + 3);
    }
  if (kind === "colour") original[4 * width * 17 + 4 * 17] = 16;
  const pixels = Buffer.from(decoded);
  if (kind === "corrected")
    for (let i = 0; i < pixels.length; i += 4) pixels.fill(212, i, i + 3);
  const previous = Buffer.from(pixels);
  const run = () =>
    restoreCaptionOpacity(
      { width, height, original, stencil, inkBounds },
      decoded,
      pixels,
    );
  return { stencil, original, decoded, pixels, previous, run };
}
it.each(["shift", "darker"] as const)(
  "recovers the measured contrast from a shifted dot screen (%s)",
  (kind) => {
    const { stencil, decoded, pixels, previous, run } = shiftedScreen(kind);
    run();
    let changed = 0,
      escaped = 0,
      peak = 0;
    for (let i = 0; i < stencil.length; i++) {
      const j = i * 4;
      if (!stencil[i]) {
        escaped += Number(previous.readUInt32LE(j) !== pixels.readUInt32LE(j));
        continue;
      }
      const target = Math.round(255 - 0.38 * (255 - decoded[j]));
      if (previous[j] !== pixels[j]) changed++;
      for (let c = 0; c < 3; c++)
        peak = Math.max(peak, Math.abs(pixels[j + c] - target));
      escaped += Number(pixels[j + 3] !== 255);
    }
    expect(changed).toBeGreaterThan(8000);
    expect(peak).toBeLessThanOrEqual(2);
    expect(escaped).toBe(0);
    const first = Buffer.from(pixels);
    run();
    expect(pixels.equals(first)).toBe(true);
  },
);
it.each([
  "unchanged",
  "flat",
  "frame",
  "faint",
  "uniform",
  "partial",
  "colour",
  "corrected",
  "sparse",
] as const)("does not infer a screen transmission on %s artwork", (kind) => {
  const { pixels, previous, run } = shiftedScreen(kind);
  run();
  expect(pixels.equals(previous)).toBe(true);
});

it.each([true, false])(
  "reapplies a translucent caption only with matching exposed paper on both banks (same=%s)",
  (same) => {
    const width = 230,
      height = 180,
      inkBounds = { x: 42, y: 35, w: 145, h: 106 };
    const stencil = new Uint8Array(width * height);
    const decoded = Buffer.alloc(4 * stencil.length, 255),
      original = Buffer.from(decoded);
    for (let i = 0; i < stencil.length; i++) {
      const x = i % width,
        y = Math.floor(i / width);
      const shade = [0, 110, 250][(x + y) % 3],
        alpha = same || x < 115 ? 155 : 60;
      const paper = Math.round(shade + ((255 - shade) * alpha) / 255);
      stencil[i] = Number(x >= 42 && x < 187 && y >= 35 && y < 141);
      decoded.fill(shade, i * 4, i * 4 + 3);
      original.fill(stencil[i] && x % 6 === 0 ? 0 : paper, i * 4, i * 4 + 3);
    }
    const pixels = Buffer.from(decoded);
    restoreCaptionOpacity(
      { original, stencil, inkBounds, width, height },
      decoded,
      pixels,
    );
    expect(pixels[4 * (60 * width + 60)]).toBe(same ? 155 : 0);
    expect(pixels[4 * (33 * width + 60)]).toBe(0);
    expect(pixels[4 * (60 * width + 60) + 3]).toBe(255);
  },
);
