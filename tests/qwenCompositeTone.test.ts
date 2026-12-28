import { describe, expect, it } from "vitest";
import { compositeQwenArtwork } from "../src/main/inpainting/qwenTextArtwork";
import {
  matchQwenCompositeTone,
  qwenToneTarget,
} from "../src/main/inpainting/qwenCompositeTone";

const width = 128,
  height = 104;
const at = (x: number, y: number) => y * width + x;

function artwork(shift = 12) {
  const size = width * height;
  const stencil = new Uint8Array(size);
  const ownership = new Uint8Array(size);
  const clean = Buffer.alloc(size * 4, 255);
  const decoded = Buffer.from(clean);
  const original = Buffer.from(clean);
  const controller = new AbortController();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = at(x, y);
      const distance = Math.min(x - 38, 85 - x, y - 23, 80 - y);
      const pen = y === 56;
      stencil[i] = Number(distance >= 0);
      ownership[i] = Number(distance >= -11);
      for (let c = 0; c < 3; c++) {
        const k = i * 4 + c;
        const tone = 218 - 10 * c + Math.floor((x + y) / 12);
        clean[k] = pen ? 0 : tone;
        decoded[k] = pen ? 0 : tone - shift;
        original[k] =
          distance < -2 ? clean[k] : distance < 3 ? 255 : [29, 78, 216][c];
      }
    }
  const target = { ownership, signal: controller.signal };
  const run = (enable = true, weights?: Float32Array) =>
    compositeQwenArtwork(
      original,
      decoded,
      stencil,
      width,
      height,
      weights,
      enable
        ? {
            request: { speechBubble: false, compositeOwnership: ownership },
            signal: target.signal,
          }
        : undefined,
    );
  return {
    stencil,
    ownership,
    clean,
    decoded,
    original,
    target,
    controller,
    run,
  };
}

function error(pixels: Buffer, wanted: Buffer) {
  let total = 0;
  for (let i = 0; i < pixels.length; i++)
    total += Math.abs(pixels[i] - wanted[i]);
  return total;
}

function whiteRim() {
  const f = artwork();
  const set = (x: number, y: number, shade: number) => {
    const offset = 4 * at(x, y);
    f.original.fill(shade, offset, offset + 3);
  };
  for (let y = 28; y < 49; y++) {
    for (let x = 26; x < 39; x++) {
      const p = 4 * at(x, y);
      f.decoded.fill(210, p, p + 3);
      if (x < 38)
        set(x, y, x < 32 ? 225 : x === 32 ? 230 : x === 33 ? 246 : 254);
      else f.original.set([25, 99, 215], p);
    }
  }
  return { ...f, set };
}

