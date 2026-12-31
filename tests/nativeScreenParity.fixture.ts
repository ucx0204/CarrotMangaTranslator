import { recoverBalloonDots } from "../src/main/inpainting/transparentBalloonScreen";
import { uniformPrint } from "./uniformScreen.fixture";
import { restoreUniformQwenScreen } from "../src/main/inpainting/qwenUniformScreen";
import { dottedPaperColumn } from "./screenedDialoguePaper.fixture";
import { screenedSound } from "./screenedSoundPaper.fixture";
import { screenedPage } from "./screenedDialoguePaper.fixture";
import {
  boxAverage,
  fitPanelScreen,
  fitDialogueScreen,
  predictDialogueScreen,
} from "../src/main/inpainting/screenedSoundTexture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { framedPaper, ruledGutter } from "./fixtures/printedScreen";
import {
  measureQwenFramedScreen,
  ruledGutterComposite,
} from "../src/main/inpainting/qwenFramedScreen";
import {
  screenLines,
  transferScreen,
} from "../src/main/inpainting/ideogramScreen";
import { it, expect, vi, assert } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  compare,
  width,
  n,
  frame,
  useRuntime as setRuntime,
} from "./nativeRasterCompare.fixture";
import { screenRepeatOffsets } from "../src/main/inpainting/qwenDotPrint";
import { tryScreenPitch } from "../src/main/runtimeSupport/nativeScreen";
export function verifyScreenStages() {
  it("selects the same Fourier peaks, validation errors, discrete shades and predictions on a slanted screentone", () => {
    const w = 129,
      h = 117;
    const gray = Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w,
        y = Math.floor(i / w);
      const a = 2 * Math.PI * (0.1885 * x + 0.031 * y),
        b = 2 * Math.PI * (0.1885 * y - 0.031 * x);
      return Math.round(
        174 + 39 * Math.sin(a) + 34 * Math.cos(b) + (i % 7) * 0.3,
      );
    });
    const bank = gray.map((_, i) => Number(i % 11 !== 0));
    const points = Array.from(gray.keys()).filter((i) => bank[i]);
    const samples = { w, gray, points };
    const measure = (fit: ReturnType<typeof fitDialogueScreen>) => {
      if (!fit) return;
      const { value, ...rest } = fit;
      return { ...rest, tones: Float64Array.from(points, value) };
    };
    const panel = compare(["panelAxes", "screenFit"], () =>
      measure(fitPanelScreen(samples)),
    );
    expect(panel?.correlation).toBeGreaterThan(0.9);
    const dialogue = compare(["screenFit"], () =>
      measure(fitDialogueScreen(samples, bank)),
    );
    expect(dialogue?.correlation).toBeGreaterThan(0.95);
    const prediction = compare(["screenFit", "screenPredict"], () =>
      predictDialogueScreen(samples, bank),
    );
    expect(prediction?.prediction.length).toBe(gray.length);
    const plain = { w, gray: new Uint8Array(gray.length).fill(191), points };
    expect(compare(["panelAxes"], () => fitPanelScreen(plain))).toBeUndefined();
  });
  it("retains score, order and clipping for byte and normalized rotating screens", () => {
    const bank = Uint8Array.from({ length: n }, (_, i) =>
      Number(i % 11 !== 0 && i % width > 3),
    );
    const dots = Uint8Array.from(
      bank,
      (_, i) => (((i % width) + 3 * Math.floor(i / width)) % 7) * 31,
    );
    const norm = Float32Array.from(dots, (d) => (d - 90) / 53);
    const list = Array.from(bank.keys()).filter((i) => bank[i]);
    const result = compare(["screenOffsets", "toneOffsets"], () =>
      [dots, norm, new Uint8Array(n)].map((levels) =>
        screenRepeatOffsets(
          { width, levels },
          bank,
          list,
          levels === dots ? 93.1 : 0,
        ),
      ),
    );
    expect(result.map((r) => r.length)).toEqual([130, 130, 0]);
    expect(tryScreenPitch(width, new Uint8Array(n), bank, list, 0)).toBe(0);
    expect(
      tryScreenPitch(width, dots, bank, [...list, 0.5], 0),
    ).toBeUndefined();
  });

  it.each([false, true])(
    "registers slanted rules across a selection and never paints an unsupported transfer (%s)",
    (vertical) => {
      const w = 336,
        h = 224;
      const stencil = new Uint8Array(w * h);
      const original = Buffer.alloc(stencil.length * 4, 255),
        decoded = Buffer.from(original);
      for (let i = 0; i < stencil.length; i++) {
        const x = i % w,
          y = Math.floor(i / w);
        const stripe =
          (vertical ? x + Math.floor(y / 3) : y + Math.floor(x / 3)) % 43 < 3;
        const v = stripe ? 26 : x % 8 < 2 && y % 8 < 2 ? 118 : 255;
        stencil[i] = Number(x >= 125 && x < 179 && y > 60 && y < 136);
        original.fill(stencil[i] ? 20 : v, 4 * i, 4 * i + 3);
        decoded.fill(stripe ? 30 : 216, 4 * i, 4 * i + 3);
      }
      const crop = { width: w, height: h, original, stencil };
      const { shift, preview } = compare(
        ["screenRule", "restoreLattice", "measureLattice"],
        () => {
          const pixels = Buffer.from(original);
          const lines = screenLines(crop, 26);
          const preview = transferScreen(crop, original);
          const unsupported = transferScreen(
            crop,
            Buffer.alloc(original.length, 255),
            pixels,
          );
          expect(pixels.equals(original)).toBe(true);
          return {
            shift: lines?.shift,
            preview,
            unsupported,
            measured: transferScreen(crop, decoded, pixels),
            pixels,
          };
        },
      );
      expect(shift?.score).toBeGreaterThan(0.93);
      expect(preview?.dot).toBe(118);
    },
  );

  it("requires four intact rulings on screened paper and excludes the pen", () => {
    for (const variant of [
      "screen",
      "empty",
      "open",
      "unoutlined",
      "flat",
      "gray",
    ]) {
      const { source, owner, instance } = framedPaper(variant);
      const { w: width, h: height } = instance.bounds;
      const mask = compare(["framedScreen"], () =>
        measureQwenFramedScreen(source, { width, height }, instance, owner),
      );
      expect(!!mask).toBe(variant === "screen");
    }
  });
  it("keeps the printed side of a panel rule when the other bank is bare", () => {
    const { size, bitmap, ink, instance } = ruledGutter();
    const read = () =>
      compare(["ruledGutter"], () =>
        ruledGutterComposite(bitmap, size, instance),
      );
    expect(read()).not.toBe(instance);
    for (let y = 63; y < 94; y++) for (let x = 35; x < 59; x++) ink(x, y, 195);
    expect(read()).toBe(instance);
  });

  it("matches both float passes when the blur radius extends beyond the input", () => {
    for (const [w, h, r] of [
      [5, 149, 7],
      [117, 7, 9],
      [129, 105, 3],
    ]) {
      compare(["screenAverage"], () => {
        const f = Float32Array.from(
          { length: w * h },
          (_, i) => Math.sin(0.0317 * i) * 255,
        );
        const tmp = new Float32Array(f.length);
        boxAverage(f, { x: 0, y: 0, w, h }, tmp, r);
        return [f, tmp];
      });
    }
  });
  it("propagates a two-density screen through outlined sound effects and dialogue", () => {
    const s = screenedSound({ dense: true, copy: true });
    expect(
      compare(["screenAverage", "screenDensity"], () => s.read()),
    ).toBeDefined();
    const { o } = screenedPage();
    expect(
      compare(
        ["screenPredict"],
        () => buildPatternPageMask(o).measuredPaper?.[0]?.patch,
      ),
    ).toBeDefined();
  });

  it("recovers dotted dialogue only inside the original balloon and owner", () => {
    const s = dottedPaperColumn(9.7);
    const read = () => {
      const current = compare(["dotMargins", "dottedReading"], s.run);
      const runtime = acquireRaster();
      assert(runtime);
      const screenPredict = vi.fn(runtime.screenPredict);
      const dotRestore = vi.fn(runtime.dotRestore);
      const prior = setRuntime({
        ...runtime,
        dottedReading: undefined,
        screenPredict,
        dotRestore,
      });
      try {
        deepStrictEqual(s.run(), current);
        expect(screenPredict).toHaveBeenCalledOnce();
        expect(dotRestore).toHaveBeenCalledOnce();
      } finally {
        prior.mockRestore();
      }
      return current;
    };
    expect(read()).not.toBe(s.patch);
    const i = s.data.findIndex(Boolean);
    const x = s.bounds.x + (i % s.bounds.w),
      y = s.bounds.y + Math.floor(i / s.bounds.w);
    const b = s.owner.bounds;
    s.owner.data[(y - b.y) * b.w + x - b.x] = 0;
    expect(read()).toBe(s.patch);
  });

  it("aligns all four screen borders on clipped tiles and vetoes incompatible tone or colour", () => {
    const {
      width: w,
      height: h,
      original,
      guide,
      stencil,
      inkBounds,
    } = uniformPrint();
    const run = (src: Buffer) =>
      compare(["uniformScreen"], () =>
        restoreUniformQwenScreen(src, stencil, w, h, inkBounds),
      );
    expect(run(original)?.equals(guide)).toBe(true);
    const mismatch = Buffer.from(original);
    mismatch.fill(0, (24 * w + 30) * 4, (32 * w + 118) * 4);
    expect(run(mismatch)).toBeUndefined();
    original[4 * (44 * w + 48)] = 82;
    expect(run(original)).toBeUndefined();
  });

  it("recovers the repeat of a transparent balloon after a flat fill", () => {
    const word = { x: 48, y: 40, w: 32, h: 48 };
    const core = Uint8Array.from({ length: n }, (_, i) =>
      Number(
        i % width >= 48 && i % width < 80 && i / width >= 40 && i / width < 88,
      ),
    );
    const background = core.map((_, i) =>
      (i % width) % 4 < 2 && Math.floor(i / width) % 4 === 0 ? 95 : 255,
    );
    const gray = background.map((v, i) => (core[i] ? 24 : v));
    const current = gray.map((v, i) => (core[i] ? 255 : v));
    const owner = new Uint8Array(n).fill(1);
    const got = compare(["screenPitch"], () =>
      recoverBalloonDots({
        frame,
        word,
        core,
        gray,
        current,
        owner,
        active: core,
      }),
    );
    expect(got?.out).toEqual(background);
  });
}
