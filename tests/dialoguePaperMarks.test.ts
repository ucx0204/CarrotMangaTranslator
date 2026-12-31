import { expect, it } from "vitest";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  width,
  height,
  index,
  printedBalloon,
  straddlingStroke,
} from "./dialogueMarkScene.fixture";
it.each(["ideogram-4.6-q4", "qwen-image-2.1"] as const)(
  "finishes punctuation in a shared balloon and the undetected half of a kana for %s",
  async (model) => {
    const { block, edit, context, source, result, erase } =
      printedBalloon(model);
    edit.options.sharedInpaintGroupIdsByBlock = { [block.id]: ["shared"] };
    const original = Buffer.from(source);
    await erase();
    expect(result.equals(Buffer.alloc(source.length, 255))).toBe(true);
    expect(source.equals(original)).toBe(true);
    expect(
      [index(41, 113), index(41, 123), index(83, 53)].map(
        (i) => context.pageMask[i],
      ),
    ).toEqual([1, 1, 1]);
    expect(context.pageMask[index(74, 41)]).toBe(0);
  },
);
it.each([
  "column",
  "row",
  "guard",
  "outside",
  "shade",
  "uneven",
  "other",
  "one-sided",
  "tinted",
] as const)(
  "corrects only an isolated dip between equally measured neutral samples (%s)",
  (kind) => {
    const { context, result, edit, source, block, owner, erase } =
      printedBalloon();
    const target = index(45, 39),
      centre = index(41, 29),
      step = kind === "row" ? 1 : width;
    const data = context.pageMask.slice(),
      pixels = new Uint8Array(width * height * 3).fill(251),
      next = centre + step;
    for (const i of [centre - step, centre, next]) {
      data[i] = context.pageMask[i] = 1;
      pixels.fill(243, i * 3, i * 3 + 3);
    }
    source.fill(246, centre * 4, centre * 4 + 3);
    if (kind === "uneven") pixels.fill(244, next * 3, next * 3 + 3);
    if (kind === "tinted") pixels[next * 3 + 1] = 242;
    if (kind === "shade") source.fill(244, centre * 4, centre * 4 + 3);
    if (kind === "one-sided") data[next] = context.pageMask[next] = 0;
    if (kind === "other") data[next] = 0;
    if (kind === "outside") owner.data[next] = 0;
    if (kind === "guard") {
      edit.options.protectedMask = new Uint8Array(width * height);
      edit.options.protectedMask[next] = 1;
    }
    context.measuredPaper = [
      { blockId: block.id, patch: { bounds: owner.bounds, data, pixels } },
    ];
    const original = Buffer.from(source);
    erase();
    const yes = kind === "column" || kind === "row";
    expect(result[4 * target]).toBe(yes ? 255 : 251);
    expect(result[4 * centre]).toBe(yes ? 255 : 243);
    expect(context.pageMask[index(42, 31)]).toBe(0);
    expect(source.equals(original)).toBe(true);
  },
);

