import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import {
  createEmptyPatternMaskContext,
  repairCaptionPaper,
} from "../src/main/inpainting/patternMaskContext";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { restorePatternLines } from "../src/main/inpainting/dialoguePatternLines";
import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";

const width = 396,
  height = 308;
const at = (x: number, y: number) => y * width + x;
const mask = (x: number, y: number, w: number, h: number) => ({
  bounds: { x, y, w, h },
  data: new Uint8Array(w * h).fill(1),
});
function shade(data: Buffer, x: number, y: number, v: number) {
  const p = 4 * at(x, y);
  data.fill(v, p, p + 3);
}
type Example =
  | "slants"
  | "absent"
  | "dots"
  | "grid"
  | "parallel"
  | "white"
  | "bars"
  | "dashes"
  | "irregular";
type Draw = (x: number, y: number, g?: number) => void;

function backdrop(draw: Draw, kind: Example) {
  if (kind === "grid") {
    for (let x = 8; x < 224; x++)
      for (let y = 25; y < 279; y++)
        if (x % 12 === 0 || y % 12 === 0) draw(x, y);
    return;
  }
  if (kind === "dots") {
    for (let x = 16; x < 221; x += 6)
      for (let y = 39; y < 279; y += 6) {
        draw(x, y);
        draw(x + 1, y);
        draw(x, y + 1);
        draw(x + 1, y + 1);
      }
    return;
  }
  if (kind === "bars") {
    const stamp = (x: number, y: number) => {
      for (let v = 0; v < 40; v++) {
        if (v >= 29 && v <= 34) continue;
        for (let u = 0; u < 5; u++) draw(x + u + ((40 - v) >> 1), y + v);
      }
    };
    for (let x = 53; x < 198; x += 18)
      for (let y = 55; y <= 210; y += 47) stamp(x, y);
    return;
  }
  const line = (x: number, y: number, n: number, dy: number) => {
    for (let j = 0; j < n; j++)
      draw(x + j, y + j * dy, kind === "white" ? 244 : 24);
  };
  if (kind === "parallel") {
    for (let y = 54; y < 218; y += 33) line(35, y, 48, 1);
    return;
  }
  line(35, 60, 53, 1);
  line(40, 178, 47, -1);
  line(34, 182, 50, 1);
  line(140, 93, 48, -1);
  line(130, 110, 55, 1);
  line(139, 232, 43, -1);
  if (kind === "dashes") line(66, 80, 5, 1);
}

// Two independent prints interrupted by different glyphs. The original
// artwork is generated first so every changed pixel has an exact answer.
function sample(kind: Example = "slants", flip = false) {
  const source = Buffer.alloc(width * height * 4, 255),
    changed = new Uint8Array(width * height);
  const x = (u: number) => (flip ? width - 1 - u : u);
  backdrop((u, v, g = 24) => {
    shade(source, x(u), v, g);
    if (kind !== "absent")
      shade(source, x(u + 144), kind === "irregular" ? v + (v % 5) : v, g);
  }, kind);
  const paper = Buffer.from(source);
  for (let y = 76; y < 239; y++)
    for (let u = 74; u < 148; u++) {
      const col = (u - 74) % 27,
        row = (y - 76) % 36;
      const mark = col >= 3 && col < 12 && (row < 21 || row >= 26);
      shade(source, x(u), y, mark ? 17 : 255);
    }
  const result = Buffer.from(source);
  const boundary = mask(flip ? width - 163 : 62, 54, 101, 198);
  const selected = mask(flip ? width - 148 : 74, 76, 74, 163);
  for (let v = 54; v < 252; v++)
    for (let u = 62; u < 163; u++) {
      shade(result, x(u), v, 255);
      changed[at(x(u), v)] = 1;
    }
  const image = {
    source,
    width,
    height,
    result,
    em: 34,
    changed,
    boundary,
    selected,
    clear: () => true,
  };
  return { image, paper };
}
it.each([false, true])(
  "uses only the repeated pen across the hidden portion, mirror=%s",
  (flip) => {
    const { image, paper } = sample("dashes", flip);
    const { source, result, changed } = image,
      prior = Buffer.from(source),
      mask = changed.slice();
    restorePatternLines(image);
    expect(result.equals(paper)).toBe(true);
    expect(source.equals(prior)).toBe(true);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] && changed[i]) throw Error("enlarged the approved region");
      if (
        !changed[i] &&
        result.readUInt32LE(i * 4) !== source.readUInt32LE(i * 4)
      )
        throw Error("unrecorded change");
    }
    const once = changed.slice();
    restorePatternLines(image);
    expect(result.equals(paper)).toBe(true);
    expect(changed).toEqual(once);
  },
);