describe("Qwen soft composite tone matching", () => {
  it("limits the adjustment to non-balloon predictions with explicit composite ownership", () => {
    const {
      ownership,
      controller: { signal },
    } = artwork();
    const options = { speechBubble: false, compositeOwnership: ownership };
    expect(qwenToneTarget(options, signal)).toEqual({ ownership, signal });
    expect(
      qwenToneTarget({ ...options, speechBubble: true }, signal),
    ).toBeUndefined();
    expect(
      qwenToneTarget({ compositeOwnership: ownership }, signal),
    ).toBeUndefined();
    expect(
      qwenToneTarget({ ...options, illustratedTitle: "brush" }, signal),
    ).toBeUndefined();
    expect(qwenToneTarget({ speechBubble: false }, signal)).toBeUndefined();
  });

  it("recovers a known gradient and preserves dark linework through coloured lettering", () => {
    const f = artwork();
    const before = Buffer.from(f.original);
    const decoded = Buffer.from(f.decoded);
    const prior = f.run(false),
      next = f.run();
    expect(error(next, f.clean)).toBeLessThan(0.15 * error(prior, f.clean));
    expect(f.original.equals(before)).toBe(true);
    expect(f.decoded.equals(decoded)).toBe(true);
    let leaked = 0,
      alpha = 0,
      pen = 0;
    for (let i = 0; i < f.stencil.length; i++) {
      const p = i * 4;
      if (
        (!f.ownership[i] ||
          prior.readUInt32LE(p) === f.original.readUInt32LE(p)) &&
        prior.readUInt32LE(p) !== next.readUInt32LE(p)
      )
        leaked++;
      if (prior[p + 3] !== next[p + 3]) alpha++;
      if (Math.floor(i / width) === 56 && next[p] !== 0) pen++;
    }
    expect({ leaked, alpha, pen }).toEqual({ leaked: 0, alpha: 0, pen: 0 });
  });

  it("keeps a bright outline from returning through the feather", () => {
    const f = artwork();
    const p = 4 * at(33, 39);
    f.original.fill(255, p, p + 3);
    const next = f.run(),
      prior = f.run(false);
    expect(next[p + 2]).toBeLessThan(prior[p + 2]);
    expect(next[p + 2]).toBeGreaterThanOrEqual(prior[p + 2] - 20);
  });

  it("follows a broad fading rim only through the first owned, opaque pixel", () => {
    const f = whiteRim();
    const prior = f.run(false),
      next = f.run();
    const outer = 4 * at(32, 39),
      inner = 4 * at(33, 39);
    expect(prior[outer]).toBe(230);
    expect(next[outer]).toBeLessThan(prior[outer]);
    expect(next[outer]).toBeGreaterThanOrEqual(prior[outer] - 10);
    expect(Math.abs(next[inner] - prior[inner])).toBeLessThanOrEqual(20);
    expect(next[outer - 4]).toBe(f.original[outer - 4]);
    expect(next[outer + 3]).toBe(255);
    for (const x of [32, 31]) {
      const q = whiteRim();
      const p = 4 * at(x, 39);
      q.original[p + 3] = 252;
      expect(q.run().readUInt32LE(outer)).toBe(q.original.readUInt32LE(outer));
      q.original[p + 3] = 255;
      q.decoded[p + 3] = 252;
      expect(q.run().readUInt32LE(outer)).toBe(q.original.readUInt32LE(outer));
    }
    f.ownership[at(32, 39)] = 0;
    expect(f.run().readUInt32LE(outer)).toBe(f.original.readUInt32LE(outer));
  });

  it("rejects a glint, a crossing, a colour trim, shading or a change in the decoded drawing", () => {
    const outer = 4 * at(32, 39);
    for (const change of [
      (q: ReturnType<typeof whiteRim>) => {
        q.set(33, 38, 200);
        q.set(33, 40, 200);
      },
      (q: ReturnType<typeof whiteRim>) => q.set(32, 39, 38),
      (q: ReturnType<typeof whiteRim>) => {
        q.original[outer] = 219;
      },
      (q: ReturnType<typeof whiteRim>) => {
        q.original[4 * at(33, 39)] = 218;
      },
      (q: ReturnType<typeof whiteRim>) => q.set(31, 39, 209),
      (q: ReturnType<typeof whiteRim>) => {
        q.decoded[outer] = 229;
      },
      (q: ReturnType<typeof whiteRim>) => q.set(38, 39, 212),
    ]) {
      const q = whiteRim();
      change(q);
      expect(q.run().readUInt32LE(outer)).toBe(q.original.readUInt32LE(outer));
    }
  });

  it("leaves isolated specks, dotted lines, dashes and slanted accents next to a real rim intact", () => {
    const marks = [
      (x: number, y: number) => x === 32 && y === 39,
      (x: number, y: number) => x === 32 && Math.abs(y - 39) < 2,
      (x: number, y: number) => x === 32 && Math.abs(y - 39) < 3,
      (x: number, y: number) => x === 32 && (y - 39) % 4 === 0,
      (x: number, y: number) => x + y === 71,
      (_x: number, y: number) => y === 39,
    ];
    for (const mark of marks) {
      for (const shade of [225, 228, 230, 233, 237, 240]) {
        const q = whiteRim();
        for (let y = 28; y < 49; y++)
          for (let x = 26; x <= 32; x++) q.set(x, y, mark(x, y) ? shade : 225);
        const result = q.run();
        for (let y = 28; y < 49; y++) {
          const p = 4 * at(32, y);
          expect(result.readUInt32LE(p)).toBe(q.original.readUInt32LE(p));
        }
      }
    }
  });

  it("does not connect short bright details across a sudden change of tone", () => {
    const q = whiteRim();
    for (let y = 28; y < 49; y++) q.set(32, y, y % 2 ? 236 : 229);
    const result = q.run();
    for (let y = 28; y < 49; y++) {
      const p = 4 * at(32, y);
      expect(result.readUInt32LE(p)).toBe(q.original.readUInt32LE(p));
    }
  });

  it("keeps the previous edit for masked-out peers, transparency and custom weights", () => {
    const f = artwork();
    const weights = Float32Array.from(f.stencil, (v) => v * 0.6);
    expect(f.run(true, weights).equals(f.run(false, weights))).toBe(true);
    const i = at(33, 39);
    f.ownership[i] = 0;
    expect(f.run().equals(f.run(false))).toBe(true);
    f.ownership[i] = 1;
    f.original[i * 4 + 3] = 249;
    expect(f.run().equals(f.run(false))).toBe(true);
    f.original[i * 4 + 3] = 255;
    f.decoded[i * 4 + 3] = 253;
    expect(f.run().equals(f.run(false))).toBe(true);
    f.controller.abort(new Error("cancelled"));
    expect(() => f.run()).toThrow("cancelled");
  });

  it("keeps a neutral screen, an unsupported entire crop and an unverified cast unchanged", () => {
    const f = artwork();
    f.ownership.fill(1);
    expect(f.run().equals(f.run(false))).toBe(true);
    const neutral = artwork();
    for (let p = 0; p < neutral.original.length; p += 4)
      neutral.original.fill(neutral.original[p], p, p + 3);
    expect(neutral.run().equals(neutral.run(false))).toBe(true);
    for (const shift of [0, 42]) {
      const g = artwork(shift);
      expect(g.run().equals(g.run(false))).toBe(true);
    }
  });

  it("declines an oversized or mismatched domain before solving", () => {
    const { original, stencil, target, decoded } = artwork();
    const field = { original, stencil, width, height };
    for (const n of [1_000_001, 4]) {
      const alpha = new Float32Array(n);
      expect(
        matchQwenCompositeTone(target, field, alpha, decoded, original),
      ).toBe(original);
    }
    const n = 250 * 250;
    const source = Buffer.alloc(n * 4, 255);
    const mask = new Uint8Array(n).fill(1);
    expect(
      matchQwenCompositeTone(
        { ...target, ownership: mask },
        { original: source, stencil: mask, width: 250, height: 250 },
        new Float32Array(n).fill(1),
        source,
        source,
      ),
    ).toBe(source);
  });
});