it.each([
  ["measured", 255, 255],
  ["unmeasured", 251, 242],
  ["peer", 251, 242],
  ["outside", 251, 242],
  ["dark", 251, 236],
  ["ink", 251, 242],
  ["tint", 251, 241],
  ["alpha", 251, 242],
  ["shade", 251, 242],
  ["broad", 251, 242],
  ["guarded", 255, 242],
] as const)(
  "respects the measured fringe of a white balloon near its curved border (%s)",
  (kind, expectedTarget, expectedFringe) => {
    const { context, result, edit, source, block, erase } = printedBalloon();
    const target = index(45, 39),
      fringe = index(39, 38);
    const data = context.pageMask.slice(),
      pixels = new Uint8Array(width * height * 3).fill(251);
    const n = kind === "broad" ? 45 : 1;
    for (let t = 0; t < n; t++) {
      const i = fringe + width * t;
      data[i] = context.pageMask[i] = 1;
      pixels.fill(242, 3 * i, 3 * i + 3);
    }
    if (kind === "outside" || kind === "unmeasured") data[fringe] = 0;
    if (kind === "dark") pixels.fill(236, 3 * fringe, 3 * fringe + 3);
    if (kind === "ink") source.fill(22, 4 * fringe, 4 * fringe + 3);
    if (kind === "tint") pixels[3 * fringe] = 241;
    if (kind === "alpha") source[4 * fringe + 3] = 240;
    if (kind === "shade") source.fill(249, 4 * fringe, 4 * fringe + 3);
    if (kind === "guarded") {
      edit.options.protectedMask = new Uint8Array(width * height);
      edit.options.protectedMask[fringe] = 1;
    }
    if (kind === "unmeasured") {
      for (let i = 0; i < data.length; i++)
        if (data[i]) result.fill(251, 4 * i, 4 * i + 3);
      result.fill(242, 4 * fringe, 4 * fringe + 3);
    } else {
      context.measuredPaper = [
        {
          blockId: kind === "peer" ? "another" : block.id,
          patch: { bounds: { x: 0, y: 0, w: width, h: height }, data, pixels },
        },
      ];
      if (kind === "outside") result.fill(242, 4 * fringe, 4 * fringe + 3);
    }
    const sourceCopy = Buffer.from(source);
    erase();
    expect(source.equals(sourceCopy)).toBe(true);
    expect(result[4 * target]).toBe(expectedTarget);
    expect(result[4 * fringe]).toBe(expectedFringe);
  },
);

it.each(["own", "peer", "unselected", "unrelated", "manual"] as const)(
  "checks the exact joined-balloon partition under two overlapping OCR boxes (%s)",
  async (kind) => {
    const { block, page, context, result, edit, owner, erase } =
      printedBalloon();
    const peer = structuredClone(block);
    peer.id = "peer";
    peer.bbox = pixelsToBbox({ x: 80, y: 9, w: 38, h: 50 }, width, height);
    if (kind === "manual" && peer.bubbleLayout)
      peer.bubbleLayout.origin = "manual";
    page.blocks.push(peer);
    if (kind !== "unselected") context.validationBlockIds.push(peer.id);
    edit.options.bubbleLayoutConstraintBlockIds = [block.id, peer.id];
    edit.options.sharedInpaintGroupIdsByBlock = {
      [block.id]: ["one"],
      peer: [kind === "unrelated" ? "two" : "one"],
    };
    const peerMask = new Uint8Array(width * height);
    if (kind === "peer") peerMask[index(83, 53)] = 1;
    edit.options.sourceEraseConstraintsByBlock = {
      [block.id]: owner,
      peer: { bounds: owner.bounds, data: peerMask },
    };
    await erase();
    expect(result[index(82, 53) * 4]).toBe(kind === "own" ? 255 : 24);
  },
);

it("finishes an undetected punctuation dot centred on the half-open edge of a text box", async () => {
  const { mark, erase, result } = printedBalloon();
  mark(59, 102, 10, 12, false);
  mark(62, 118, 4, 4, true, false);
  await erase();
  expect(result[index(63, 120) * 4]).toBe(255);
});

it.each([
  "isolated",
  "unowned",
  "model line",
  "adjacent rule",
  "intact letter",
])(
  "limits the white-paper retry to a verified stroke tip (%s)",
  async (kind) => {
    const { mark, owner, erase, result, context } = printedBalloon();
    // The left side of the character abuts a vertical pen. Only its
    // bottom-right corner is still visible to the right of the pen.
    mark(37, 17, 1, 53, true, false);
    mark(52, 44, 2, 2, true);
    if (kind === "unowned") owner.data[index(52, 44)] = 0;
    if (kind === "intact letter") mark(40, 35, 14, 11, true);
    if (kind === "adjacent rule") mark(55, 17, 1, 53, true, false);
    if (kind === "model line") {
      for (let y = 17; y < 70; y++)
        result.fill(16, 4 * index(54, y), 4 * index(54, y) + 3);
    }
    context.pageMask[index(52, 44)] = 0;
    const check = (x: number, y: number) => result[4 * index(x, y)];
    await erase();
    expect(check(52, 44)).toBe(kind === "isolated" ? 255 : 24);
    expect(context.pageMask[index(52, 44)]).toBe(Number(kind === "isolated"));
    expect(check(37, 42)).toBe(24);
    if (kind === "adjacent rule") expect(check(55, 44)).toBe(24);
    if (kind === "model line") expect(check(54, 44)).toBe(16);
  },
);