it.each([
  "absent",
  "dots",
  "grid",
  "parallel",
  "white",
  "bars",
  "irregular",
] as const)("rejects %s as a source of hidden line art", (kind) => {
  const { image } = sample(kind);
  const original = Buffer.from(image.result),
    mask = image.changed.slice();
  restorePatternLines(image);
  expect(image.result.equals(original)).toBe(true);
  expect(image.changed).toEqual(mask);
});

it.each(["colored", "alpha", "mixed", "art", "base", "no-match"] as const)(
  "does not partially overwrite %s pixels",
  (kind) => {
    const { image } = sample();
    if (kind === "colored") image.source[4 * at(63, 88)] = 163;
    if (kind === "alpha") image.source[4 * at(63, 88) + 3] = 241;
    if (kind === "mixed") image.result[4 * at(65, 90)] = 150;
    if (kind === "art") shade(image.result, 65, 90, 96);
    if (kind === "base") image.result.set(image.source);
    if (kind === "no-match") image.clear = () => false;
    const prior = Buffer.from(image.result);
    restorePatternLines(image);
    expect(image.result.equals(prior)).toBe(true);
  },
);
it("keeps already protected pixels out of restored lines", () => {
  const { image } = sample();
  const i = at(65, 90);
  image.changed[i] = 0;
  restorePatternLines(image);
  expect(image.result[4 * i]).toBe(255);
  expect(image.changed[i]).toBe(0);
  expect(image.result[4 * at(66, 91)]).toBe(24);
});

it("does not choose between two equally well registered line sets", () => {
  const { image } = sample();
  backdrop((x, y, tone = 24) => {
    for (const b of [image.source, image.result]) shade(b, x + 152, y, tone);
  }, "slants");
  const before = Buffer.from(image.result);
  restorePatternLines(image);
  expect(image.result.equals(before)).toBe(true);
});

it.each([24, 154])(
  "leaves a detached mark of tone %i erased if the other print lacks it",
  (tone) => {
    const { image, paper } = sample();
    for (let i = 0; i < 5; i++) shade(image.source, 66 + i, 80 + i, tone);
    restorePatternLines(image);
    expect(image.result.equals(paper)).toBe(true);
  },
);

