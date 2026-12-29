import { reviewedImageSample } from "./ideogramLetteringFrame";
import type { CodexPageReading } from "../../shared/codexTypesettingTypes";
import {
  originalLetteringCrops,
  letteringBatchCrops,
} from "./ideogramLetteringRaster";
import type { IdeogramLetteringCandidate } from "../../shared/ideogramLettering";
import { PNG } from "pngjs";
import type { MangaPage } from "../../shared/libraryTypes";
import type { DetectBackgroundSound } from "../application/backgroundSoundEvidence";
import { describeLetteringText } from "../../shared/letteringTextStructure";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import { createPageExportRenderSession } from "../pageExport";
import type { PageExportHtmlSource } from "../pageExportHtml";

type Size = { width: number; height: number };
const guidePath = "ideogram-lettering-guide.png";
export const LETTERING_BATCH_SIZE = 8;

type OpenRenderer = typeof createLetteringTemplateRenderer;
type Renderer = Awaited<ReturnType<OpenRenderer>>;
export type LetteringGuideRenderer = Pick<Renderer, "render">;
export type LetteringTemplateOptions = {
  dataRoot: string;
  detectBackgroundSound?: DetectBackgroundSound;
  htmlSource?: PageExportHtmlSource;
  openRenderer?: OpenRenderer;
  guideSession?: LetteringGuideSession;
};

/** A serial SFX workload shares a template window for up to eight paints.
 * Keep page data and callbacks local to the caller. */
export class LetteringGuideSession {
  private current?: Renderer;
  private renders = 0;

  async next(open: () => Promise<Renderer>) {
    const renderer = (this.current ??= await open());
    return {
      render: (...args: Parameters<Renderer["render"]>) => {
        this.renders++;
        return renderer.render(...args);
      },
    };
  }

  rotate(failed = false) {
    if (failed || this.renders >= LETTERING_BATCH_SIZE) this.close();
  }

  close() {
    const renderer = this.current;
    this.current = undefined;
    this.renders = 0;
    renderer?.close();
  }
}

export async function openLetteringBatch(
  { dataRoot, htmlSource, guideSession }: LetteringTemplateOptions,
  signal: AbortSignal,
  openRenderer: OpenRenderer,
) {
  const open = () => {
    signal.throwIfAborted();
    return openRenderer(dataRoot, signal, htmlSource);
  };
  if (guideSession)
    return {
      next: () => guideSession.next(open),
      close: () => guideSession.rotate(),
    };
  const renderer = await open();
  return { next: () => renderer, close: () => renderer.close() };
}

/** Bound both the live crops and Chromium's retained paint data to one batch. */
export async function* selectedCrops(
  page: MangaPage,
  pending: LetteringWork[],
  signal: AbortSignal,
  options: LetteringTemplateOptions & {
    readCrops?: typeof originalLetteringCrops;
    reviewedReading?: CodexPageReading;
  },
  open: OpenRenderer,
) {
  const readCrops = options.readCrops ?? originalLetteringCrops;
  const size = LETTERING_BATCH_SIZE;
  for (let start = 0; start < pending.length; start += size) {
    signal.throwIfAborted();
    const guides = await openLetteringBatch(options, signal, open);
    try {
      const batch = pending.slice(start, start + size);
      const crops = await letteringBatchCrops(
        page,
        batch.map(({ block }) => block),
        options.reviewedReading,
        readCrops,
      );
      for (const [index, entry] of batch.entries()) {
        yield {
          entry: {
            ...entry,
            detectBackgroundSound: options.detectBackgroundSound,
            confirmedFrame: reviewedImageSample(
              entry.block,
              options.reviewedReading,
            ),
          },
          crop: crops[index],
          renderer: await guides.next(),
        };
        options.guideSession?.rotate(entry.item.issue === "guide");
      }
    } finally {
      guides.close();
    }
  }
}

export type LetteringWork = {
  confirmedFrame?: boolean;
  detectBackgroundSound?: DetectBackgroundSound;
  page: MangaPage;
  block: TranslationBlock;
  item: IdeogramLetteringCandidate;
  dimensions: ReturnType<typeof letteringDimensions>;
  reviewed: boolean;
};
export function selectedLetteringBlocks(
  page: MangaPage,
  ids: string[],
  reviewed: boolean,
): LetteringWork[] {
  const blocks = new Map(page.blocks.map((block) => [block.id, block]));
  return ids.map((id) => {
    const block = blocks.get(id);
    if (!block) throw new Error("선택한 블록을 찾을 수 없습니다.");
    const { sourceText, translatedText } = block;
    const item: IdeogramLetteringCandidate = {
      blockId: id,
      sourceText,
      translatedText,
    };
    if (block.imageGenerationBlocked) item.issue = "blocked";
    else if (!translatedText.trim()) item.issue = "empty";
    return {
      page,
      block,
      item,
      reviewed: reviewed && block.textRole === "sound",
      dimensions: letteringDimensions(block, page),
    };
  });
}