it.each([
  "manual",
  "no-ink",
  "unselected",
  "sound",
  "other-engine",
  "deselected",
  "wrong-size",
  "shaded",
])(
  "leaves weak evidence or ineligible contexts untouched (%s)",
  async (reason) => {
    const { block, context, edit, erase, result } = printedBalloon();
    const options = edit.options;
    if (reason === "manual" && block.bubbleLayout)
      block.bubbleLayout.origin = "manual";
    if (reason === "no-ink") context.pageMask.fill(0);
    if (reason === "unselected") context.validationBlockIds = [];
    if (reason === "sound") block.textRole = "sound";
    if (reason === "other-engine")
      options.inpaintingEngine = { model: "flux-klein" };
    if (reason === "deselected") options.bubbleLayoutConstraintBlockIds = [];
    if (reason === "wrong-size") edit.working.height++;
    if (reason === "shaded")
      for (let i = 0; i < width * height; i++)
        if (result[4 * i] === 255) result.fill(206, 4 * i, 4 * i + 3);
    const before = Buffer.from(result),
      mask = context.pageMask.slice();
    await erase();
    expect(result.equals(before)).toBe(true);
    expect(context.pageMask).toEqual(mask);
  },
);

it.each([
  "sfx",
  "peer",
  "clip",
  "protected",
  "crossing-line",
  "colour",
  "isolated",
])(
  "vetoes a stroke sharing non-dialogue or protected pixels (%s)",
  async (reason) => {
    const { block, page, context, owner, edit, erase, result, mark } =
      printedBalloon();
    const i = index(82, 53);
    const frame = { x: 81, y: 52, w: 8, h: 3 };
    if (reason === "sfx")
      edit.options.typographySegmentation?.detections.push(
        makeFilledDetection("onomatopoeia", 1, [80, 51, 90, 56]),
      );
    if (reason === "peer")
      page.blocks.push({
        ...block,
        id: "peer",
        bbox: pixelsToBbox(frame, width, height),
      });
    if (reason === "clip") owner.data[i] = 0;
    if (reason === "protected") {
      edit.options.protectedMask = new Uint8Array(width * height);
      edit.options.protectedMask[i] = 1;
    }
    if (reason === "crossing-line") mark(87, 52, 50, 1, true, false);
    if (reason === "colour") result[i * 4] = 200;
    if (reason === "isolated") mark(72, 86, 5, 4, true, false);
    const protectedIndex =
      reason === "isolated" ? index(73, 87) : index(85, 53);
    await erase();
    expect(result[4 * protectedIndex]).toBe(24);
    expect(context.pageMask[protectedIndex]).toBe(0);
    expect(result[4 * index(41, 123)]).toBe(255);
  },
);
it.each([
  "joined",
  "unselected",
  "no lower erasure",
  "another balloon",
  "sfx",
  "colour",
  "protected",
  "manual",
] as const)(
  "restores both halves of a character at a balloon join only on measured paper (%s)",
  async (scenario) => {
    const { context, peer, block, options, erase, source, result } =
      straddlingStroke();
    if (scenario === "unselected") context.validationBlockIds = [block.id];
    if (scenario === "no lower erasure")
      context.pageMask.fill(0, index(56, 78));
    if (scenario === "another balloon")
      options.sharedInpaintGroupIdsByBlock = { lower: ["other"] };
    if (scenario === "sfx") peer.textRole = "sound";
    if (scenario === "manual" && peer.bubbleLayout)
      peer.bubbleLayout.origin = "manual";
    if (scenario === "colour") result[4 * index(64, 71)] += 55;
    if (scenario === "protected") {
      options.protectedMask = new Uint8Array(width * height);
      options.protectedMask[index(65, 71)] = 1;
    }
    const original = Buffer.from(source);
    await erase();
    expect(original.equals(source)).toBe(true);
    for (const i of [index(67, 71), index(64, 76), index(70, 80)]) {
      expect(result[4 * i]).toBe(scenario === "joined" ? 255 : 24);
      expect(context.pageMask[i]).toBe(scenario === "joined" ? 1 : 0);
    }
  },
);
it.each([
  "white",
  "tinted",
  "shadow",
  "ink",
  "protected",
  "unpainted",
  "neighbour",
  "translucent",
] as const)(
  "levels near-white ghosts on measured paper only (%s)",
  async (kind) => {
    const { result, context, edit, source, block, page, erase } =
      printedBalloon();
    const i = index(45, 39),
      j = index(46, 39);
    for (let k = 0; k < context.pageMask.length; k++) {
      if (context.pageMask[k]) result.fill(251, k * 4, k * 4 + 3);
      else if (kind === "tinted") source.fill(250, k * 4, k * 4 + 3);
    }
    if (kind === "ink") result.fill(108, j * 4, j * 4 + 3);
    if (kind === "shadow") result[j * 4] = 247;
    if (kind === "translucent") result[j * 4 + 3] = 125;
    if (kind === "unpainted") context.pageMask[i] = 0;
    if (kind === "protected") {
      edit.options.protectedMask = new Uint8Array(width * height);
      edit.options.protectedMask[i] = 1;
    }
    if (kind === "neighbour")
      page.blocks.push({
        ...block,
        id: "peer",
        textRole: "sound",
        bbox: pixelsToBbox({ x: 42, y: 38, w: 10, h: 16 }, width, height),
      });
    const before = Buffer.from(source);
    await erase();
    expect(source.equals(before)).toBe(true);
    expect(result[i * 4]).toBe(kind === "white" ? 255 : 251);
    expect(context.pageMask[i]).toBe(kind === "unpainted" ? 0 : 1);
  },
);

