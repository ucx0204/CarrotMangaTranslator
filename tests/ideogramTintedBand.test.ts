import { expect, it } from "vitest";
import {
  finishReviewedBand,
  preserveTintedBand,
} from "../src/main/inpainting/ideogramTintedBand";
import {
  bboxToPixelRect,
  rectsTouchOrOverlap,
} from "../src/main/inpainting/maskGeometry";
import {
  fixture,
  action,
  width,
  height,
  box as titleBox,
  at,
} from "./ideogramTitleRow.fixture";

function stock() {
  const width = 320,
    height = 108;
  const box = { x: 8, y: 34, w: 304, h: 40 };
  const source = Buffer.alloc(4 * width * height),
    result = Buffer.alloc(source.length);
  const mask = new Uint8Array(width * height).fill(1);
  const owner = {
    bounds: { x: 0, y: 0, w: width, h: height },
    data: mask.slice(),
  };
  const image = { width, height, source, result, box, mask };
  const pos = (x: number, y: number) => 4 * (width * y + x);
  const white = [248, 249, 250, 255];
  const rule = [240, 249, 168, 255];
  const bar = (y: number, color = white) =>
    source.fill(Buffer.from(color), pos(0, y), pos(0, y + 1));
  for (let x = 0; x < width; x++) {
    const v = Math.floor(x * 0.28);
    for (let y = 0; y < height; y++) {
      const i = pos(x, y);
      result.set([145 + v, 94 + v, 66 + v, 255], i);
      source.set(
        [
          145 + Math.floor(v / 2),
          135 + Math.floor(v / 2),
          13 + Math.floor(v / 2),
          255,
        ],
        i,
      );
      if (x % 36 >= 27 && x % 36 < 32 && y >= 46 && y < 63)
        source.set(white, i);
    }
  }
  for (const y of [22, 23, 24, 25, 80, 81, 82, 83]) bar(y);
  for (const y of [30, 31, 74, 75]) bar(y, rule);
  return {
    bar,
    rule,
    white,
    source,
    result,
    mask,
    owner,
    box,
    pos,
    run: () => preserveTintedBand(image, owner),
  };
}
it.each([-2, 0, 5])(
  "recovers transmissive ink with a measured margin of %i pixels",
  (n) => {
    const { result, source, run, box, pos, mask } = stock();
    const p = pos(100, 50);
    const original = Buffer.from(source);
    const prior = Buffer.from(result);
    box.y -= n;
    box.h += 2 * n;
    if (n > 0) mask[pos(140, box.y) / 4] = 0;
    run();
    expect(source.equals(original)).toBe(true);
    expect(result[p + 2]).toBeLessThan(31);
    expect(result[p + 2]).toBeGreaterThan(22);
    expect(result[p + 1]).toBeGreaterThan(145);
    expect(mask[p / 4]).toBe(1);
    expect(result[pos(2, 50)]).toBe(prior[pos(2, 50)]);
    expect(result[pos(200, box.y - 1)]).toBe(prior[pos(200, box.y - 1)]);
    expect(result[pos(200, box.y + box.h)]).toBe(
      prior[pos(200, box.y + box.h)],
    );
    if (n >= 0) expect(mask[pos(20, 34) / 4]).toBe(0);
  },
);
type Stock = ReturnType<typeof stock>;
const rejected: ((q: Stock) => void)[] = [
  (q) => {
    q.box.h = 23;
  },
  (q) => {
    q.box.h = 121;
  },
  (q) => {
    q.box.w = 160;
  },
  (q) => {
    q.box.y += 4;
  },
  (q) => {
    q.box.h -= 6;
  },
  (q) => {
    q.bar(52);
  },
  (q) => {
    q.bar(31);
  },
  (q) => {
    q.bar(78, q.rule);
  },
  (q) => {
    q.bar(30);
    q.bar(31);
  },
  (q) => {
    for (let y = 34; y < 74; y++)
      for (let x = 0; x < 320; x++) {
        const i = q.pos(x, y);
        const d = Math.floor(x * 0.1);
        q.result.set(
          [
            145 + Math.floor(x * 0.14) + d,
            135 + Math.floor(x * 0.14) + d,
            13 + Math.floor(x * 0.14) + d,
            255,
          ],
          i,
        );
      }
  },
  (q) => {
    q.bar(24, [10, 10, 10, 255]);
    q.bar(25, [10, 10, 10, 255]);
  },
  (q) => {
    q.source[q.pos(32, 31) + 3] = 0;
    q.source[q.pos(32, 30) + 3] = 0;
  },
  (q) => {
    q.owner.data[q.pos(40, 55) / 4] = 0;
  },
  (q) => {
    q.mask[q.pos(40, 55) / 4] = 0;
  },
  (q) => {
    q.source[q.pos(40, 55) + 3] = 0;
  },
  (q) => {
    q.result[q.pos(40, 55) + 3] = 0;
  },
  (q) => {
    q.source.set(q.white, q.pos(40, 35));
  },
  (q) => {
    q.source.set(q.white, q.pos(40, 71));
  },
  (q) => {
    q.result.fill(255);
  },
  (q) => {
    q.result.fill(Buffer.from([130, 140, 126, 255]));
  },
  (q) => {
    q.source.copy(q.result);
  },
  (q) => {
    q.source.copy(q.result);
    for (let y = 41; y <= 68; y++)
      q.result.fill(
        Buffer.from([32, 70, 20, 255]),
        q.pos(0, y),
        q.pos(0, y + 1),
      );
  },
  (q) => {
    for (const y of [34, 35, 36, 37, 69, 70, 71, 72, 73])
      q.bar(y, [141, 141, 141, 255]);
  },
];
it("leaves partial masks, unrelated frames, opaque paint and matched stock untouched", () => {
  for (const reject of rejected) {
    const q = stock();
    reject(q);
    const old = Buffer.from(q.result),
      before = q.mask.slice();
    q.run();
    expect(q.result.equals(old), reject.toString()).toBe(true);
    expect(Buffer.from(q.mask).equals(before)).toBe(true);
  }
});

