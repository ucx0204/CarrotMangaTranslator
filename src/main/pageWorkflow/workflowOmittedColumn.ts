import type { WorkflowDialogueColumn } from "../inpainting/inpaintingTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { HayaiRegion } from "../textDetection/hayaiRegionManifest";
import type { DialogueColumn } from "../textDetection/omittedDialogueColumn";
import {
  ordinaryReading,
  readingPitch,
  confirmSharedColumn,
} from "./japaneseDialogueOverlap";

type Hint = { id: number; ocrText: string; recognitionSegments?: unknown[] };
type Probe = (regions: HayaiRegion[]) => Promise<Hint[]>;
type Reading = { region: HayaiRegion; text: string; pitch: number };
export type DialogueColumnPass = {
  candidate: DialogueColumn;
  confirmed?: WorkflowDialogueColumn;
};

function ordinary(region: HayaiRegion | undefined, hint: Hint | undefined) {
  if (!region || region.id !== hint?.id) return;
  const reading = ordinaryReading(region, hint);
  if (!reading) return;
  const [x, y, r, b] = region.bbox;
  if (b - y <= 1.25 * (r - x)) return;
  return { ...reading, pitch: readingPitch(reading) };
}

function aligned(
  upper: Reading,
  lower: Reading,
  { bounds: { x, y, w, h } }: DialogueColumn,
) {
  const a = upper.region.bbox,
    b = lower.region.bbox;
  const em = Math.min(upper.pitch, lower.pitch);
  return (
    b[2] === x &&
    b[1] === y &&
    a[3] === y + h &&
    a[0] >= x &&
    a[0] <= x + 0.75 * em &&
    Math.max(upper.pitch, lower.pitch) <= 1.65 * em &&
    w >= 0.65 * em &&
    w <= 1.35 * em &&
    h >= 1.4 * em &&
    h <= 6 * em
  );
}

function probes(row: HayaiRegion, { bounds: { x, y, w, h } }: DialogueColumn) {
  const boxes: HayaiRegion["bbox"][] = [
    [x, y, x + w, y + h],
    [row.bbox[0], y, x + w, row.bbox[3]],
  ];
  return boxes.map((bbox, i) => ({
    ...row,
    id: i + 1,
    regionId: "column-start-" + (i + 1),
    bbox,
    sourceDetectionIds: [],
  }));
}

function supportedPrefix(word: string, upper: string, lower: string) {
  if (
    !/^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{2,6}$/u.test(
      word,
    ) ||
    !/\p{Script=Hiragana}/u.test(word) ||
    new Set(word).size === 1 ||
    upper.includes(word) ||
    lower.includes(word)
  )
    return false;
  // A clipped end or start may have already been read by its own crop.
  for (let i = 1; i < word.length; i++)
    if (upper.endsWith(word.slice(0, i)) || lower.startsWith(word.slice(i)))
      return false;
  return true;
}

function glyphs({ gray, bounds: { w, h } }: DialogueColumn, n: number) {
  if (h < 0.62 * w * n || h > 1.4 * w * n) return false;
  const area = new Uint32Array(n);
  for (let i = 0; i < gray.length; i++)
    if (gray[i] < 140) area[Math.floor((Math.floor(i / w) * n) / h)]++;
  return area.every((count) => count >= 0.035 * w * w);
}

function pair(hit: DialogueColumn, regions: HayaiRegion[], hints: Hint[]) {
  if (regions.length !== hints.length) return;
  const byId = new Map(hints.map((h) => [h.id, h]));
  if (byId.size !== hints.length) return;
  const upper = ordinary(regions[hit.upper - 1], byId.get(hit.upper));
  const lower = ordinary(regions[hit.lower - 1], byId.get(hit.lower));
  if (upper && lower && aligned(upper, lower, hit)) return { upper, lower };
}

// The two OCR inputs must independently agree on the extra column and
// reproduce every character of the original lower reading, in that order.
async function confirmOmittedColumn(
  pass: DialogueColumnPass,
  regions: HayaiRegion[],
  hints: Hint[],
  probe: Probe,
) {
  const hit = pass.candidate;
  const match = pair(hit, regions, hints);
  if (!match) return;
  const { upper, lower } = match;
  const answers = await probe(probes(lower.region, hit));
  if (
    answers.length !== 2 ||
    answers.some((h) => h.recognitionSegments?.length)
  )
    return;
  const prefix = answers.find((h) => h.id === 1)?.ocrText;
  const full = answers.find((h) => h.id === 2)?.ocrText;
  if (
    !prefix ||
    full !== prefix + lower.text ||
    !supportedPrefix(prefix, upper.text, lower.text) ||
    !glyphs(hit, prefix.length)
  )
    return;
  pass.confirmed = {
    upperId: upper.region.regionId,
    lowerId: lower.region.regionId,
    upperText: upper.text,
    lowerText: full,
    bounds: hit.bounds,
    gray: hit.gray,
  };
  return new Map([[hit.lower, full]]);
}

/** A shared column and an omitted column are different hypotheses. Allow
 * at most one pair of private crops and never combine those corrections. */
export async function confirmWorkflowColumns(
  targets: MangaPage["blocks"],
  regions: HayaiRegion[],
  hints: Hint[],
  pass: DialogueColumnPass | undefined,
  probe: Probe,
) {
  if (pass) delete pass.confirmed;
  // Appended side crops are evidence only. A rim fragment on another
  // bubble must not disable the independent column check on this page.
  const plain = ({ id }: { id: number }) => {
    const block = targets[id - 1];
    return !!block && !block.workflowOrigin?.sideReading;
  };
  let tried = false;
  const shared = await confirmSharedColumn(
    regions.filter(plain),
    hints.filter(plain),
    (crops) => {
      tried = true;
      return probe(crops);
    },
  );
  if (
    tried ||
    !pass ||
    regions.length !== targets.length ||
    !regions.every(plain)
  )
    return shared;
  return confirmOmittedColumn(pass, regions, hints, probe);
}