it.each([
  "parallel",
  "mirrored",
  "single",
  "opposite",
  "supported",
  "dark",
  "short",
  "wide",
] as const)(
  "preserves only repeated unregistered pale diagonals behind dark balloon text (%s)",
  async (kind) => {
    const { source, result, mark, erase, context } = printedBalloon();
    const strokes: number[] = [];
    const length = kind === "short" ? 6 : 10;
    const thickness = kind === "wide" ? 2 : 1;
    const line = (start: number, flip: boolean) => {
      for (let t = 0; t < length; t++) {
        const x = 59 + Math.floor(0.7 * (flip ? length - 1 - t : t));
        const y = start + t;
        mark(x, y, thickness, 1, true, kind === "supported" && t === 0);
        const v = t ? 161 : kind === "dark" ? 111 : 112;
        const i = index(x, y);
        for (let k = i; k < i + thickness; k++) {
          strokes.push(k);
          source.fill(v, 4 * k, 4 * k + 3);
          result.fill(v, 4 * k, 4 * k + 3);
        }
      }
    };
    line(35, kind === "mirrored");
    if (kind !== "single") line(55, kind === "mirrored" || kind === "opposite");
    const before = Buffer.from(source);
    await erase();
    const keep = kind === "parallel" || kind === "mirrored";
    expect(
      strokes.every((i) => result[4 * i] === (keep ? source[4 * i] : 255)),
    ).toBe(true);
    expect(strokes.every((i) => context.pageMask[i] === (keep ? 0 : 1))).toBe(
      true,
    );
    // The adjacent kana stroke and actual punctuation still need finishing.
    for (const i of [index(41, 123), index(83, 53)])
      expect(result[4 * i]).toBe(255);
    expect(source.equals(before)).toBe(true);
  },
);
