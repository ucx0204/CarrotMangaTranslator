import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { assert, expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { overhangingDialoguePaper } from "../src/main/inpainting/overhangingDialoguePaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

type Options = Parameters<typeof buildPatternPageMask>[0];
function joint(mirror = false, upsideDown = false) {
  const width = 420,
    height = 360;
  const X = (x: number) => (mirror ? width - x - 1 : x),
    Y = (y: number) => (upsideDown ? height - y - 1 : y);
  const rect = (x: number, y: number, w: number, h: number) => ({
    x: X(x + (mirror ? w - 1 : 0)),
    y: Y(y + (upsideDown ? h - 1 : 0)),
    w,
    h,
  });
  const word = rect(163, 92, 46, 86),
    next = rect(94, 169, 76, 88);
  const f = paperScene(word, 20),
    { page, b, bitmap, layout, segmentation, detect } = f;
  b.sourceText = "よいせ";
  const peer = {
    ...b,
    id: "peer",
    bbox: pixelsToBbox(next, width, height),
    sourceText: "こちらだね",
  };
  page.blocks.push(peer);
  const run = received(page);
  b.bubbleLayout = peer.bubbleLayout = layout;
  const at = (x: number, y: number) => width * Y(y) + X(x);
  const pen = (x: number, y: number, g: number) =>
    bitmap.fill(g, 4 * at(x, y), 4 * at(x, y) + 3);
  const owner = plane(rect(166, 144, 28, 37)),
    other = plane(rect(87, 162, 80, 107));
  const surface = detect("bubble", rect(64, 109, 161, 174), false),
    ink = detect("text", word, false);
  segmentation.detections[1].score = 0.316;
  detect("text", next);
  const region = rect(58, 171, 287, 130);
  const panel = makeFilledDetection("panel", 3, [
    region.x,
    region.y,
    region.x + region.w,
    region.y + region.h,
  ]);
  segmentation.detections.push(panel);
  const edge = (y: number) =>
    205 - 0.335 * (171 - y) - 0.01075 * (171 - y) ** 2;
  for (let y = 100; y < 225; y++)
    for (let x = 105; x <= 268; x++) {
      const cx = edge(y),
        dist = Math.abs(cx - x) / Math.hypot(1, 0.335 + 0.0215 * (171 - y));
      if (x < cx) surface[at(x, y)] = 10;
      if (y >= 171 && x >= cx) pen(x, y, y < 175 ? 4 : 165);
      if ((y <= 130 || y >= 171) && dist < 1.45)
        pen(x, y, Math.round(255 - 248 * Math.min(1, 1.45 - dist)));
    }
  const stroke = (x: number, y: number, w: number, h: number) => {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        pen(x + i, y + j, 14);
        ink[at(x + i, y + j)] = 10;
      }
  };
  stroke(180, 105, 5, 14);
  stroke(181, 129, 10, 5);
  stroke(186, 138, 11, 4);
  stroke(191, 146, 11, 3);
  stroke(194, 153, 10, 4);
  stroke(196, 162, 8, 4);
  pen(181, 125, 231);
  const ids = [b.id, peer.id];
  const o: Options = {
    page,
    width,
    height,
    bitmap,
    typographySegmentation: segmentation,
    mode: "flux-region",
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    measureQwenBrush: false,
    workflowDialogueRunId: run,
    blockIds: ids,
    bubbleLayoutConstraintBlockIds: ids,
    sourceEraseConstraintsByBlock: { [b.id]: owner, [peer.id]: other },
    sharedInpaintGroupIdsByBlock: { [b.id]: ["both"], [peer.id]: ["both"] },
  };
  return {
    ...f,
    at,
    pen,
    peer,
    ink,
    panel,
    owner,
    other,
    o,
    next,
    edge,
    rect,
    surface,
  };
}
it.each([
  [false, false, "ideogram"],
  [false, true, "qwen"],
  [true, true, "flux"],
  [true, false, "ideogram"],
] as const)(
  "matches the measured shoulder without moving its joint (horizontal mirror %s, vertical mirror %s, %s)",
  (mirror, upsideDown, model) => {
    const f = joint(mirror, upsideDown),
      { bitmap, o, b, word, width, at, edge } = f;
    o.conditionOnTypography = model !== "flux";
    o.measureIdeogramOutline = model === "ideogram";
    o.measureQwenBrush = model === "qwen";
    const source = Buffer.from(bitmap);
    const ctx = buildPatternPageMask(o),
      patch = ctx.measuredPaper?.find((m) => m.blockId === b.id)?.patch;
    assert.isDefined(patch);
    const result = Buffer.from(bitmap);
    pasteQwenPaperGradient(patch, result, width);
    expect(result[4 * at(182, 106)]).toBe(255);
    let changed = 0;
    for (let i = 0; i < result.length / 4; i++) {
      if (result[4 * i] === source[4 * i]) continue;
      changed++;
      const x = i % width,
        y = Math.floor(i / width);
      expect(
        x >= word.x &&
          x < word.x + word.w &&
          y >= word.y &&
          y < word.y + word.h,
      ).toBe(true);
      expect(ctx.pageMask[i]).toBe(1);
      expect(upsideDown ? y > f.height - 172 : y < 171).toBe(true);
    }
    expect(changed).toBeGreaterThan(250);
    for (let y = 130; y < 171; y++) {
      const pixels = [];
      for (let x = 163; x < 209; x++)
        if (result[4 * at(x, y)] < 150) pixels.push(x);
      expect(pixels.length).toBeGreaterThan(0);
      expect(pixels.length).toBeLessThanOrEqual(4);
      const center = (pixels[0] + pixels[pixels.length - 1]) / 2;
      expect(Math.abs(center - edge(y))).toBeLessThan(2.5);
    }
    expect(bitmap.equals(source)).toBe(true);
    const once = Buffer.from(result);
    pasteQwenPaperGradient(patch, result, width);
    expect(result.equals(once)).toBe(true);
  },
);
type Joint = ReturnType<typeof joint>;
it("does not touch art farther inside the frame than the sampled seam", () => {
  const f = joint();
  f.pen(202, 180, 115);
  f.paint(205, 182, 2, 2, 0);
  const repair = overhangingDialoguePaper(f.o, f.b);
  assert.isDefined(repair);
  const result = Buffer.from(f.bitmap);
  pasteQwenPaperGradient(repair, result, f.width);
  const start = f.at(0, 171) * 4;
  expect(result.subarray(start).equals(f.bitmap.subarray(start))).toBe(true);
});
const reasons: Record<string, (s: Joint) => void> = {
  "weak panel detection": (s) => (s.panel.score = 0.4),
  "missing glyph mask": (s) => delete s.segmentation.detections[1].mask,
  "caption at the page edge": (s) => (s.b.bbox = { ...s.b.bbox, x: 0 }),
  "peer-owned foreground across the join": (s) => {
    s.o.sourceEraseConstraintsByBlock = {
      [s.b.id]: s.owner,
      [s.peer.id]: plane(s.rect(171, 126, 5, 6)),
    };
  },
  "unrelated panel": (s) => (s.panel.box[0] = s.word.x + 10),
  "ambiguous panel": (s) => s.segmentation.detections.push({ ...s.panel }),
  "inset frame": (s) => s.pen(215, 172, 250),
  "thick border": (s) => s.paint(206, 168, 29, 9, 0),
  "a crossing rule": (s) => s.paint(180, 171, 65, 4, 0),
  "flat black art": (s) => s.paint(202, 175, 26, 19, 14),
  "a white foreground": (s) => s.paint(202, 175, 26, 17, 255),
  "hatched backdrop": (s) => s.pen(215, 181, 20),
  "intervening mark": (s) => s.pen(204, 180, 115),
  "a second pen": (s) => s.paint(204, 175, 1, 15, 0),
  "unpaired text": (s) =>
    (s.o.sharedInpaintGroupIdsByBlock = { [s.b.id]: ["only"] }),
  "stale source": (s) => (s.page.inpaintMaskPath = "previous.png"),
  "protected art": (s) => (s.o.hasProtectedMask = true),
  "unrelated detector": (s) => s.detect("text", s.rect(167, 146, 6, 9)),
  "unselected peer": (s) => (s.peer.inpaintExcluded = true),
  "broad peer": (s) =>
    (s.peer.bbox = pixelsToBbox(s.rect(101, 160, 88, 70), s.width, s.height)),
  "gapped body": (s) => s.paint(110, 114, 68, 18, 255),
  "low contrast": (s) => s.paint(177, 120, 16, 5, 226),
  "no supporting balloon": (s) => s.surface.fill(-10),
  "other art": (s) => s.pen(181, 125, 183),
  "mixed stock": (s) => (s.bitmap[4 * s.at(183, 108)] = 226),
  "a gap shorter than one glyph": (s) => (s.b.sourceFontFacePx = 50),
};
it.each(Object.keys(reasons))("rejects an uncertain joint with %s", (name) => {
  const f = joint();
  reasons[name](f);
  const before = Buffer.from(f.bitmap);
  expect(!!overhangingDialoguePaper(f.o, f.b)).toBe(false);
  expect(before.equals(f.bitmap)).toBe(true);
});
