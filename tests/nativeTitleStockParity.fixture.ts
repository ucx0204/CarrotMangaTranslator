import { describe, expect, it, assert } from "vitest";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";
import {
  source,
  printedRow,
  spread,
  frame,
  splitStock,
} from "./ideogramStock.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { measureDisplayLayer } from "../src/main/inpainting/ideogramDisplayInk";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { measureSplitTitle } from "../src/main/inpainting/ideogramSplitTitle";
import { trimWindowMask } from "../src/main/inpainting/koharuTypographyMask";
import {
  tryDisplayLayer,
  trySelectedTitle,
  trySplitTitle,
} from "../src/main/runtimeSupport/nativeCaptions";
import { width, height } from "./ideogramTitleRow.fixture";

function title(o: Parameters<typeof buildPatternPageMask>[0]) {
  const c = buildPatternPageMask(o);
  return [
    c.inpaintWindowMasks,
    c.inpaintCompositeMasks,
    c.inpaintCompositeFeatherPx,
    c.pageMask,
  ];
}

export function verifyTitleStockStages() {
  describe("title ink, backing and neighbouring art", () => {
    it.each([false, true])(
      "bridges only notches under the printed panel mirrored %s",
      (mirror) => {
        const { rect, request } = source(mirror);
        rect(4, 49, 6, 9, [238, 236, 239]);
        rect(0, 143, 607, 2, [126, 118, 120]);
        compare(["displayLayer", "selectedTitle"], () => title(request));
      },
    );
    it("distinguishes broad halos from clipped cords and different inks", () => {
      for (const request of [
        spread(),
        spread("", { inset: 14, rim: 13 }),
        spread("other channel"),
        spread("", { linked: true }),
        printedRow(),
        printedRow("mismatch"),
      ]) {
        compare(["displayLayer", "selectedTitle"], () => title(request));
      }
    });
    it("keeps trim and taper in model coordinates when the model mask extends beyond the selection", () => {
      const s = splitStock();
      const input = {
        page: s.page,
        block: s.a,
        bitmap: s.bitmap,
        width,
        height,
        sourceRect: frame,
        fallbackConstraint: null,
        regionMask: { ...s.mask },
      };
      const n = frame.w * frame.h;
      for (const padding of [0, 3]) {
        const bounds = {
          ...frame,
          x: frame.x - padding,
          w: frame.w + 2 * padding,
        };
        const data = new Uint8Array(bounds.w * bounds.h);
        for (let j = 0; j < frame.h; j++)
          data.set(
            s.mask.data.subarray(j * frame.w, (j + 1) * frame.w),
            j * bounds.w + padding,
          );
        const plan = selectedInkPlan({ bounds, data });
        const run = () => {
          const l = measureDisplayLayer(input, plan);
          assert.isDefined(l);
          return measureSplitTitle(input, plan, l, trimWindowMask);
        };
        expect(compare(["displayLayer", "splitTitle"], run)?.featherPx).toBe(4);
        data.fill(1);
        expect(compare(["displayLayer", "splitTitle"], run)).toBeUndefined();
      }
      const selected = new Uint8Array(n);
      const layer = {
        b: frame,
        selected,
        high: selected.slice(),
        low: selected.slice(),
      };
      const empty = {
        ...layer,
        frequency: new Uint32Array(9),
        colors: new Uint8Array(n),
      };
      const bad = useRuntime({
        displayLayer: () => n + 4,
        selectedTitle: () => 3,
        splitTitle: () => 7,
      });
      try {
        expect(tryDisplayLayer(s.bitmap, width, frame, empty)).toBeUndefined();
        expect(
          trySelectedTitle(s.bitmap, width, layer, "glow"),
        ).toBeUndefined();
        expect(
          trySplitTitle(s.bitmap, width, layer, s.mask, frame),
        ).toBeUndefined();
      } finally {
        bad.mockRestore();
      }
      expect(
        tryDisplayLayer(Buffer.alloc(4), width, frame, empty),
      ).toBeUndefined();
      expect(
        trySelectedTitle(Buffer.alloc(4), width, layer, "keyline"),
      ).toBeUndefined();
      expect(
        trySplitTitle(Buffer.alloc(4), width, layer, s.mask, frame),
      ).toBeUndefined();
      s.bitmap[4 * (frame.y * width + frame.x) + 3] = 0;
      expect(
        compare(
          ["displayLayer"],
          () => measureDisplayLayer(input, selectedInkPlan(s.mask))?.high,
        ),
      ).toBeUndefined();
    });
  });
}
