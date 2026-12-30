import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { onTestFinished, vi } from "vitest";
import { nativeImage } from "electron";
import {
  completeWorkflowReceipt,
  workflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import type { processDetectedBubbleLayouts } from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import type { ComicPageDetection } from "../src/main/bubbleLayout/contracts";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import type { BBox, TranslationBlock } from "../src/shared/textTypes";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { makeChapter } from "./fixtures/linkedWorkspace";

export const width = 340,
  height = 400;
export type Input = Parameters<typeof processDetectedBubbleLayouts>[0];
type Write = { box: BBox; text: string; size?: number; title?: boolean };
function detection(
  box: BBox,
  inside?: (x: number, y: number) => boolean,
): ComicPageDetection {
  const { x, y, w, h } = box;
  const logits = new Float32Array(width * height).fill(-5);
  for (let v = y; v < y + h; v++)
    for (let u = x; u < x + w; u++)
      if (!inside || inside((u - x) / w, (v - y) / h))
        logits[v * width + u] = 5;
  return {
    box: [x, y, x + w, y + h],
    label: inside ? "bubble" : "text",
    labelId: inside ? 2 : 0,
    score: 0.93,
    mask: { logits, width, height },
  };
}
export function complete(page: Input["page"]) {
  const ctx = {
    plan: createPageWorkflowPlan([
      "detect",
      "ocr",
      "translate",
      "typography",
      "erase",
      "layout",
    ]),
    runId: "first",
  };
  for (const step of ctx.plan.stages.slice(0, -1))
    page.pageWorkflow = completeWorkflowReceipt(
      workflowReceipt(ctx, page),
      step === "detect" ? { ...page, blocks: [], blockOrder: [] } : page,
      page,
      step,
    ).pageWorkflow;
}
// Receipt checks run both the reference and the automatic layout per case.
// Use a smaller detector grid with the same normalized claims in those loops.
export function compactClaims(make: () => Input) {
  const input = make(),
    { page } = input;
  const factor = 4;
  page.width /= factor;
  page.height /= factor;
  input.imageWidth = page.width;
  input.imageHeight = page.height;
  for (const d of input.detections) {
    const [x, y, r, b] = d.box;
    d.box = [x / factor, y / factor, r / factor, b / factor];
    const source = d.mask;
    if (!source) throw Error("Expected a mask");
    const logits = new Float32Array(page.width * page.height);
    for (let row = 0; row < page.height; row++)
      for (let col = 0; col < page.width; col++)
        logits[row * page.width + col] =
          source.logits[(row * source.width + col) * factor];
    d.mask = { width: page.width, height: page.height, logits };
  }
  for (const block of page.blocks) {
    if (!block.workflowOrigin || !block.sourceFontFacePx)
      throw Error("Expected original sizing");
    block.fontSizePx /= factor;
    block.sourceFontFacePx /= factor;
    block.workflowOrigin.geometryKey = workflowRegionKey(page, block);
    block.workflowOrigin.initialFontSize = block.fontSizePx;
  }
  page.erasedWorkflowRegions = Object.fromEntries(
    page.blocks.map((b) => [b.id, workflowRegionKey(page, b)]),
  );
  complete(page);
  return input;
}
type Files = { original: string; cleaned: string };
function fixture(
  readings: Write[],
  frame?: ComicPageDetection,
  files?: Files,
): Input {
  const page = makeChapter().pages[0];
  page.width = width;
  page.height = height;
  page.imagePath = files?.original ?? page.imagePath;
  page.inpaintedImagePath = files?.cleaned ?? "clean.png";
  page.blocks = readings.map(({ box, text, size, title }, i) => {
    const b: TranslationBlock = {
      ...page.blocks[0],
      id: "dialogue-" + i,
      textRole: "ordinary",
      sourceDirection: title ? "horizontal" : "vertical",
      renderDirection: "horizontal",
      bboxSpace: "normalized_1000",
      bbox: pixelsToBbox(box, width, height),
      sourceText: title ? "連載開始" : "こんにちは",
      translatedText: text,
      textColor: title ? "#f3f5ef" : "#111111",
      fontSizePx: 18,
      autoFitText: !size,
      ...(size
        ? {
            fontSizeIntent: "source-match",
            sourceFontFacePx: size,
            sourceFontSizeConfidence: 0.8,
            sourceFontSizeMethod: "raster-core-v1",
          }
        : {}),
    };
    b.workflowOrigin = {
      geometryKey: workflowRegionKey(page, b),
      initialFontSize: b.fontSizePx,
      fontApplied: true,
      ...(size ? { sizeApplied: true } : {}),
    };
    return b;
  });
  page.blockOrder = page.blocks.map((b) => b.id);
  page.erasedWorkflowRegions = Object.fromEntries(
    page.blocks.map((b) => [b.id, workflowRegionKey(page, b)]),
  );
  complete(page);
  return {
    page,
    imageWidth: width,
    imageHeight: height,
    policy: "balanced",
    pageRevision: "original",
    detections: [
      ...(frame ? [frame] : []),
      ...readings.map((r) => detection(r.box)),
    ],
  };
}
export function tallPair(short = false, neck = false) {
  const box = { x: 64, y: 62, w: 188, h: 254 };
  const frame = detection(
    box,
    (x, y) =>
      (x - 0.5) ** 2 + (y - 0.5) ** 2 < 0.25 &&
      (!neck || Math.abs(y - 0.51) > 0.025 || Math.abs(x - 0.5) < 0.05),
  );
  const first = {
    box: { x: 116, y: 96, w: 109, h: 184 },
    text: "오늘은 정말 즐거웠어",
    size: 23,
  };
  const last = {
    box: { x: 53, y: 184, w: 61, h: 141 },
    text: "다음에도 또 만나자고",
    size: 22,
  };
  return fixture(
    short
      ? [
          { box: { x: 203, y: 55, w: 55, h: 106 }, text: "그래" },
          { box: { x: 116, y: 120, w: 68, h: 149 }, text: "내일", size: 34 },
        ]
      : [first, last],
    frame,
  );
}
export function uprightReadings(count = 2, spacing = 36) {
  return fixture(
    Array.from({ length: count }, (_, i) => ({
      box: { x: 240 - spacing * i, y: 46 + i * 4, w: 23 + i, h: 192 + i * 4 },
      text: [
        "오늘은 특별한 날이다!",
        "그런데 바람이 부네",
        "놀라운 이야기!",
        "소중한 추억이야",
      ][i],
      size: 16,
    })),
  );
}
export function stackedAside(mirror = false) {
  const frame = detection(
    { x: 56, y: 44, w: 228, h: 304 },
    (x, y) =>
      ((x - 0.3) / 0.3) ** 2 + ((y - 0.5) / 0.49) ** 2 < 1 ||
      ((x - 0.7) / 0.3) ** 2 + ((y - 0.5) / 0.49) ** 2 < 1,
  );
  const readings = [
    {
      box: { x: 214, y: 64, w: 42, h: 188 },
      text: "먼저 가서 기다릴게",
      size: 20,
    },
    {
      box: { x: 101, y: 121, w: 68, h: 132 },
      text: "어서 출발하자고",
      size: 18,
    },
    {
      box: { x: 58, y: 200, w: 68, h: 144 },
      text: "그런데 저기 저건 도대체 뭐야",
      size: 21,
    },
  ];
  if (mirror) for (const { box } of readings) box.x = width - box.x - box.w;
  return fixture(readings, frame);
}

export function marginTitle(overrides: Partial<BBox> = {}) {
  return fixture([
    {
      box: { x: 8, y: 60, w: 30, h: 290, ...overrides },
      text: "용사님(2세)... 드디어 탄생!",
      size: 23,
    },
  ]);
}
export function title(radius = 88, files?: Files) {
  const box = {
    x: 161 - Math.floor(radius * 0.83) - 5,
    y: 184 - Math.floor(radius * 0.55) + 4,
    w: Math.floor(radius * 1.66),
    h: Math.floor(radius * 1.1),
  };
  return fixture(
    [{ box, text: "새로운 이야기 시작", title: true, size: 18 }],
    undefined,
    files,
  );
}
export function original(
  radius = 88,
  shape: "plate" | "plain" | "cut" | "empty" | "alpha" = "plate",
) {
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - 161,
        dy = y - 184;
      const inside =
        shape === "plain"
          ? Math.max(Math.abs(dx), Math.abs(dy)) <= radius
          : Math.abs(dx) + Math.abs(dy) <= radius;
      const type =
        shape !== "empty" &&
        Math.abs(dx) < radius * 0.48 &&
        Math.abs(dy) < radius * 0.32 &&
        x % 10 < 4 &&
        y % 13 < 7;
      if (
        !inside ||
        type ||
        (shape === "cut" && dx > 0 && dy < 0 && dx - dy > radius * 0.65)
      )
        continue;
      const i = 4 * (width * y + x);
      pixels.fill(10, i, i + 3);
      if (shape === "alpha") pixels[i + 3] = 120;
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height });
}

