import { strict as assert } from "node:assert";
import { inflateSync } from "node:zlib";
import { it } from "vitest";
import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { measureGrainDialoguePaper } from "../src/main/inpainting/grainDialoguePaper";
import {
  registerDialoguePaperInk,
  retryDialoguePaper,
} from "../src/main/inpainting/qwenDialoguePaperRetry";
import { measureQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { jpegRingingProbe } from "../src/main/inpainting/jpegDialogueRinging";

// Synthetic 32px tile. A radius-nine circle and a vertical diameter,
// antialiased at thickness 2.7 on mottled paper, decoded JPEG Q85 luma.
const tile = inflateSync(
  Buffer.from(
    "eJxVk99ulFUUxdf8+aZtiBp74ZNoIAETkNgbIDbGG40XvgWhhEcBWpiZ1KL2CaCJSBu9sJGXkJgCZYaZ7zt/9v6ZM/0oZV2ck+yVs/Y+e+3tfoJMhMYzbo6buVs5aGmHkN3A8WzZWPDmpyBRYPHkglbgFDV55gknziEuQmcVrCZnUoolBbGNv+eBnP97Mnr4+4tcMuQPxN1fMRndqLSyrKVr4xmTlK28eV//4Q0VdNST1g+IqeWZU9OwtyoNvrqjauOKpM/+IJiRPBIb8ozD1XO6eDDZlXaPnp/vdD95hntO0YlFpl6XfsJ8S4Mhwb5X75s6YTRumZjZ0dLnTOb1WBpRJ76oNM5YaVp2QljraP8YeLDUGxp5siddt1TjpZOkl/3qksGULemhv4nY1cHykSfPKYHl59Id4luaX6VtYM5GV/tAiKRMHGrlLgFjU70HTabx+5VGmKfS6ilDVVsZT3av379LTbLNgTYJ1sAE/Km0sTB4LD0yInZb2q+htlysOOoPrkA6ziNp5K8dLq9URxaLJjZLXO3o2bETflZ/bPDyT3UvQ2gwZjC3X9S9iAceSb81HrjQ1W5h6kQoZjfrnd4PJLYH1bYl+7Gr9WjmRLy44xx83K3O//N6V9qZ/fWlBh/9TaBpSgvAg/N0VdLazaXq1tcd9T7dL2VDCNaCg++kSuppuaNvDzkZTXjHv2I2vLaslb4Gazs105xztjMAN17sbY8f/7vwrJ3Z0/nzRb68qCfGdls+4M1yU/4zn+BTcotTPi9ULVB040ldZ/kYYyzjModpaPXP7EebPabFZfnd/v0Pcnk2WA==",
    "base64",
  ),
);
const width = 160,
  height = 224;
const word = { x: 48, y: 48, w: 64, h: 128 };
const frame = { x: 38, y: 38, w: 84, h: 148 };
const at = (x: number, y: number) => 4 * (y * width + x);
const mark = (pixels: Buffer, x: number, y: number, g: number) =>
  pixels.fill(g, at(x, y), at(x, y) + 3);
type Input = Parameters<typeof buildPatternPageMask>[0];

function fixture() {
  const page = { ...makePage(), width, height },
    b = page.blocks[0];
  b.bbox = {
    x: 48e3 / width,
    y: 48e3 / height,
    w: 64e3 / width,
    h: 128e3 / height,
  };
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [],
    confidence: 1,
    insetRatio: 0,
  };
  b.textRole = "ordinary";
  b.sourceText = "ABCDEFGH";
  b.sourceFontFacePx = 24;
  b.sourceFontSizeConfidence = 1;
  b.workflowOrigin = {
    initialFontSize: 24,
    geometryKey: workflowRegionKey(page, b),
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = x - word.x,
        v = y - word.y;
      let g = 185;
      if (u >= -2 && v >= -2 && u < word.w + 2 && v < word.h + 2) g = 253;
      if (u >= 0 && v >= 0 && u < word.w && v < word.h)
        g = tile[(u % 32) + 32 * (v % 32)];
      mark(bitmap, x, y, g);
    }
  // A small off-neutral corner makes the ordinary flat estimate unsafe.
  bitmap[at(word.x, word.y)] = 245;
  const owner = {
    bounds: { x: 32, y: 32, w: 96, h: 160 },
    data: new Uint8Array(96 * 160).fill(1),
  };
  const text = makeFilledDetection("text", 0, [48, 48, 112, 176]);
  const options: Input = {
    page,
    bitmap,
    width,
    height,
    mode: "flux-region",
    conditionOnTypography: true,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [text],
    },
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
  };
  automaticQwenPaper(options);
  return { options, b, owner, text, bitmap, page };
}

