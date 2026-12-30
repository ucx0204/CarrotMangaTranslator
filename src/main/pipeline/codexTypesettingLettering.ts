import { readNativeImagePng } from "../runtimeSupport/nativeImagePng";
import { letteringGenerationReferences } from "./codexLetteringCorrectionReferences";
import { ImageCheckpointError } from "./imageJobFailure";
import { nativeImage } from "electron";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import type {
  CodexPageReading,
  CodexPageRegion,
} from "../../shared/codexTypesettingTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import { normalizedRegionToPixelRect } from "../../shared/region";
import { getActiveGeneratedLettering } from "../../shared/generatedLettering";
import { parseRichText } from "../../shared/richTextMarkup";
import { describeLetteringText } from "../../shared/letteringTextStructure";
import type { TranslationBlock } from "../../shared/textTypes";
import type { CodexAppServerClient } from "../codexAppServerClient";
import { generateImage } from "./codexTypesettingImageRequest";
import { sourceRegionCrops } from "./codexTypesettingRaster";
import { prepareCodexLetteringCanvas } from "./codexLetteringCanvas";
import { generateStyleGroups } from "./codexLetteringGroups";
import {
  invertLetteringRgb,
  invertedLetteringReference,
} from "./codexLetteringColorInversion";
import type {
  TypesettingComposition,
  TypesettingImage,
  TypesettingLetteringContext,
} from "../application/codexTypesettingContracts";

export async function generateLetteringLayers(
  page: MangaPage,
  reading: CodexPageReading,
  blockId: (id: string) => string,
  client: Pick<CodexAppServerClient, "runEphemeralTurn">,
  directory: string,
  signal: AbortSignal,
  context: TypesettingLetteringContext,
): Promise<TypesettingComposition> {
  const blocks = [...page.blocks];
  const imageRegions = reading.regions.filter(
    (r) =>
      r.action === "image" &&
      !blocks.find((block) => block.id === blockId(r.id))
        ?.imageGenerationBlocked,
  );
  if (!imageRegions.length) return { page, issues: [] };
  const job: LetteringJob = {
    page,
    reading,
    blocks,
    imageRegions,
    blockId,
    client,
    directory,
    signal,
    context,
  };
  const generate = (region: CodexPageRegion, anchor?: string) =>
    generateRegionLayer(job, region, anchor);
  const failures = await generateStyleGroups(
    imageRegions,
    context,
    signal,
    generate,
    (region) => {
      const index = blocks.findIndex(
        (block) => block.id === blockId(region.id),
      );
      blocks[index] = {
        ...blocks[index],
        generatedLettering: undefined,
        imageGenerationBlocked: "sexual",
      };
    },
  );
  signal.throwIfAborted();
  reportLetteringFailure(failures[0], { ...page, blocks });
  return { page: { ...page, blocks }, issues: [] };
}

export class CodexLetteringGenerationError extends Error {
  constructor(
    readonly page: MangaPage,
    message: string,
    cause: unknown,
  ) {
    super(message, { cause });
    this.name = "CodexLetteringGenerationError";
  }
}

function reusableLettering(
  block: TranslationBlock,
  regionId: string,
  context: TypesettingLetteringContext,
) {
  if (
    context.invertColors ||
    block.imageGenerationBlocked ||
    context.issues.some(
      (issue) => issue.regionId === regionId && issue.kind === "image",
    )
  )
    return null;
  const previous = context.previousPage?.blocks.find(
    (item) => item.id === block.id,
  );
  if (!previous) return null;
  if (
    (
      [
        "bold",
        "italic",
        "textColor",
        "outlineColor",
        "outlineWidthPx",
        "fontFamily",
      ] as const
    ).some((key) => previous[key] !== block[key])
  )
    return null;
  const from = previous.renderBbox ?? previous.bbox;
  const to = block.renderBbox ?? block.bbox;
  if (Math.abs(from.w / from.h - to.w / to.h) > 0.005) return null;
  return getActiveGeneratedLettering({
    ...block,
    generatedLettering: previous.generatedLettering,
  });
}

