import { expect, it } from "vitest";
import { outlinedMarginAxis } from "../src/main/pageWorkflow/outlinedMarginAxis";
import { plate } from "./workflowPrintedInk.fixture";
import { face, left, plain, scan, type Ink } from "./workflowMarginInk.fixture";
import { compare } from "./nativeRasterCompare.fixture";

export function verifyPrintedStrokesStages() {
  it("matches the measured rim for both reading directions and rejects open or nested strokes", () => {
    const inputs = [true, false].flatMap((horizontal) =>
      [
        "solid",
        "hollow",
        "dot",
        "one",
        "white",
        "solidBox",
        "transparent",
        "tint",
      ].map((kind) => plate(horizontal, kind)),
    );
    const result = compare(["captionOutlines"], () =>
      inputs.map(({ read, applied }) => {
        const value = read();
        return [value === applied, value.textColor, value.outlineWidthScale];
      }),
    );
    expect(result[0][2]).toBe(2.25);
    expect(result.filter(([same]) => !same)).toHaveLength(2);
  });

  it("preserves slope, inset and the decision to keep default margins", () => {
    const inks: Ink[] = [
      "solid",
      "blank",
      "open",
      "one",
      "plain",
      "weak",
      "shaded",
      "exposed",
      "bent",
      "clear",
      "tinted",
      "partial",
    ];
    const samples = inks.flatMap((ink) =>
      [-0.12, 0, 0.09, 0.23].map((slope) => {
        const rect = ink === "plain" ? plain : left;
        return { rect, source: scan(rect, ink, slope) };
      }),
    );
    const results = compare(["captionOutlines"], () =>
      samples.map(({ rect, source }) => outlinedMarginAxis(source, rect, face)),
    );
    expect(results[0]?.rotationDeg).toBeGreaterThan(0);
    expect(results[1]?.rotationDeg).toBe(0);
    expect(results[2]?.rotationDeg).toBeLessThan(0);
    expect(results[4]).toBeUndefined();
  });
}
