import { it, expect } from "vitest";
import { restoreMirroredFrameCorner } from "../src/main/inpainting/qwenFrameCorner";
import { compare } from "./nativeRasterCompare.fixture";
import { frameScene } from "./qwenFrameCorner.fixture";

export function verifyMirroredStages() {
  it("confirms a mirrored post before repairing a generated line on the wall", () => {
    for (const variant of [
      "projected",
      "real",
      "one",
      "colored",
      "empty",
      "wide",
    ]) {
      const view = frameScene(variant !== "one", variant === "real");
      if (variant === "empty") view.selected.fill(0);
      if (variant === "colored")
        for (let i = 0; i < view.source.length; i += 4) view.source[i] = 0;
      if (variant === "wide") view.selected.fill(1);
      const [flag] = compare(["frameCorner"], () => {
        const generated = Buffer.from(view.generated);
        return [
          restoreMirroredFrameCorner({ ...view, generated }),
          generated,
        ] as const;
      });
      if (variant !== "wide") expect(flag).toBe(variant === "projected");
    }
  });
}