const left = 120,
  top = 550;
function sequential(margin = 0) {
  const s = fixture(1);
  const q = stock();
  const { page, bitmap, b, review } = s;
  s.parent.bbox = titleBox(56, 53, 552, 430);
  s.title.box = [56, 53, 608, 483];
  s.seal();
  b.bbox = titleBox(left, top - margin, q.box.w, q.box.h + 2 * margin);
  b.sourceText = "突然のご招待です";
  review.manualRegions[1].bbox = { ...b.bbox };
  const prior = new Uint8Array(width * height);
  prior.fill(1, at(160, 118), at(480, 118));
  bitmap.fill(
    Buffer.from([169, 155, 149, 255]),
    4 * at(160, 118),
    4 * at(480, 118),
  );
  page.inpaintedImagePath = "first.png";
  page.inpaintMaskPath = "first-mask.png";
  page.maskProvenance = "actual-mask";
  function pasteStrip(from: Buffer, into: Buffer) {
    for (let y = -20; y < q.box.h + 20; y++) {
      const p = q.pos(q.box.x, q.box.y + y);
      from.copy(into, 4 * at(left, top + y), p, p + 4 * q.box.w);
    }
  }
  pasteStrip(q.source, bitmap);
  const next = action(s, b.id, prior);
  pasteStrip(q.result, next.result);
  return { ...next, s, prior };
}