function fixture() {
  const { image, paper } = sample();
  const { source, selected, boundary, changed } = image;
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "ordinary";
  block.sourceDirection = "vertical";
  block.sourceText = "あのひと!!";
  block.sourceFontFacePx = 34;
  block.bbox = pixelsToBbox(selected.bounds, width, height);
  block.workflowOrigin = {
    initialFontSize: 22,
    geometryKey: workflowRegionKey(page, block),
  };
  const text = makeFilledDetection("text", 0, [74, 76, 148, 239]);
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [text, makeFilledDetection("panel", 3, [2, 2, 392, 306])],
  };
  const ctx = createEmptyPatternMaskContext(width, height);
  Object.assign(ctx, {
    pageMask: changed,
    usesKoharuTypographyComposite: true,
    inpaintWindows: [boundary.bounds],
    inpaintWindowMasks: [selected],
    inpaintCompositeMasks: [boundary],
    inpaintCompositeFeatherPx: [0],
    inpaintWindowConstraints: [boundary],
    inpaintWindowGroupIds: [["qwen-printed-art"]],
    inpaintSpeechBubbleWindows: [false],
    validationBlockIds: [block.id],
    validationWindowMasks: [boundary],
    blocksErased: 1,
  });
  automaticQwenPaper({ page, bitmap: source, width, height });
  const engine: InpaintingEngine = {
    model: "ideogram-4.6-q4",
    backend: "cpu",
    runtimePath: "",
    runRootDir: "",
    async inpaint(bitmap) {
      bitmap.set(image.result);
    },
    async dispose() {},
  };
  const input = {
    width,
    height,
    engine,
    bitmap: Buffer.from(source),
    page,
    maskContext: ctx,
    sourceImagePath: page.imagePath,
    inputImagePath: page.imagePath,
    toneReference: { source, page },
    typographySegmentation: seg,
  };
  return { image, ctx, seg, block, text, input, paper, page };
}
it("uses the original page, the active text and the model's changed region in the production engine", async () => {
  const { input, paper } = fixture();
  await runPatternInpaintingEngine(input);
  expect(input.bitmap.equals(paper)).toBe(true);
});
it.each([
  "wrong-group",
  "word",
  "owner",
  "other-owner",
  "detector",
  "speech",
  "manual",
  "validation",
  "feather",
  "flux",
  "prior",
  "run",
  "peer",
  "screened",
  "protected",
  "existing-image",
  "existing-mask",
  "oversize",
  "no-margin",
  "contextual",
] as const)("leaves the prior caption unchanged with %s evidence", (kind) => {
  const { image, ctx, seg, block, text, input, page } = fixture();
  if (kind === "wrong-group")
    ctx.inpaintWindowGroupIds[0] = ["qwen-illustrated-caption"];
  if (kind === "word") block.sourceText = "";
  if (kind === "owner") ctx.inpaintWindowConstraints[0] = null;
  if (kind === "other-owner")
    ctx.inpaintWindowConstraints[0] = { ...image.boundary };
  if (kind === "detector") text.score = 0.2;
  if (kind === "speech") ctx.inpaintSpeechBubbleWindows[0] = true;
  if (kind === "manual") block.fontSizeIntent = "manual";
  if (kind === "validation") block.sourceFontFacePx = 102;
  if (kind === "feather") ctx.inpaintCompositeFeatherPx[0] = 3;
  if (kind === "prior") page.maskProvenance = "retouch-updated";
  pageState(kind, { page, ctx, image });
  if (kind === "peer")
    seg.detections.push(
      makeFilledDetection("onomatopoeia", 1, [74, 89, 110, 150]),
    );
  if (kind === "screened")
    seg.detections.push(makeFilledDetection("text", 0, [210, 89, 252, 137]));
  const original = Buffer.from(image.result);
  repairCaptionPaper(
    {
      ...input,
      bitmap: image.result,
      typographySegmentation:
        kind === "contextual"
          ? { ...seg, contextualText: new Map([[block.id, image.selected]]) }
          : seg,
      protectedMask: kind === "protected" ? image.changed : undefined,
      blockIds: kind === "run" ? [block.id] : undefined,
    },
    page,
    image.source,
    kind === "flux" ? "flux-klein" : "ideogram-4.6-q4",
  );
  expect(image.result.equals(original)).toBe(true);
});

function pageState(
  kind: string,
  {
    page,
    ctx,
    image,
  }: Pick<ReturnType<typeof fixture>, "page" | "ctx" | "image">,
) {
  if (kind === "existing-image") page.inpaintedImagePath = "retouched.png";
  if (kind === "existing-mask") page.inpaintMaskPath = "selected.png";
  if (kind === "oversize") {
    const full = mask(0, 0, width, height);
    ctx.inpaintWindowConstraints[0] = full;
    ctx.inpaintCompositeMasks[0] = full;
    ctx.inpaintWindows[0] = full.bounds;
  }
  if (kind === "no-margin") {
    image.boundary.data[0] = 0;
    for (let y = 54; y < 252; y++)
      for (let x = 62; x < 163; x++) {
        if (x >= 74 && x < 148 && y >= 76 && y < 239) continue;
        const i = at(x, y);
        image.changed[i] = 0;
        image.result.writeUInt32LE(image.source.readUInt32LE(4 * i), 4 * i);
      }
  }
}