it("registers a measured paper patch only after the ordinary full-page estimate failed", () => {
  const { options: o, b, bitmap } = fixture();
  const old = buildPatternPageMask({ ...o, measureQwenBrush: false }),
    next = buildPatternPageMask(o);
  assert.equal(old.inpaintWindows.length, 1);
  assert.equal(next.inpaintWindows.length, 0);
  assert.deepEqual(next.validationBlockIds, [b.id]);
  const patch = next.measuredPaper?.[0].patch;
  assert(patch);
  assert.deepEqual(patch.bounds, frame);
  const painted = Buffer.from(bitmap);
  pasteMeasuredPaper(next, painted, width);
  const levels = new Set<number>();
  let count = 0;
  for (let i = 0; i < next.pageMask.length; i++) {
    const offset = 4 * i,
      x = i % width,
      y = Math.floor(i / width);
    assert.equal(painted[offset + 3], bitmap[offset + 3]);
    if (!next.pageMask[i]) {
      assert.equal(painted.readUInt32LE(offset), bitmap.readUInt32LE(offset));
      continue;
    }
    assert(x >= 48 && x < 112 && y >= 48 && y < 176);
    assert(bitmap[offset + 1] < 243);
    levels.add(painted[offset + 1]);
    count++;
  }
  assert.equal(count, 2208);
  assert(Math.min(...levels) >= 230 && levels.size > 5);
  assert.deepEqual(bitmap, fixture().bitmap);
});

it("keeps a valid colour estimate ahead of the retry, even with a transparent corner", () => {
  const { options, b, bitmap } = fixture();
  for (let i = 0; i < bitmap.length; i += 4)
    if (bitmap[i + 1] > 150) bitmap.set([224, 76, 34], i);
  bitmap[at(frame.x, frame.y) + 3] = 0;
  const wide = measureQwenPaperGradient(bitmap, width, frame, word);
  assert(wide);
  const result = retryDialoguePaper(wide, options, b, word, () =>
    assert.fail("the existing measurement already covers the type"),
  );
  assert.equal(result, wide);
  assert.equal(measureQwenPaperGradient(bitmap, width, word, word), undefined);
  assert.equal(
    measureQwenPaperGradient(bitmap, width, frame, { ...word, w: 7 }),
    undefined,
  );
});

it("keeps manual, partial, stale, and non-Qwen runs on their previous path", () => {
  const { options: o, b, page } = fixture();
  const edits: Partial<Input>[] = [
    { blockId: b.id },
    { blockIds: [b.id] },
    { excludedBlockIds: [b.id] },
    { measureQwenBrush: false, measureIdeogramOutline: true },
    { measureQwenBrush: false },
    { conditionOnTypography: false },
    { page: { ...page, analysisStatus: "idle" } },
    { page: { ...page, inpaintedImagePath: "used.png" } },
    { page: { ...page, blocks: [{ ...b, rotationDeg: 4 }] } },
    { page: { ...page, blocks: [{ ...b, sourceText: "changed" }] } },
  ];
  for (const edit of edits) {
    const next = buildPatternPageMask({ ...o, ...edit });
    const old = buildPatternPageMask({
      ...o,
      ...edit,
      measureQwenBrush: false,
    });
    assert.deepEqual(next.pageMask, old.pageMask);
    assert.deepEqual(next.inpaintWindows, old.inpaintWindows);
  }
});

type Setup = ReturnType<typeof fixture>;
const column = () => ({ box: [48, 48, 112, 176], detected: () => 1 });
function probe(
  { options: o, b }: Setup,
  read: Parameters<typeof measureGrainDialoguePaper>[4] = column,
  register: typeof registerDialoguePaperInk = registerDialoguePaperInk,
) {
  return measureGrainDialoguePaper(
    { ...o, selectedDialogue: new Set([b.id]) },
    b,
    word,
    frame,
    read,
    register,
  );
}