function letteringPrompt(
  block: TranslationBlock,
  regionId: string,
  size: { w: number; h: number },
  context: TypesettingLetteringContext,
  sourceReferenceLabel: string,
): string {
  const style = context.plan.groups.find((group) =>
    group.members.some((member) => member.regionId === regionId),
  );
  const typography = parseRichText(block.translatedText);
  const hangul = typography.plainText.normalize("NFC").match(/[가-힣]/gu);
  return `Create a foreground lettering asset that transfers the visual treatment of the attached ORIGINAL source glyphs to the approved target text. Render exactly ${JSON.stringify(typography.plainText)}. Every character must be correct. Do not translate, extend or paraphrase that text.
SCRIPT: The approved text is the sole authority for character identity and internal glyph structure. Construct complete, readable target-script glyphs first, then apply the reference treatment. Never trace or morph source-script letter skeletons into hybrid lookalikes. Correct target-script anatomy takes priority over resemblance to individual source glyphs. Source-only letters, diacritics and elongation marks must not survive as detached decorative strokes when absent from the approved text.
${hangul ? `KOREAN HANGUL: Required syllable blocks in reading order: ${JSON.stringify(hangul)}. Exact Unicode-derived components: ${JSON.stringify(describeLetteringText(block.translatedText).hangul)}. These component identities are authoritative; never replace them with a different consonant or vowel. Keep each syllable's initial consonant, vowel and any final consonant (받침) together in one correctly assembled block. Preserve every vowel stem and final consonant. Even a one-syllable sound effect needs its complete Korean structure; do not spread its jamo into separate source-character slots or replace them with kana-like strokes. Slant, stretch and texture complete syllable blocks without changing their internal letter identities. This spelling guide is not extra text to render.` : ""}
ORIGINAL source lettering crop: ${sourceReferenceLabel}. Inspect the lettering itself, separate from surrounding artwork. Its visual treatment is authoritative, not its source-script skeleton. Match the interior tone and ink coverage, spatial texture and grain, speckles and worn patches, the shape and continuity of outlines, the relation of edge color to interior color, pen pressure, terminal finish, slant, spacing and character-size hierarchy. Preserve the source's variations within strokes and across letters at a comparable relative scale. Apply these attributes to correct target-script anatomy. Do not normalize the reference into a standard brush-lettering treatment or substitute default text styling.
LAYOUT: The reference is the exact source bounding box, and its full canvas maps edge-to-edge to the destination canvas. Preserve the original lettering's relative positions, reading path, separate groups, changing character sizes, slants and empty gaps at the word/group level. Place complete target glyphs along the same path and within the corresponding occupied areas, adapting different character counts proportionally rather than mapping individual source strokes or character slots. Keep intervening artwork areas empty. Do not recenter, straighten, evenly distribute, or collapse scattered lettering into a single column. Do not reproduce surrounding artwork.
${style?.description ? `Additional observed family characteristics: ${JSON.stringify(style.description)}. Use only where consistent with the source crop.` : ""}
${block.translatedText !== typography.plainText ? `Explicit per-span overrides from text markup: ${JSON.stringify(typography.runs)}. Apply these overrides without replacing the reference texture.` : ""}
Generate only the complete lettering. If the source passes behind a balloon or foreground object, keep the word complete without baking the occluder or crop edge into it; the app applies a separate occlusion mask. Do not copy Japanese glyphs, neighboring drawings, paper or panels. Do not add decorative effects absent from the source.
${context.invertColors ? "COLOR PROCESSING: The attached source crop and style anchor are already RGB-inverted. Match their displayed colors; do not invert them again. Any color descriptions or explicit markup colors above refer to the original palette: use their RGB complements (255 minus each channel). Keep the chroma-key background specified below unchanged. The app restores the lettering colors after removing that background." : ""}
Place the asset on a perfectly uniform flat ${letteringMatteColor(block, context.invertColors)} chroma-key background, also in every empty gap and enclosed counter. This background must have no texture, gradient, shadow or checkerboard. Preserve texture and tonal variation INSIDE the lettering. Never use the matte color as part of the lettering. The app removes the matte locally to produce real alpha. Retain the reference's existing margins rather than adding padding that shifts or shrinks the lettering.
Destination is ${size.w} by ${size.h} ORIGINAL PAGE pixels. Match its aspect ratio and retain the source treatment when reduced to this size. The app applies ${block.rotationDeg ?? 0} degrees of rotation separately; do not duplicate it.
${context.issues.length ? `Observed defects: ${JSON.stringify(context.issues.filter((issue) => issue.regionId === regionId))}` : ""}`;
}

function assertTransparentLettering(image: PNG): void {
  let transparent = 0;
  let visible = 0;
  for (let offset = 3; offset < image.data.length; offset += 4) {
    if (image.data[offset] === 0) transparent++;
    if (image.data[offset] > 127) visible++;
  }
  if (!transparent || !visible)
    throw new Error("효과음 전경에 실제 투명 배경과 글자 픽셀이 필요합니다.");
}

function transparentLetteringBytes(
  output: Buffer,
  channel: number,
  invertColors = false,
): Buffer {
  const generated = nativeImage.createFromBuffer(output);
  if (generated.isEmpty())
    throw new Error("ImageGen 효과음 이미지가 비어 있습니다.");
  const image = readNativeImagePng(generated);
  removeLetteringMatte(image, channel);
  assertTransparentLettering(image);
  if (invertColors) invertLetteringRgb(image);
  const bytes = PNG.sync.write(image);
  if (bytes.length > 5_999_980)
    throw new Error("효과음 레이어가 저장 용량 제한을 초과했습니다.");
  return bytes;
}

function letteringMatteChannel(
  block: TranslationBlock,
  invertColors = false,
): number {
  const colors = [block.textColor, block.outlineColor ?? "#ffffff"].map(
    (color) =>
      [1, 3, 5].map((index) => {
        const value = Number.parseInt(color.slice(index, index + 2), 16) || 0;
        return invertColors ? 255 - value : value;
      }),
  );
  return [1, 2, 0].sort((a, b) =>
    colors.reduce((sum, color) => sum + color[a] - color[b], 0),
  )[0];
}
function letteringMatteColor(
  block: TranslationBlock,
  invertColors = false,
): string {
  return ["#ff0000", "#00ff00", "#0000ff"][
    letteringMatteChannel(block, invertColors)
  ];
}

function removeLetteringMatte(image: PNG, channel: number): void {
  const others = [0, 1, 2].filter((value) => value !== channel);
  const corners = [
    0,
    (image.width - 1) * 4,
    (image.height - 1) * image.width * 4,
    image.data.length - 4,
  ];
  const strongest = corners
    .filter((offset) => image.data[offset + 3] > 0)
    .sort(
      (a, b) =>
        image.data[b + channel] -
        Math.max(image.data[b + others[0]], image.data[b + others[1]]) -
        image.data[a + channel] +
        Math.max(image.data[a + others[0]], image.data[a + others[1]]),
    )[0];
  const matte = [0, 1, 2].map((component) =>
    strongest === undefined ? 0 : image.data[strongest + component],
  );
  const strength =
    matte[channel] - Math.max(matte[others[0]], matte[others[1]]);
  if (strength < 96) {
    const transparent = image.data.some(
      (alpha, index) => index % 4 === 3 && alpha === 0,
    );
    // Interior glyph colors alone are not evidence of a matte background.
    if (transparent) return;
    throw new Error("효과음의 단색 분리 배경을 확인할 수 없습니다.");
  }
  for (let offset = 0; offset < image.data.length; offset += 4) {
    const key = image.data[offset + channel];
    const remainder = Math.max(
      image.data[offset + others[0]],
      image.data[offset + others[1]],
    );
    const excess = Math.max(0, key - remainder);
    const rawAlpha = Math.max(0, 1 - excess / strength);
    const alpha = rawAlpha < 0.12 ? 0 : rawAlpha;
    image.data[offset + 3] = Math.round(image.data[offset + 3] * alpha);
    if (image.data[offset + 3] === 0) {
      image.data.fill(0, offset, offset + 4);
      continue;
    }
    for (let component = 0; component < 3; component++) {
      const value =
        image.data[offset + component] - matte[component] * (1 - alpha);
      image.data[offset + component] = Math.max(
        0,
        Math.min(255, Math.round(value / alpha)),
      );
    }
  }
}

function reportLetteringFailure(
  failure: { source: string; error: unknown } | undefined,
  page: MangaPage,
) {
  if (failure)
    throw new CodexLetteringGenerationError(
      page,
      `효과음 생성 실패 (${failure.source}): ${failure.error instanceof Error ? failure.error.message : String(failure.error)}`,
      failure.error,
    );
}

type LetteringJob = {
  page: MangaPage;
  reading: CodexPageReading;
  blocks: TranslationBlock[];
  imageRegions: CodexPageRegion[];
  blockId: (id: string) => string;
  client: Pick<CodexAppServerClient, "runEphemeralTurn">;
  directory: string;
  signal: AbortSignal;
  context: TypesettingLetteringContext;
  references?: Promise<TypesettingImage[]>;
  preview?: Promise<void>;
};
async function generateRegionLayer(
  job: LetteringJob,
  region: CodexPageRegion,
  anchor?: string,
) {
  const { page, blocks, blockId, client, directory, signal, context } = job;

  const id = blockId(region.id);
  const index = blocks.findIndex((block) => block.id === id);
  const block = blocks[index];
  if (!block) throw new Error("효과음 식자 영역이 없습니다.");
  const existing = reusableLettering(block, region.id, context);
  if (existing) {
    blocks[index] = { ...block, generatedLettering: existing };
    return existing.dataUrl;
  }
  const destination = normalizedRegionToPixelRect(
    block.renderBbox ?? block.bbox,
    page,
  );
  let reference = await letteringReference(job, region);
  if (context.invertColors) {
    reference = {
      ...reference,
      dataUrl: invertedLetteringReference(reference.dataUrl),
    };
    if (anchor) anchor = invertedLetteringReference(anchor);
  }
  const canvas = prepareCodexLetteringCanvas(
    reference,
    destination,
    block.renderBbox ?? block.bbox,
    page,
    letteringMatteColor(block, context.invertColors),
  );
  const output = await generateImage(
    client,
    directory,
    signal,
    ...letteringGenerationReferences(
      letteringPrompt(
        block,
        region.id,
        canvas.size,
        context,
        canvas.reference.label,
      ),
      canvas.reference.dataUrl,
      context.correctionReferences?.[region.id],
      anchor,
    ),
    { width: canvas.size.w, height: canvas.size.h },
    "lettering",
  );
  const bytes = transparentLetteringBytes(
    output,
    letteringMatteChannel(block, context.invertColors),
    context.invertColors,
  );
  blocks[index] = {
    ...block,
    renderBbox: canvas.renderBbox,
    imageGenerationBlocked: undefined,
    generatedLettering: {
      version: 1,
      dataUrl: `data:image/png;base64,${bytes.toString("base64")}`,
      occlusionPolygons: region.occlusionPolygons,
      sourceText: block.sourceText,
      translatedText: block.translatedText,
    },
  };
  await writeFile(
    join(directory, `lettering-${block.id}-${context.attempt}.png`),
    bytes,
  );
  await checkpointGeneratedLettering(job, { ...page, blocks: [...blocks] });
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

async function letteringReference(job: LetteringJob, region: CodexPageRegion) {
  const { page, reading, imageRegions } = job;
  job.references ??= sourceRegionCrops(
    [page],
    new Map([
      [
        page.id,
        {
          ...reading,
          regions: reading.regions.filter(
            (item) => item.action === "keep" || imageRegions.includes(item),
          ),
        },
      ],
    ]),
    false,
  );
  const reference = (await job.references)[imageRegions.indexOf(region)];
  if (!reference) throw new Error("효과음 원문 참고 이미지가 없습니다.");
  return reference;
}

async function checkpointGeneratedLettering(
  job: LetteringJob,
  snapshot: MangaPage,
): Promise<void> {
  const render = () => job.context.onGenerated?.(snapshot);
  job.preview = (job.preview ?? Promise.resolve()).then(
    render,
    (error: unknown) => {
      if (error instanceof ImageCheckpointError) throw error;
      return render();
    },
  );
  await job.preview;
}
