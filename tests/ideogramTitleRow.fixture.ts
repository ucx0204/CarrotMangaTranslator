import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { pixelsToBbox } from "../src/shared/geometry";
import type { TranslationBlock as Block } from "../src/shared/textTypes";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import type { PixelRect } from "../src/main/inpainting/maskGeometry";
import { verifiedSoundPeer } from "../src/main/inpainting/patternBlockEligibility";
import type { CoverChecks } from "../src/main/inpainting/ideogramTitleTypes";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
export const width = 680,
  height = 620,
  n = width * height;
export const at = (x: number, y: number) => y * width + x;
export const box = (x: number, y: number, w: number, h: number) =>
  pixelsToBbox({ x, y, w, h }, width, height);
const background = [144, 136, 139, 255],
  white = [251, 250, 249, 255],
  light = [171, 105, 246, 255];
export const dark = [90, 24, 205, 255];
export const frames = [
  { x: 132, y: 62, w: 400, h: 192 },
  { x: 80, y: 322, w: 480, h: 194 },
];
export function fixture(which = 0) {
  const page = makePage();
  Object.assign(page, { width, height });
  const make = (
    id: string,
    sourceText: string,
    bbox: Block["bbox"],
  ): Block => ({
    ...page.blocks[0],
    id,
    bbox,
    sourceText,
    textRole: "sound",
    rotationDeg: 0,
  });
  const a = make("a", "山川", box(132, 62, 400, 192)),
    b = make("b", "旅日記", box(80, 322, 480, 194));
  const parent = make("ocr", "山川の旅日記", box(56, 53, 552, 472)),
    side = make("note", "旅日記発売中", box(5, 230, 40, 96));
  const ordinary = [parent, side];
  const title = makeFilledDetection("text", 0, [56, 53, 608, 525]);
  const bubble = makeFilledDetection("bubble", 1, [1, 222, 47, 332]);
  const bits = new Float32Array(n).fill(-1);
  title.mask = { width, height, logits: bits };
  parent.confidence = title.score;
  side.confidence = 0.79;
  const seal = () => {
    for (const text of ordinary) {
      text.textRole = "ordinary";
      text.textDisplayMode = "translation-only";
      text.translatedText = "";
      text.workflowOrigin = {
        geometryKey: workflowRegionKey(page, text),
        initialFontSize: text.fontSizePx,
        initialFontStyle: { textColor: text.textColor },
      };
    }
    const saved = { ...page, blocks: ordinary };
    const first = workflowStageKey({ ...saved, blocks: [] }, "detect");
    const blank = workflowStageKey(
      { ...saved, blocks: ordinary.map((b) => ({ ...b, sourceText: "" })) },
      "ocr",
    );
    page.pageWorkflow = {
      stages: ["detect", "ocr"],
      findings: [],
      runId: "scan",
      planKey: "ocr",
      steps: {
        detect: {
          status: "completed",
          inputKey: first,
          outputKey: workflowStageKey(saved, "detect"),
        },
        ocr: {
          status: "completed",
          inputKey: blank,
          outputKey: workflowStageKey(saved, "ocr"),
        },
      },
    };
  };
  seal();
  const sounds = [a, b];
  const review: NonNullable<typeof page.soundEffectReview> = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: sounds.map((t) => ({
      id: t.id,
      bbox: { ...t.bbox },
      detectorConfidence: 1,
      createdAt: page.createdAt,
    })),
    resolvedRegions: sounds.map((t) => ({
      regionId: t.id,
      blockId: t.id,
      resolvedAt: page.updatedAt,
    })),
  };
  page.soundEffectReview = review;
  page.blocks = [...ordinary, ...sounds];
  const bitmap = Buffer.alloc(4 * n, Buffer.from(background));
  function fill(
    x: number,
    y: number,
    w: number,
    h: number,
    color: number[],
    detected = false,
  ) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const k = at(i, j);
        bitmap.set(color, 4 * k);
        if (detected) bits[k] = 1;
      }
  }
  frames.forEach((r, i) => paint(r, sounds[i].sourceText.length, fill));
  fill(100, 276, 436, 15, [40, 42, 44, 255], true);
  const selection = sounds[which];
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [title, bubble],
  };
  const options: Parameters<typeof buildPatternPageMask>[0] = {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region",
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    blockId: selection.id,
    typographySegmentation: seg,
  };
  const proof = () => {
    const mask = {
      bounds: frames[which],
      data: new Uint8Array(frames[which].w * frames[which].h).fill(1),
    };
    const plan = {
      modelMask: mask,
      compositeMask: mask,
      usesTypographySegmentation: false,
    };
    const context: CoverChecks = {};
    const reserve = verifiedSoundPeer(options, selection, plan, context);
    return { context, reserve, plan, mask };
  };
  return {
    selection,
    options,
    page,
    bitmap,
    bits,
    fill,
    review,
    seg,
    a,
    b,
    title,
    parent,
    side,
    seal,
    proof,
  };
}
function paint(
  r: PixelRect,
  count: number,
  fill: (
    x: number,
    y: number,
    w: number,
    h: number,
    c: number[],
    mark?: boolean,
  ) => void,
) {
  const pitch = r.w / count;
  for (let x = r.x; x < r.x + r.w; x += pitch) {
    fill(x + 9, r.y + 22, pitch - 18, 148, white);
    fill(x + 21, r.y + 34, pitch - 42, 124, x === r.x ? dark : light, true);
  }
  for (let j = 0; j < 6; j++) {
    fill(r.x + 111 + j * 18, r.y + 6, 18, 22, white);
    fill(r.x + 114 + j * 18, r.y + 10, 11, 12, dark);
  }
  fill(r.x + r.w - 2, r.y + 66, 12, 35, [72, 68, 70, 255], true);
}
export type Fixture = ReturnType<typeof fixture>;
export function action(s: Fixture, id: string, prior?: Uint8Array) {
  const { bitmap, page } = s;
  const options = { ...s.options, blockId: id };
  const c = buildPatternPageMask(options),
    result = Buffer.from(bitmap);
  const edit = {
    page,
    options: {
      ...options,
      inpaintingEngine: { model: "ideogram-4.6-q4" as const },
    },
    working: {
      width,
      height,
      bitmap,
      assetPath: page.inpaintedImagePath ?? page.imagePath,
    },
    runner: { illustratedTitleOptions },
    loadMaskArtifact: async () => prior ?? new Uint8Array(n),
  };
  const paste = async () => pasteMeasuredPaper(c, result, width, edit);
  return { c, result, paste, edit };
}
