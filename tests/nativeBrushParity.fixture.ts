import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { trySoundBackdrop } from "../src/main/runtimeSupport/nativeSoundPaper";
import { makePage } from "./koharuTypographyMask.fixture";
import { measureSoundBackground } from "../src/main/inpainting/ideogramSoundBackground";
import { expect, it } from "vitest";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";
import { backgroundLineScene } from "./fixtures/backgroundSoundLines";
import { backgroundSoundScene } from "./fixtures/backgroundSoundInk";
import { backgroundSoundInk } from "../src/main/inpainting/backgroundSoundInk";
import {
  tryBrushStrokes,
  tryBrushLayers,
  tryBrushRow,
} from "../src/main/runtimeSupport/nativeSound";

export function verifyBrushStages() {
  it("matches donors and vertical pen lines behind foreground speech without changing the page", () => {
    for (const speed of [false, true]) {
      const { raw, frame, art } = speed
        ? backgroundLineScene({ mirror: true })
        : backgroundSoundScene({ dialogue: true });
      const { data: bitmap, width, height } = raw;
      const before = Buffer.from(bitmap);
      const page = { ...makePage(), width, height };
      const patch = compare(
        [speed ? "restoreSpeedLines" : "restoreBackdrop"],
        () =>
          measureSoundBackground(
            { width, height, bitmap, page, blockIds: [page.blocks[0].id] },
            frame,
          ),
      );
      expect(patch?.data.some(Boolean)).toBe(true);
      expect(patch?.data.some((bit, i) => bit && art[i])).toBe(false);
      expect(before.equals(bitmap)).toBe(true);
    }
  });
  it("distinguishes uncertain backdrop evidence from an unsupported crop", () => {
    const { raw, frame } = backgroundSoundScene();
    const source = { width: raw.width, bitmap: raw.data };
    const ink = new Uint8Array(frame.w * frame.h).fill(1);
    const open = ink.slice();
    expect(trySoundBackdrop(source, frame, { ink, open })).toBeNull();
    expect(
      trySoundBackdrop(source, { ...frame, x: -1 }, { ink, open }),
    ).toBeUndefined();
    expect(
      trySoundBackdrop(source, frame, { ink, open: open.subarray(1) }),
    ).toBeUndefined();
    const runtime = useRuntime({
      ...acquireRaster(),
      restoreBackdrop: () => 0,
    });
    try {
      const page = makePage();
      expect(
        measureSoundBackground(
          {
            ...source,
            height: raw.height,
            page,
            blockIds: [page.blocks[0].id],
          },
          frame,
        ),
      ).toBeUndefined();
    } finally {
      runtime.mockRestore();
    }
  });
  for (const mirror of [false, true]) {
    it(
      "keeps the exact front layer, clipped letters and approved brush tips with mirror " +
        mirror,
      () => {
        for (const scale of [1, 2] as const) {
          const { raw, frame } = backgroundSoundScene({
            mirror,
            scale,
            dialogue: "side",
            thinBalloon: true,
          });
          const before = Buffer.from(raw.data);
          const result = compare(
            ["brushSample", "brushRules", "brushStrokes", "brushLayers"],
            () => backgroundSoundInk(raw, frame),
          );
          expect(result?.glyphs.length).toBeGreaterThan(1);
          const guard = {
            x: frame.x + 31.25,
            y: frame.y + 5.5,
            w: 90.2,
            h: 8.7,
          };
          compare(["brushRules"], () =>
            backgroundSoundInk(raw, frame, [guard]),
          );
          compare(["brushRules"], () =>
            backgroundSoundInk(raw, frame, [frame]),
          );
          expect(before.equals(raw.data)).toBe(true);
        }
      },
    );
    it(
      "separates repeated lettering from vertical rules without opening a balloon, mirror " +
        mirror,
      () => {
        const { raw, frame } = backgroundLineScene({ mirror });
        const result = compare(
          ["brushSample", "brushStrokes", "brushLines"],
          () => backgroundSoundInk(raw, frame),
        );
        expect(result?.speedLines).toBe(true);
        compare(["brushLines"], () => backgroundSoundInk(raw, frame, [frame]));
      },
    );
  }
  it("preserves rejections of ordinary speed lines, coloured art and incomplete repeated text", () => {
    for (const opts of [
      { lines: false },
      { blocked: false, count: 2 },
      { count: 1 },
    ]) {
      const { raw, frame } = backgroundLineScene(opts);
      compare(["brushSample"], () => backgroundSoundInk(raw, frame));
    }
    const { raw, frame } = backgroundSoundScene();
    raw.data[4 * (frame.y * raw.width + frame.x) + 3] = 53;
    expect(
      compare(["brushSample"], () => backgroundSoundInk(raw, frame)),
    ).toBeUndefined();
    for (let i = 0; i < raw.data.length; i += 4)
      raw.data.set([0, 0, 255, 255], i);
    expect(
      compare(["brushSample"], () => backgroundSoundInk(raw, frame)),
    ).toBeUndefined();
  });
  it("preserves a native veto of lettering that overlaps protected ink", () => {
    const { raw, frame } = backgroundSoundScene();
    const veto = useRuntime({ brushLayers: () => 0 });
    try {
      expect(backgroundSoundInk(raw, frame)).toBeUndefined();
    } finally {
      veto.mockRestore();
    }
  });
  it("declines partial or inconsistent brush data without exposing native scratch planes", () => {
    const f = {
      gray: new Uint8Array(128 * 128),
      protected: new Uint8Array(128 * 128),
      w: 128,
      h: 128,
    };
    const axes = { ...f, min: 4, vertical: true };
    const s = { nib: 10, all: [{ x: 0, y: 5 }], bars: [], diagonal: [] };
    const cell = {
      x: 12,
      y: 0,
      w: 80,
      h: 32,
      angle: 0,
      slant: 0,
      stroke: 4,
      visible: 0,
      paper: 0,
    };
    expect(tryBrushRow(f, s)).toBeUndefined();
    expect(tryBrushStrokes({ ...axes, h: 70 })).toBeUndefined();
    expect(tryBrushLayers(f, s, [])).toBeUndefined();
    const binding = useRuntime({
      brushLines: () => 23,
      brushStrokes: () => 141,
      brushLayers: () => -1,
    });
    try {
      expect(tryBrushStrokes(axes)).toBeUndefined();
      expect(tryBrushLayers(f, s, [cell])).toBeUndefined();
      expect(tryBrushRow(f, s)).toBeUndefined();
    } finally {
      binding.mockRestore();
    }
  });
}