/** Preserve the display aspect ratio on the model's 32px grid. */
export function letteringDimensions(block: TranslationBlock, page: MangaPage) {
  // Use the entire display asset including off-page margins. Never crop the page here.
  const rect = block.renderBbox ?? block.bbox;
  const pixels =
    (block.renderBbox ? block.renderBboxSpace : block.bboxSpace) === "pixels";
  const target = {
    width: Math.max(
      1,
      Math.round(pixels ? rect.w : (rect.w / 1000) * page.width),
    ),
    height: Math.max(
      1,
      Math.round(pixels ? rect.h : (rect.h / 1000) * page.height),
    ),
  };
  const longest = Math.max(target.width, target.height);
  const shortest = Math.min(target.width, target.height);
  const natural =
    longest <= 832 &&
    shortest >= 256 &&
    target.width * target.height <= 640 * 576;
  const factor = natural
    ? 1
    : Math.min(832 / longest, Math.sqrt((512 * 512) / (longest * shortest)));
  const fit = (length: number) =>
    Math.max(256, 32 * Math.round((length * factor) / 32));
  return { target, width: fit(target.width), height: fit(target.height) };
}

function templateBlock(
  block: TranslationBlock,
  text: string,
  { width, height }: Size,
): TranslationBlock {
  const vertical = block.renderDirection === "vertical";
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((line) => Array.from(line).length), 1);
  const fontSizePx = Math.floor(
    Math.min(
      ((vertical ? height : width) * 0.76) / longest,
      ((vertical ? width : height) * 0.62) / lines.length,
    ),
  );
  return {
    id: block.id,
    type: "nonsolid",
    confidence: 1,
    sourceText: "",
    translatedText: text,
    bbox: { x: 0, y: 0, w: 1000, h: 1000 },
    bboxSpace: "normalized_1000",
    renderDirection: block.renderDirection,
    sourceDirection: block.sourceDirection,
    fontSizePx,
    fontSizeIntent: "manual",
    fontFamily: block.fontFamily,
    bold: block.bold,
    fontWeight: block.fontWeight,
    lineHeight: 1.15,
    textAlign: "center",
    textColor: "#000000",
    outlineWidthPx: 0,
    backgroundColor: "#ffffff",
    opacity: 0,
    autoFitText: false,
  };
}

export type LetteringGlyph = BBox & {
  glyph: string;
  fontFamily?: TranslationBlock["fontFamily"];
};

// Each syllable or mark owns a known rectangle in a single transparent
// render. A typeface may leave more space between dots or consonants
// than between two complete characters.
function specimenBlocks(
  block: TranslationBlock,
  text: string,
  size: Size,
  cells?: LetteringGlyph[],
) {
  if (!cells) return [templateBlock(block, text, size)];
  return cells.map(({ x, y, w, h, glyph, fontFamily }, i) => ({
    ...templateBlock(fontFamily ? { ...block, fontFamily } : block, glyph, {
      width: w,
      height: h,
    }),
    id: block.id + "-glyph-" + i,
    bbox: {
      x: (x * 1000) / size.width,
      y: (y * 1000) / size.height,
      w: (w * 1000) / size.width,
      h: (h * 1000) / size.height,
    },
  }));
}
/** Only the transparent text layer is rendered. No chapter data enters the specimen page. */
export async function createLetteringTemplateRenderer(
  dataRoot: string,
  signal: AbortSignal,
  htmlSource?: PageExportHtmlSource,
  createSession = createPageExportRenderSession,
) {
  let size: Size = { width: 1, height: 1 };
  const renderer = await createSession({
    dataRoot,
    htmlSource,
    lowPriority: true,
    probeImageSize: async (path) => {
      if (path !== guidePath) throw new Error("Unexpected lettering source");
      return size;
    },
    resolveImageUrl: () => {
      // pngjs mutates its options. Keep the strict page-source dimensions untouched.
      const blank = new PNG({ ...size });
      blank.data.fill(255);
      return (
        "data:image/png;base64," + PNG.sync.write(blank).toString("base64")
      );
    },
    decodeFallback: async () => null,
  });
  const cancel = () => renderer.cancel?.();
  signal.addEventListener("abort", cancel, { once: true });
  return {
    async render(
      block: TranslationBlock,
      dimensions: Size,
      cells?: LetteringGlyph[],
    ) {
      signal.throwIfAborted();
      if (!renderer.renderTransparentPage || !renderer.inspectLastLayout)
        throw new Error("글자 가이드를 렌더링할 수 없습니다.");
      size = { width: dimensions.width, height: dimensions.height };
      const { text } = describeLetteringText(block.translatedText);
      const blocks = specimenBlocks(block, text, size, cells);
      const page: MangaPage = {
        ...size,
        id: block.id,
        name: guidePath,
        imagePath: guidePath,
        dataUrl: "",
        analysisStatus: "completed",
        blocks,
        createdAt: "",
        updatedAt: "",
      };
      const png = await renderer.renderTransparentPage(page, {
        resolutionMode: "original",
        format: "png",
        letteringMask: true,
      });
      signal.throwIfAborted();
      const layout = await renderer.inspectLastLayout();
      if (
        layout.length !== blocks.length ||
        layout.some(
          (evidence, i) =>
            evidence.blockId !== blocks[i].id ||
            evidence.rendered !== "text" ||
            evidence.overflow,
        )
      )
        throw new Error("가이드가 글자 영역을 넘습니다.");
      return { text, template: PNG.sync.read(png) };
    },
    close() {
      signal.removeEventListener("abort", cancel);
      renderer.close();
    },
  };
}