it("requires regular multi-column bodies with a matching reading", () => {
  const s = fixture();
  assert(probe(s));
  for (const params of [
    { confidence: 0.4 },
    { sourceFontSizeConfidence: undefined },
    { sourceFontFacePx: undefined },
    { sourceFontFacePx: 60 },
    { sourceFontFacePx: 40 },
    { sourceFontFacePx: 16 },
    { sourceText: "ab" },
    { sourceText: "abcdehi" },
    { sourceText: "x".repeat(32) },
    { sourceText: "x".repeat(12) },
    { sourceText: "x".repeat(6) },
  ])
    assert.equal(probe({ ...s, b: { ...s.b, ...params } }), undefined);
  assert.equal(
    probe(s, () => undefined),
    undefined,
  );
  assert.equal(
    probe(s, column, () => undefined),
    undefined,
  );
  assert.equal(
    probe(s, () => ({ ...column(), detected: () => 0 })),
    undefined,
  );
  assert.equal(
    probe(s, () => ({ ...column(), box: [56, 48, 112, 176] })),
    undefined,
  );
  for (const bounds of [
    { ...frame, h: 500 },
    { ...frame, w: 83 },
    { ...frame, h: 147 },
  ]) {
    assert.equal(
      measureGrainDialoguePaper(
        s.options,
        s.b,
        word,
        bounds,
        column,
        registerDialoguePaperInk,
      ),
      undefined,
    );
  }
});

it("rejects contact with excluded ownership, including a single hole beside the ink", () => {
  const s = fixture(),
    { options: o, owner, b } = s;
  const patch = probe(s);
  assert(patch);
  const first = patch.data.indexOf(1),
    x = frame.x + (first % frame.w),
    y = frame.y + Math.floor(first / frame.w);
  const test = (edit: Partial<Input>) =>
    probe({ ...s, options: { ...o, ...edit } });
  assert.equal(test({ sourceEraseConstraintsByBlock: {} }), undefined);
  assert.equal(test({ bubbleLayoutConstraintBlockIds: [] }), undefined);
  assert.equal(
    test({
      sourceEraseConstraintsByBlock: {
        [b.id]: { ...owner, outlinedReading: owner },
      },
    }),
    undefined,
  );
  assert.equal(
    test({ sharedInpaintGroupIdsByBlock: { [b.id]: ["linked"] } }),
    undefined,
  );
  assert.equal(
    test({
      sharedInpaintGroupIdsByBlock: { [b.id]: ["linked"], unknown: ["linked"] },
    }),
    undefined,
  );
  assert.equal(
    test({ sourceEraseConstraintsByBlock: { [b.id]: owner, other: owner } }),
    undefined,
  );
  for (const dx of [-4, 0, 4]) {
    const i = x + dx - owner.bounds.x + (y - owner.bounds.y) * owner.bounds.w;
    owner.data[i] = 0;
    assert.equal(probe(s), undefined);
    owner.data[i] = 1;
  }
  assert(probe(s));
});

it("retains dots, rules, compromised edges and genuine screen gradients", () => {
  const controls: Array<(s: Setup) => void> = [
    (s) => {
      s.bitmap[at(80, 80) + 3] = 200;
    },
    (s) => {
      s.bitmap[at(81, 80)] = 10;
    },
    (s) => {
      mark(s.bitmap, 80, 80, 0);
    },
    (s) => {
      for (let x = 48; x < 112; x++) mark(s.bitmap, x, 89, 5);
    },
    (s) => {
      for (let y = 48; y < 176; y++) mark(s.bitmap, 64, y, 90);
    },
    (s) => {
      for (let y = 48; y < 176; y += 5)
        for (let x = 48; x < 112; x += 5) mark(s.bitmap, x, y, 99);
    },
    (s) => {
      for (let y = 48; y < 176; y++)
        for (let x = 48; x < 112; x++) mark(s.bitmap, x, y, 248 - (x >> 2));
    },
    (s) => {
      s.bitmap[at(64, 54) + 1]++;
    },
    (s) => {
      s.options.typographySegmentation = undefined;
    },
    (s) => {
      s.text.score = 0.5;
    },
    (s) => {
      s.text.label = "onomatopoeia";
    },
  ];
  for (const edit of controls) {
    const s = fixture();
    edit(s);
    assert.equal(probe(s), undefined);
  }
});

it("validates the decoded luminance of each marked cell and rejects a one-byte retouch", () => {
  const { bitmap } = fixture();
  const starts: number[] = [];
  const inner = (offset: number) => [8, 16].includes(offset % 32);
  for (let y = 0; y < word.h; y += 8)
    for (let x = 0; x < word.w; x += 8)
      if (inner(x) || inner(y)) starts.push((word.y + y) * width + word.x + x);
  const codec = jpegRingingProbe(bitmap, width, "luminance");
  assert(!codec.select(Uint32Array.from(starts.slice(0, 63)), true));
  assert(codec.select(Uint32Array.from(starts), true));
  assert(starts.every(codec.edge));
  // Reproducing the source cell cannot authorize the area around its print.
  assert(starts.some((cell) => !codec.test(cell, () => false, true)));
  const p = 4 * starts[0];
  bitmap.fill(bitmap[p] - 1, p, p + 3);
  assert.equal(codec.edge(starts[0]), false);
  assert(codec.edge(starts[1]));
});

