import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

type ReexportRule = "unapproved-boundary" | "unapproved-source" | "wildcard";

type ReexportBoundaryChecker = {
  inspectSource: (
    file: string,
    sourceText: string,
  ) => Array<{
    file: string;
    line: number;
    rule: ReexportRule;
    source: string;
  }>;
};

const require = createRequire(import.meta.url);
const checker: ReexportBoundaryChecker = require("../scripts/check-reexport-boundaries.cjs");

describe("re-export boundary policy", () => {
  it("accepts a named export from an approved facade/source pair", () => {
    const source = `
      export {
        resolveDefaultAppSettings
      } from "./settings/appSettingsDefaults";
    `;

    expect(checker.inspectSource("src/main/appSettings.ts", source)).toEqual(
      [],
    );
  });

  it("rejects a re-export outside a documented boundary", () => {
    const violations = checker.inspectSource(
      "src/main/featureHelper.ts",
      'export { helper } from "./helper";',
    );

    expect(violations).toEqual([
      expect.objectContaining({
        rule: "unapproved-boundary",
        source: "./helper",
      }),
    ]);
  });

  it("rejects an undocumented source added to an approved facade", () => {
    const violations = checker.inspectSource(
      "src/main/appSettings.ts",
      'export { helper } from "./settings/hiddenHelper";',
    );

    expect(violations).toEqual([
      expect.objectContaining({
        rule: "unapproved-source",
        source: "./settings/hiddenHelper",
      }),
    ]);
  });

  it.each([
    'export * from "./settings/appSettingsDefaults";',
    'export * as defaults from "./settings/appSettingsDefaults";',
    'export /* api */ type /* all */ * from "./settings/appSettingsDefaults";',
    'export // documented\n * as defaults from "./settings/appSettingsDefaults";',
  ])("rejects wildcard forms even from an approved source", (source) => {
    expect(checker.inspectSource("src/main/appSettings.ts", source)).toEqual([
      expect.objectContaining({ rule: "wildcard" }),
    ]);
  });

  it("keeps source positions across local exports, comments and type-only exports", () => {
    const source = [
      'export const label = "export interface Example";',
      "export interface Local {}",
      "export /* exported */ type",
      '  /* types */ { Remote } from "./remote";',
    ].join("\n");
    expect(checker.inspectSource("src/main/example.ts", source)).toEqual([
      {
        file: "src/main/example.ts",
        line: 3,
        rule: "unapproved-boundary",
        source: "./remote",
      },
    ]);
  });

  it("does not flag a local export or quoted re-export", () => {
    const source = 'const label = "export * from elsewhere"; export { label };';
    expect(checker.inspectSource("src/main/example.ts", source)).toEqual([]);
  });
});