export async function captionWarnings() {
  const root = await mkdtemp(join(tmpdir(), "caption-log-"));
  const file = join(root, "app.log");
  vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", file);
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(file, { force: true });
    await rmdir(root);
  });
  return () => readFile(file, "utf8");
}

export function exteriorPair(left = false, files?: Files) {
  const mirror = (box: BBox) =>
    left ? { ...box, x: width - box.x - box.w } : box;
  const box = { x: 56, y: 80, w: 148, h: 226 };
  const frame = detection(
    mirror(box),
    (x, y) => (x - 0.5) ** 2 + (y - 0.5) ** 2 < 0.25,
  );
  // The contour has one isolated logit in the outer text box. Ownership
  // is ambiguous, even with the note substantially outside the balloon.
  const marker = left ? width - 1 - 199 : 199;
  if (frame.mask) frame.mask.logits[126 * width + marker] = 5;
  const input = fixture(
    [
      {
        box: mirror({ x: 174, y: 50, w: 59, h: 126 }),
        text: "세상에, 정말 놀랐어!",
        size: 18,
      },
      {
        box: mirror({ x: 99, y: 116, w: 49, h: 166 }),
        text: "이제 슬슬 가야겠네",
        size: 17,
      },
    ],
    frame,
    files,
  );
  for (const b of input.page.blocks)
    b.lineHeight = DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight;
  complete(input.page);
  return input;
}
export function exteriorPaper(left = false, border = true, overprint = false) {
  const data = Buffer.alloc(width * height * 4, 255);
  const mark = (x: number, y: number) => {
    const n = 4 * (width * y + (left ? width - 1 - x : x));
    data.fill(20, n, n + 3);
  };
  if (border)
    for (let y = 81; y < 305; y++) {
      const delta = Math.sqrt(Math.max(0, 0.25 - ((y - 80) / 226 - 0.5) ** 2));
      const x = Math.round(56 + 148 * (0.5 + delta));
      mark(x, y);
      mark(x + 1, y);
    }
  if (overprint)
    for (let y = 80; y < 185; y++) for (let x = 210; x < 240; x++) mark(x, y);
  return nativeImage.createFromBitmap(data, { width, height });
}