it("retains an unregistered gap dot and limits a faint edge to registered text", () => {
  const s = fixture(),
    { bitmap } = s;
  const skip = (x: number, y: number) =>
    Number(!(x === 80 && y === 80) && bitmap[at(x, y) + 1] < 230);
  mark(bitmap, 80, 80, 20);
  const patch = probe(s, () => ({ ...column(), detected: skip }));
  assert(patch);
  assert.equal(patch.data[(80 - frame.y) * frame.w + 80 - frame.x], 0);
  assert(patch.data.filter(Boolean).length < 2208);
  for (let y = 49; y <= 174; y += 32)
    for (let x = 49; x <= 110; x += 32) {
      mark(bitmap, x, y, 0);
      mark(bitmap, x + 1, y, 0);
      mark(bitmap, x, y + 1, 0);
    }
  assert.equal(
    probe(s, () => ({
      ...column(),
      detected: (x, y) =>
        Number((x - word.x) % 32 > 2 || (y - word.y) % 32 > 2),
    })),
    undefined,
  );
});

it("rejects an anchor that cuts through the far edge of a shared reading", () => {
  const s = fixture(),
    { b, options: o, owner } = s;
  const peer = { ...b, id: "peer" };
  const mask = { ...owner, data: owner.data.slice() };
  const shared = {
    ...o,
    page: { ...o.page, blocks: [b, peer] },
    sourceEraseConstraintsByBlock: { [b.id]: owner, [peer.id]: mask },
    bubbleLayoutConstraintBlockIds: [b.id, peer.id],
    sharedInpaintGroupIdsByBlock: { [b.id]: ["joined"], [peer.id]: ["joined"] },
  };
  assert.equal(probe({ ...s, options: shared }), undefined);
  const patch = probe(s);
  assert(patch);
  let edge = -1;
  patch.data.forEach((on, i) => {
    if (on && i % frame.w > edge % frame.w) edge = i;
  });
  const x = frame.x + (edge % frame.w) + 6,
    y = frame.y + Math.floor(edge / frame.w);
  owner.data[(y - owner.bounds.y) * owner.bounds.w + x - owner.bounds.x] = 0;
  assert.equal(probe(s), undefined);
});

it("rejects a rule joining columns, a straight pen mark and needles at the stroke edge", () => {
  const edits: Array<(buf: Buffer) => void> = [
    (buf) => {
      for (let x = 69; x < 90; x++) mark(buf, x, 63, 50);
    },
    (buf) => {
      for (let y = 61; y <= 66; y++) mark(buf, 61, y, 90);
    },
    (buf) => mark(buf, 61, 61, 0),
    (buf) => {
      for (let x = 57; x <= 59; x++) mark(buf, x, 64, 0);
    },
    (buf) => {
      mark(buf, 57, 64, 0);
      mark(buf, 58, 64, 0);
      mark(buf, 57, 63, 150);
    },
  ];
  for (const edit of edits) {
    const s = fixture();
    edit(s.bitmap);
    assert.equal(probe(s), undefined);
  }
});

it("distinguishes nearby grain from a dotted screen, a tinted donor, shading or a flat fill", () => {
  const edits: Array<(buf: Buffer) => void> = [
    (buf) => mark(buf, 63, 50, 214),
    (buf) => {
      for (let x = 62; x <= 64; x++) mark(buf, x, 50, 238);
    },
    (buf) => {
      buf[at(63, 49)] -= 6;
    },
    (buf) => {
      for (let y = 49; y < 176; y += 4)
        for (let x = 49; x < 112; x += 4)
          if (buf[at(x, y) + 1] >= 245) mark(buf, x, y, 240);
    },
    (buf) => {
      for (let y = 48; y < 176; y++)
        for (let x = 48; x < 112; x++)
          if (buf[at(x, y) + 1] >= 228) mark(buf, x, y, 253);
    },
    (buf) => {
      for (let y = 48; y < 112; y++)
        for (let x = 48; x < 80; x++)
          if (buf[at(x, y) + 1] >= 245) mark(buf, x, y, 248);
    },
  ];
  for (const edit of edits) {
    const s = fixture();
    edit(s.bitmap);
    assert.equal(probe(s), undefined);
  }
});

it("respects a cancelled page before measuring the first reading", () => {
  const { options } = fixture(),
    signal = AbortSignal.abort();
  assert.throws(() => buildPatternPageMask({ ...options, signal }), {
    name: "AbortError",
  });
});