it.each([0, 3])(
  "keeps earlier artwork and recovers the same colour with a %i px margin",
  async (margin) => {
    const first = sequential(margin),
      later = sequential(margin);
    const { page } = first.s;
    delete page.inpaintedImagePath;
    delete page.inpaintMaskPath;
    delete page.maskProvenance;
    first.edit.working.assetPath = page.imagePath;
    const before = Buffer.from(later.s.bitmap);
    const owner = later.c.inpaintCompositeMasks[0].data.slice();
    const prior = later.prior.slice();
    const allowed = later.c.pageMask.slice();
    await first.paste();
    await later.paste();
    expect(later.result.equals(first.result)).toBe(true);
    expect(later.result[4 * at(left + 80, top + 18) + 2]).toBeLessThan(31);
    expect(Buffer.from(later.c.pageMask).equals(first.c.pageMask)).toBe(true);
    expect(later.s.bitmap.equals(before)).toBe(true);
    expect(Buffer.from(later.prior).equals(prior)).toBe(true);
    expect(
      Buffer.from(later.c.inpaintCompositeMasks[0].data).equals(owner),
    ).toBe(true);
    const leaks = later.c.pageMask.some((v, k) =>
      v
        ? !allowed[k] || !!prior[k]
        : before.readUInt32LE(4 * k) !== later.result.readUInt32LE(4 * k),
    );
    expect(leaks).toBe(false);
  },
);

it("rejects distinct views of the same mask bytes without modifying the response or inputs", async () => {
  const { c, s, edit, result, prior } = sequential();
  const owner = c.inpaintCompositeMasks[0];
  owner.bounds = { x: 0, y: 0, w: width, h: height };
  owner.data = c.pageMask.subarray();
  expect(owner.data).not.toBe(c.pageMask);
  expect(owner.data.buffer).toBe(c.pageMask.buffer);
  const mask = Buffer.from(c.pageMask),
    source = Buffer.from(s.bitmap),
    response = Buffer.from(result),
    earlier = Buffer.from(prior);
  const box = bboxToPixelRect(s.b.bbox, s.page, "center");
  await finishReviewedBand(edit, [{ block: s.b, box }], result, c, {
    bboxToPixelRect,
    rectsTouchOrOverlap,
  });
  expect(mask.equals(c.pageMask)).toBe(true);
  expect(mask.equals(owner.data)).toBe(true);
  expect(source.equals(s.bitmap)).toBe(true);
  expect(response.equals(result)).toBe(true);
  expect(earlier.equals(prior)).toBe(true);
});

type Later = ReturnType<typeof sequential>;
const conflicts: ((s: Later) => void)[] = [
  ({ prior }) => {
    prior[at(left + 2, top + 8)] = 1;
  },
  ({ prior }) => {
    prior[at(left + 3, top - 11)] = 1;
  },
  ({ edit }) => {
    edit.working.assetPath = "other";
  },
  ({ edit }) => {
    edit.loadMaskArtifact = async () => new Uint8Array(1);
  },
  ({ edit }) => {
    edit.loadMaskArtifact = async () => {
      throw new Error("missing");
    };
  },
  ({ edit, prior }) => {
    edit.loadMaskArtifact = async () => {
      edit.page.updatedAt = "changed";
      return prior;
    };
  },
  ({ edit, prior }) => {
    edit.loadMaskArtifact = async () => {
      edit.page.inpaintedImagePath = "other";
      return prior;
    };
  },
  ({ s }) => {
    s.page.maskProvenance = "retouch-updated";
  },
  ({ s }) => {
    s.a.bbox = s.b.bbox;
  },
  ({ s }) => {
    s.review.manualRegions.pop();
  },
  ({ s }) => {
    s.title.box = [left, top, left + 20, top + 15];
  },
  ({ c }) => {
    c.inpaintWindowConstraints[0] = c.inpaintCompositeMasks[0];
  },
  ({ c }) => {
    c.validationWindowMasks[0] = { ...c.inpaintCompositeMasks[0] };
  },
  ({ c }) => {
    c.pageMask[at(left + 10, top - 2)] = 0;
  },
];
it("leaves the response intact for ambiguous selections, missing proof and prior ink on either the band or its rules", async () => {
  for (const reject of conflicts) {
    const q = sequential(3);
    reject(q);
    const p = 4 * at(left + 80, top + 18);
    const value = q.result.readUInt32LE(p);
    await q.paste();
    expect(q.result.readUInt32LE(p), reject.toString()).toBe(value);
    expect(q.c.pageMask[at(left, top)]).toBe(1);
  }
});
