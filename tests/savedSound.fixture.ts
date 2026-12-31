import { erasedSoundStrokes } from "../src/main/inpainting/erasedSoundStrokes";

import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

export function placard(cols = 6, rows = 3) {
  const box = { x: 43, y: 37, w: 42 * cols + 20, h: 40 * rows + 36 },
    { w, h } = box;
  const width = w + box.x + 30,
    mask = new Uint8Array(width * (h + box.y + 14));
  const before = Buffer.alloc(w * h * 4, 255),
    after = Buffer.from(before);
  const at = (x: number, y: number) => 4 * (y * w + x);
  function letter(col: number, row: number, kept = false, masked = true) {
    const x0 = col * 42 + 17,
      y0 = row * 40 + 18;
    for (let y = 0; y < 26; y++)
      for (let x = 0; x < 21; x++) {
        if (x % 9 > 2 && y % 11 > 3) continue;
        const i = at(x + x0, y + y0);
        before.set(col % 2 === 0 ? [141, 121, 212] : [183, 146, 94], i);
        if (kept) before.copy(after, i, i, i + 3);
        mask[(box.y + y + y0) * width + box.x + x + x0] = Number(masked);
      }
  }
  for (let row = 0; row < rows; row++) {
    const a = at(5, row * 40 + 9);
    before.fill(84, a, a + 4 * (w - 10));
    after.fill(84, a, a + 4 * (w - 10));
    for (let col = 0; col < cols; col++) letter(col, row);
  }
  const snapshot = { before, after, box, width, mask };
  const accepted = () => erasedSoundStrokes(box, before, after, mask, width);
  return { snapshot, letter, accepted };
}

export function paintedPaper(cols = 8, rows = 4) {
  const { snapshot } = placard(cols, rows);
  const {
    box: { w, h, x, y },
    before,
    after,
    mask,
    width,
  } = snapshot;
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const k = 4 * (r * w + c);
      const back =
        (Math.floor(r / 6) + Math.floor(c / 6)) % 2
          ? [20, 46, 94, 255]
          : [142, 169, 194, 255];
      after.set(back, k);
      before.set(
        mask[(y + r) * width + x + c] ? [253, 251, 249, 255] : back,
        k,
      );
    }
  return snapshot;
}

export function title(vertical = false, colour = false, round = false) {
  const box = {
    x: 11,
    y: 17,
    w: vertical ? 138 : 282,
    h: vertical ? 282 : 138,
  };
  const width = box.w + 26;
  const before = Buffer.alloc(box.w * box.h * 4, 255),
    after = Buffer.from(before);
  const mask = new Uint8Array(width * (box.h + 31));
  const tint = colour ? [112, 72, 31] : [89, 89, 89];
  const visit = (
    x: number,
    y: number,
    w: number,
    h: number,
    put: (k: number, m: number) => void,
  ) => {
    for (let i = x; i < x + w; i++)
      for (let j = y; j < y + h; j++) {
        const a = vertical ? j : i,
          b = vertical ? i : j;
        put(4 * (b * box.w + a), (box.y + b) * width + box.x + a);
      }
  };
  const backing = (x: number, y: number, w: number, h: number) =>
    visit(x, y, w, h, (k) => {
      before.set(tint, k);
      after.set(tint, k);
    });
  if (round) {
    backing(132, 68, 100, 5);
    for (const cx of [133, 182, 231]) {
      for (let dy = -24; dy <= 24; dy++) {
        const radius = Math.floor(Math.sqrt(24 * 24 - dy * dy));
        backing(cx - radius, 70 + dy, 2 * radius + 1, 1);
      }
    }
    // Detached decorative dots are untouched when only the inverse type changes.
    for (const x of [260, 269]) backing(x, 68, 4, 4);
  } else backing(106, 47, 158, 48);
  const letter = (x: number, y: number, w: number, h: number, level = 255) =>
    visit(x, y, w, h, (k, m) => {
      before.fill(level, k, k + 3);
      mask[m] = 1;
    });
  for (let i = 0; i < 3; i++) {
    const x = 122 + 49 * i;
    letter(x, 55, 6, 30);
    letter(x, 55, 22, 5);
    letter(x, 80, 22, 5);
  }
  for (const x of [31, 69]) letter(x, 39, 18, 67, 38);
  const restore = (x: number, y: number, w: number, h: number) =>
    visit(x, y, w, h, (k, m) => {
      before.copy(after, k, k, k + 4);
      mask[m] = 0;
    });
  const check = () => erasedSoundStrokes(box, before, after, mask, width);
  return { box, mask, before, after, check, visit, restore, backing, letter };
}

// The tips overlap the neighbor's block, but not the neighbor's ink.
// Both dot-filled faces touch the same outline and form one dark component.
export function scene() {
  const page = makePage();
  page.width = page.height = 1000;
  const block = page.blocks[0],
    box = { x: 300, y: 210, w: 182, h: 240 };
  block.bbox = box;
  block.textRole = "sound";
  block.sourceText = "ガッ";
  block.renderBbox = { ...box };
  const peer = {
    ...block,
    id: "nearby",
    sourceText: "はは",
    bbox: { x: 300, y: 410, w: 180, h: 220 },
    renderBbox: { x: 288, y: 415, w: 210, h: 228 },
  };
  page.blocks.push(peer);
  const detection = makeFilledDetection(
    "onomatopoeia",
    1,
    [342, 432, 377, 515],
  );
  const bitmap = Buffer.alloc(page.width * page.height * 4, 255);
  const before = Buffer.alloc(box.w * box.h * 4, 255),
    after = Buffer.from(before),
    mask = new Uint8Array(page.width * page.height);
  const at = (x: number, y: number) => (box.y + y) * page.width + box.x + x;
  const paint = (x: number, y: number, level: number, clear = true) => {
    const id = at(x, y);
    bitmap.fill(level, id * 4, id * 4 + 3);
    if (x < 0 || y < 0 || x >= box.w || y >= box.h) return;
    const i = 4 * (y * box.w + x);
    before.fill(level, i, i + 3);
    if (!clear) after.fill(level, i, i + 3);
    else if (level < 255) mask[id] = 1;
  };
  const frame = (x: number, y: number, w: number, h: number) => {
    for (let j = -7; j < h + 7; j++)
      for (let i = -7; i < w + 7; i++) {
        const edge = i < 0 || j < 0 || i >= w || j >= h;
        const dot = i % 8 >= 2 && i % 8 < 5 && j % 8 >= 2 && j % 8 < 5;
        paint(x + i, y + j, edge || dot ? 0 : 255);
      }
  };
  frame(16, 16, 128, 96);
  frame(112, 128, 40, 96);
  for (let y = 118; y < 123; y++)
    for (let x = 117; x < 126; x++) paint(x, y, 0);
  for (let y = 222; y < 305; y++)
    for (let x = 42; x < 77; x++) paint(x, y, 25, false);
  const options = {
    page,
    width: page.width,
    height: page.height,
    mode: "flux-region" as const,
    bitmap,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: {
      imageWidth: page.width,
      imageHeight: page.height,
      detections: [detection],
    },
    blockIds: [block.id],
  };
  const saved = { before, after, mask, width: page.width, box };
  const restore = (x: number, y: number, w: number, h: number) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const k = 4 * (j * box.w + i);
        before.copy(after, k, k, k + 4);
        mask[at(i, j)] = 0;
      }
  };
  return {
    options,
    page,
    block,
    peer,
    saved,
    box,
    before,
    after,
    mask,
    detection,
    paint,
    restore,
    at,
  };
}
