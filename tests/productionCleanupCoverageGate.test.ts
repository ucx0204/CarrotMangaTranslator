import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

type CoverageMetricName = "lines" | "statements" | "functions" | "branches";
type CoverageMetric = {
  total: number;
  covered: number;
  skipped: number;
  pct: number;
};
type CoverageFloorMetric = Pick<CoverageMetric, "total" | "covered" | "pct">;
type CoverageRecord = Partial<Record<CoverageMetricName, CoverageMetric>>;
type CoverageScope = { existing: string[]; added: string[]; deleted: string[] };
type CoverageManifest = {
  schemaVersion: number;
  provenance: {
    baseCommit: string;
    baselinePlatform: "win32";
    coverageProvider: string;
    sourceArtifact: string;
    sourceArtifactSha256: string;
    introducedArtifact: string;
    introducedArtifactSha256: string;
    validatedNodeV8: string[];
    vitestVersion: string;
    coverageV8Version: string;
  };
  toolchain: {
    validatedNodeV8: string[];
    vitestVersion: string;
    coverageV8Version: string;
  };
  floors: Record<
    string,
    Partial<Record<CoverageMetricName, CoverageFloorMetric>>
  >;
  introducedFloors: Record<
    string,
    Partial<Record<CoverageMetricName, CoverageFloorMetric>>
  >;
  deletedFiles: string[];
};
type CoverageGateModule = {
  CLEANUP_BASE_COMMIT: string;
  COVERAGE_METRICS: readonly CoverageMetricName[];
  checkProductionCleanupCoverage(options: {
    root: string;
    manifestPath: string;
    coveragePath: string;
    platform: NodeJS.Platform | string;
    collectScope?: (root: string, baseCommit: string) => CoverageScope;
  }): {
    baselinePlatform: string;
    comparedFloors: boolean;
    smokeOnlyUiFiles: number;
    floorFiles: number;
    introducedFloorFiles: number;
    deletedFiles: number;
  };
  collectCoverageScope(root: string, baseCommit: string): CoverageScope;
  parseCoverageStatusOutput(
    diffOutput: string,
    untrackedOutput: string,
  ): CoverageScope;
  loadCoverageManifest(root: string, manifestPath: string): CoverageManifest;
};

const gate =
  require("../scripts/check-production-cleanup-coverage.cjs") as CoverageGateModule;
const repositoryRoot = join(__dirname, "..");
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe("production cleanup coverage floor gate", () => {
  it("accepts complete records at the sealed Windows floors", () => {
    const fixture = createFixture();

    expect(runGate(fixture, "win32")).toEqual({
      baselinePlatform: "win32",
      comparedFloors: true,
      smokeOnlyUiFiles: 0,
      floorFiles: 1,
      introducedFloorFiles: 1,
      deletedFiles: 0,
    });
  });

  it.each(gate.COVERAGE_METRICS)(
    "fails closed when the %s floor regresses",
    (metric) => {
      const fixture = createFixture();
      fixture.coverage[fixture.existingFileAbsolute][metric] =
        coverageMetric(79);
      fixture.writeCoverage();

      expect(() => runGate(fixture, "win32")).toThrow(
        new RegExp(`${metric}: 79% \\(79/100\\) below exact baseline`, "u"),
      );
    },
  );

  it.each([
    ["src/renderer/src/components/imageRedaction/RedactionCanvas.tsx", true],
    [
      "src/renderer/src/components/imageRedaction/useRedactionWorkspace.ts",
      true,
    ],
    [
      "src/renderer/src/components/imageRedaction/redactionDraftWriter.ts",
      false,
    ],
    [
      "src/renderer/src/components/imageRedaction/redactionWorkspaceModel.ts",
      false,
    ],
    ["src/main/jobs/imageRedactionReview.ts", false],
  ] as const)(
    "limits the smoke-only policy to new redaction views: %s",
    (path, smokeOnly) => {
      const fixture = createFixture(path);
      fixture.coverage[fixture.addedFileAbsolute] = coverageRecord(10);
      fixture.writeCoverage();
      if (smokeOnly) expect(runGate(fixture, "win32").smokeOnlyUiFiles).toBe(1);
      else
        expect(() => runGate(fixture, "win32")).toThrow(
          /below exact baseline/u,
        );
    },
  );

  it("compares exact ratios when both displayed percentages round the same", () => {
    const fixture = createFixture();
    fixture.manifest.floors[fixture.existingFile].branches =
      coverageFloorMetric(2, 3);
    fixture.coverage[fixture.existingFileAbsolute].branches = coverageMetric(
      4,
      6,
    );
    fixture.writeManifest();
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).not.toThrow();

    fixture.coverage[fixture.existingFileAbsolute].branches = coverageMetric(
      6_666,
      10_000,
    );
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).toThrow(
      /66\.66% \(6666\/10000\) below exact baseline 66\.66% \(2\/3\)/u,
    );
  });

  it("accepts Istanbul's exact integer percentage at a floating-point boundary", () => {
    const fixture = createFixture();
    fixture.manifest.floors[fixture.existingFile].lines = {
      total: 100,
      covered: 57,
      pct: 57,
    };
    fixture.coverage[fixture.existingFileAbsolute].lines = {
      total: 100,
      covered: 57,
      skipped: 0,
      pct: 57,
    };
    fixture.writeManifest();
    fixture.writeCoverage();

    expect(() => runGate(fixture, "win32")).not.toThrow();
  });

  it("requires full coverage when the baseline metric had no executable items", () => {
    const fixture = createFixture();
    fixture.manifest.floors[fixture.existingFile].functions =
      coverageFloorMetric(0, 0);
    fixture.coverage[fixture.existingFileAbsolute].functions = coverageMetric(
      1,
      1,
    );
    fixture.writeManifest();
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).not.toThrow();

    fixture.coverage[fixture.existingFileAbsolute].functions = coverageMetric(
      0,
      1,
    );
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).toThrow(
      /0% \(0\/1\) below exact baseline 100% \(0\/0\)/u,
    );
  });

  it("rejects a zero-total current metric when the baseline had items", () => {
    const fixture = createFixture();
    fixture.coverage[fixture.existingFileAbsolute].lines = coverageMetric(0, 0);
    fixture.writeCoverage();

    expect(() => runGate(fixture, "win32")).toThrow(
      /100% \(0\/0\) below exact baseline 80% \(80\/100\)/u,
    );
  });

  it.each(["BlockSpacingFields", "BlockTextOpacityField"])(
    "keeps %s branch floors on the shared numeric control",
    (name) => {
      const fixture = createFixture(
        "src/renderer/src/components/EditorNumberField.tsx",
        `src/renderer/src/components/${name}.tsx`,
      );
      fixture.coverage[fixture.existingFileAbsolute].branches = coverageMetric(
        0,
        0,
      );
      fixture.writeCoverage();
      expect(() => runGate(fixture, "win32")).not.toThrow();
      fixture.coverage[fixture.addedFileAbsolute].branches = coverageMetric(79);
      fixture.writeCoverage();
      expect(() => runGate(fixture, "win32")).toThrow(/below exact baseline/u);
    },
  );

  it("keeps the consolidated timing dialog branch floor on the shared view", () => {
    const fixture = createFixture(
      "src/renderer/src/components/pageList/PageWorkflowTimingView.tsx",
      "src/renderer/src/components/pageList/PageTimingDialog.tsx",
    );
    fixture.coverage[fixture.existingFileAbsolute].branches = coverageMetric(
      0,
      0,
    );
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).not.toThrow();
    fixture.coverage[fixture.addedFileAbsolute].branches = coverageMetric(79);
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).toThrow(/below exact baseline/u);
    fixture.coverage[fixture.addedFileAbsolute].branches = coverageMetric(0, 0);
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).toThrow(/below exact baseline/u);
  });

  it("keeps extracted session branch floors on their service without waiving either file's coverage", () => {
    const fixture = createFixture(
      "src/main/application/redactionWorkspaceService.ts",
      "src/main/imageRedactionWorkspaceSessions.ts",
    );
    fixture.coverage[fixture.existingFileAbsolute].branches = coverageMetric(
      0,
      0,
    );
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).not.toThrow();
    fixture.coverage[fixture.addedFileAbsolute].branches = coverageMetric(79);
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).toThrow(
      /branches: 79%.*below exact baseline/u,
    );
    fixture.coverage[fixture.addedFileAbsolute].branches = coverageMetric(0, 0);
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).toThrow(
      /0\/0.*below exact baseline/u,
    );
    fixture.coverage[fixture.addedFileAbsolute].branches = coverageMetric(100);
    fixture.coverage[fixture.existingFileAbsolute].branches =
      coverageMetric(79);
    fixture.writeCoverage();
    expect(() => runGate(fixture, "win32")).toThrow(
      /imageRedactionWorkspaceSessions.ts branches: 79%/u,
    );
    fixture.coverage[fixture.existingFileAbsolute].branches = coverageMetric(
      0,
      0,
    );
    fixture.manifest.introducedFloors = {};
    fixture.writeManifest();
    fixture.writeCoverage();
    expect(() =>
      runGate(fixture, "win32", () => ({
        existing: [fixture.existingFile],
        added: [],
        deleted: [],
      })),
    ).toThrow(/owner is missing/u);
  });

  it.each(["lines", "statements"] as const)(
    "keeps the moved settings navigation %s floor on its runtime owner",
    (metric) => {
      const fixture = createFixture(
        "src/renderer/src/components/settingsModal/settingsPages.ts",
        "src/renderer/src/components/settingsModalTypes.ts",
      );
      fixture.coverage[fixture.existingFileAbsolute][metric] = coverageMetric(
        0,
        0,
      );
      fixture.writeCoverage();
      expect(() => runGate(fixture, "win32")).not.toThrow();
      fixture.coverage[fixture.addedFileAbsolute][metric] = coverageMetric(79);
      fixture.writeCoverage();
      expect(() => runGate(fixture, "win32")).toThrow(/below exact baseline/u);
      fixture.coverage[fixture.addedFileAbsolute][metric] = coverageMetric(100);
      fixture.coverage[fixture.existingFileAbsolute][metric] =
        coverageMetric(79);
      fixture.writeCoverage();
      expect(() => runGate(fixture, "win32")).toThrow(/settingsModalTypes/u);
    },
  );

  it("validates records on another platform without comparing Windows floors", () => {
    const fixture = createFixture();
    fixture.coverage[fixture.existingFileAbsolute] = coverageRecord(70);
    fixture.writeCoverage();

    expect(runGate(fixture, "darwin").comparedFloors).toBe(false);

    delete fixture.coverage[fixture.addedFileAbsolute].branches;
    fixture.writeCoverage();
    expect(() => runGate(fixture, "darwin")).toThrow(
      /missing metric branches/u,
    );
  });

  it("does not allow a Darwin manifest to replace the canonical Windows floors", () => {
    const fixture = createFixture();
    Reflect.set(fixture.manifest.provenance, "baselinePlatform", "darwin");
    fixture.writeManifest();

    expect(() => runGate(fixture, "darwin")).toThrow(
      /baselinePlatform is invalid/u,
    );
  });

  it("applies exact floors to introduced production files", () => {
    const fixture = createFixture();
    fixture.coverage[fixture.addedFileAbsolute].branches = coverageMetric(79);
    fixture.writeCoverage();

    expect(() => runGate(fixture, "win32")).toThrow(
      /src\/shared\/added\.ts branches: 79%.*below exact baseline/u,
    );
  });

  it("allows the introduced floor map to become empty when no added files remain", () => {
    const fixture = createFixture();
    fixture.manifest.introducedFloors = {};
    delete fixture.coverage[fixture.addedFileAbsolute];
    fixture.writeManifest();
    fixture.writeCoverage();

    expect(() =>
      runGate(fixture, "win32", () => ({
        existing: [fixture.existingFile],
        added: [],
        deleted: [],
      })),
    ).not.toThrow();
  });

  it("rejects missing files, metrics, and internally inconsistent percentages", () => {
    const missingFile = createFixture();
    delete missingFile.coverage[missingFile.addedFileAbsolute];
    missingFile.writeCoverage();
    expect(() => runGate(missingFile, "win32")).toThrow(
      /missing required file/u,
    );

    const missingMetric = createFixture();
    delete missingMetric.coverage[missingMetric.existingFileAbsolute].functions;
    missingMetric.writeCoverage();
    expect(() => runGate(missingMetric, "win32")).toThrow(
      /missing metric functions/u,
    );

    const inconsistent = createFixture();
    inconsistent.coverage[fixturePath(inconsistent)].lines = {
      total: 100,
      covered: 79,
      skipped: 0,
      pct: 80,
    };
    inconsistent.writeCoverage();
    expect(() => runGate(inconsistent, "win32")).toThrow(
      /pct does not match its counts/u,
    );

    const overlappingSkipped = createFixture();
    overlappingSkipped.coverage[overlappingSkipped.existingFileAbsolute].lines =
      {
        total: 100,
        covered: 80,
        skipped: 30,
        pct: 80,
      };
    overlappingSkipped.writeCoverage();
    expect(() => runGate(overlappingSkipped, "win32")).toThrow(
      /Coverage metric.*is invalid/u,
    );
  });

  it("rejects missing or damaged summary and manifest inputs", () => {
    const missingSummary = createFixture();
    rmSync(missingSummary.coveragePath);
    expect(() => runGate(missingSummary, "win32")).toThrow(
      /Cannot read coverage summary/u,
    );

    const damagedSummary = createFixture();
    delete damagedSummary.coverage.total;
    damagedSummary.writeCoverage();
    expect(() => runGate(damagedSummary, "win32")).toThrow(
      /must contain a total record/u,
    );

    const missingManifest = createFixture();
    rmSync(missingManifest.manifestPath);
    expect(() => runGate(missingManifest, "win32")).toThrow(
      /Cannot read coverage floor manifest/u,
    );

    const damagedManifest = createFixture();
    writeFileSync(damagedManifest.manifestPath, "{not-json", "utf8");
    expect(() => runGate(damagedManifest, "win32")).toThrow(
      /is not valid JSON/u,
    );

    const unsupportedManifest = createFixture();
    unsupportedManifest.manifest.schemaVersion = 4;
    unsupportedManifest.writeManifest();
    expect(() => runGate(unsupportedManifest, "win32")).toThrow(
      /schemaVersion is unsupported/u,
    );

    const mismatchedToolchain = createFixture();
    mismatchedToolchain.manifest.toolchain.vitestVersion = "0.0.0";
    mismatchedToolchain.writeManifest();
    expect(() => runGate(mismatchedToolchain, "win32")).toThrow(
      /tool versions do not match/u,
    );

    const unvalidatedRuntime = createFixture();
    unvalidatedRuntime.manifest.toolchain.validatedNodeV8 = ["99/99.9"];
    unvalidatedRuntime.writeManifest();
    expect(() => runGate(unvalidatedRuntime, "win32")).toThrow(
      /has not been validated with Node\/V8/u,
    );
  });

  it("preserves baseline provenance while requiring the current measurement toolchain", () => {
    const fixture = createFixture();
    expect(fixture.manifest.provenance.vitestVersion).toBe("4.1.11");
    expect(runGate(fixture, "win32").comparedFloors).toBe(true);
    fixture.manifest.toolchain.coverageV8Version = "4.1.11";
    fixture.writeManifest();
    expect(() => runGate(fixture, "win32")).toThrow(
      /tool versions do not match/u,
    );
    fixture.manifest.toolchain.coverageV8Version = "5.1.2";
    Reflect.set(fixture.manifest.toolchain, "skipFloorChecks", true);
    fixture.writeManifest();
    expect(() => runGate(fixture, "win32")).toThrow(
      /missing or unknown fields/u,
    );
  });

  it("rejects damaged floor metrics and missing source files", () => {
    const missingFloorMetric = createFixture();
    delete missingFloorMetric.manifest.floors[missingFloorMetric.existingFile]
      .branches;
    missingFloorMetric.writeManifest();
    expect(() => runGate(missingFloorMetric, "win32")).toThrow(
      /missing or unknown fields/u,
    );

    const inconsistentFloor = createFixture();
    inconsistentFloor.manifest.floors[inconsistentFloor.existingFile].lines = {
      total: 100,
      covered: 79,
      pct: 80,
    };
    inconsistentFloor.writeManifest();
    expect(() => runGate(inconsistentFloor, "win32")).toThrow(
      /coverage floor.*pct does not match its counts/u,
    );

    const missingSource = createFixture();
    rmSync(join(missingSource.root, missingSource.addedFile));
    expect(() => runGate(missingSource, "win32")).toThrow(
      /source file is missing/u,
    );
  });

  it("fails when a future touched source file is omitted from the manifest", () => {
    const fixture = createFixture();
    const collectScope = (): CoverageScope => ({
      existing: [fixture.existingFile, "src/main/future-existing.ts"],
      added: [fixture.addedFile, "src/shared/future-added.ts"],
      deleted: ["src/main/future-deleted.ts"],
    });

    expect(() => runGate(fixture, "win32", collectScope)).toThrow(
      /missing existing floor: src\/main\/future-existing\.ts[\s\S]*missing introduced floor: src\/shared\/future-added\.ts[\s\S]*missing deleted-file policy: src\/main\/future-deleted\.ts/u,
    );
  });

  it("accepts an explicitly recorded deletion without requiring coverage", () => {
    const fixture = createFixture();
    fixture.manifest.deletedFiles = ["src/main/deleted.ts"];
    fixture.writeManifest();

    expect(() =>
      runGate(fixture, "win32", () => ({
        existing: [fixture.existingFile],
        added: [fixture.addedFile],
        deleted: ["src/main/deleted.ts"],
      })),
    ).not.toThrow();
  });

  it("parses modified, untracked, and deleted Git paths with spaces", () => {
    const root = mkdtempSync(join(tmpdir(), "manga-coverage-git-scope-"));
    temporaryDirectories.push(root);
    const modified = "src/main/modified file.ts";
    const deleted = "src/main/deleted file.ts";
    const added = "src/shared/added file.ts";
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    execFileSync("git", ["config", "user.email", "coverage@example.invalid"], {
      cwd: root,
    });
    execFileSync("git", ["config", "user.name", "Coverage Fixture"], {
      cwd: root,
    });
    write(join(root, modified), "export const before = true;\n");
    write(join(root, deleted), "export const removed = true;\n");
    execFileSync("git", ["add", "--", "src"], { cwd: root });
    execFileSync("git", ["commit", "--quiet", "-m", "baseline"], {
      cwd: root,
    });
    write(join(root, modified), "export const after = true;\n");
    rmSync(join(root, deleted));
    write(join(root, added), "export const added = true;\n");

    expect(gate.collectCoverageScope(root, "HEAD")).toEqual({
      existing: [modified],
      added: [added],
      deleted: [deleted],
    });
  });

  it("preserves Unicode paths in NUL-delimited Git output", () => {
    expect(
      gate.parseCoverageStatusOutput(
        ["M", "src/main/수정 파일.ts", "D", "src/main/삭제 파일.ts", ""].join(
          "\0",
        ),
        ["src/shared/새 파일.ts", ""].join("\0"),
      ),
    ).toEqual({
      existing: ["src/main/수정 파일.ts"],
      added: ["src/shared/새 파일.ts"],
      deleted: ["src/main/삭제 파일.ts"],
    });
  });

  it("tracks every coverage-eligible source touched since cleanup start", () => {
    const manifestPath = join(
      repositoryRoot,
      "scripts",
      "production-cleanup-coverage-floors.json",
    );
    const manifest = gate.loadCoverageManifest(repositoryRoot, manifestPath);
    const scope = gate.collectCoverageScope(
      repositoryRoot,
      gate.CLEANUP_BASE_COMMIT,
    );

    expect(Object.keys(manifest.floors)).toEqual(scope.existing);
    expect(Object.keys(manifest.introducedFloors)).toEqual(scope.added);
    expect(manifest.deletedFiles).toEqual(scope.deleted);
    // Issue #157 touches the Diffusers cache owner; its original measured floor is retained.
    // Block-background visibility adds its batch action with the original floor.
    // Complete diagnostics touch logger rotation and the renderer error boundary.
    // Issue 168 touches response text; preserve its original measured floor.
    // Build identity and page completion retain their original measured floors.
    // Issue #177 adds the original measured unified-memory runtime floor.
    // Settings recovery adds the shared credential-error constant to the tracked baseline.
    // RX 7600 support adds the original measured Windows OCR policy floor.
    // FLUX modes register the original constants, crop tiling and window preparation floors.
    // Local Gemma streaming reuses the existing bounded body reader.
    // The gathered-text edit toolbar now launches its editor outside the overview.
    // FLUX alpha-only erasure now uses the original masked-change statistics owner.
    // Intel device routing retains the measured runtime, hardware and capability floors.
    // Renderer recovery uses the original graphics-bootstrap and Electron storage floors.
    // Adding works uses the shared title collision policy.
    // Chapter group moves reuse the library order helpers and their original baseline.
    // Issue #207 adds the original measured translation preparation hook floor.
    // Download timeout messages retain the measured range and stream transport floors.
    // Region batch uses the original OCR and selection handler floors.
    // Issue #216 splits local and remote time limits in the measured network budgets module.
    // The font catalog, model download utilities and Koharu runner use their original measurements.
    // Registered font coverage, font matching contracts and Gemma memory estimates.
    // App maintenance, image protocol, page image cache and drag handling.
    // Recover the original mask, typography polarity and queue gates from the signed-off baseline.
    // Balloon refinement and the mask ownership contract retain the original floors.
    // The work center uses the shared clipped-text tooltip for multi-line labels.
    // Same-block region partitioning uses the two original file baselines.
    // Shared bubble contracts retain the original fragment and partition floors.
    // Natural line fitting keeps the previous metrics, wrapping and horizontal layout floors.
    // Issue #233 brings the existing chapter image relocation authority into scope.
    // Queued work uses the translation result applier and toast actions.
    expect(scope.existing).toHaveLength(945);
    // Includes global chat, shared actions, OpenCode help, MCP event streams, shared
    // translation instructions and image budget; inherited floors remain unchanged.
    // inherited floors remain unchanged.
    // Gemma sampling adds a production control and its shared default contract.
    // The unused chat quality banner and its parser were removed.
    // Issue #149 introduces timing, multi-folder import and preference/disclosure owners.
    // Issue #151 adds environment collection, execution diagnostics and context bounds;
    // six newly touched existing report modules retain the original measured floors.
    // Issue #150 adds the in-app color picker, its pacing and the shared palette;
    // the newly touched cssColor module keeps its original measured floor.
    // Issue #149 adds the resizable left rail: its splitter primitive and owners.
    // Sampled retouch adds worker, raster, gesture and shared contract owners.
    // Grok web and Build share a dedicated MCP connection guide.
    // Text exchange adds its file codec and renderer review importer.
    // Issue #156 adds chapter selection/deletion and glossary file exchange owners.
    // Hunyuan adds 11 OCR runtime, domain and production UI owners.
    // Integrated formatting replaces four inline owners with 23 shared owners.
    // Balloon padding and workflow progress add three owners and touch three baseline owners.
    // Text-area background opacity adds its default and preset compatibility owner.
    // Chat reliability adds seven transport, lifecycle and view owners.
    // GitHub device auth, complete snapshots, verified Gist uploads and account UI add ten owners.
    // Retention rotation adds the shared policy and paged encrypted catalog owners.
    // Issue 166 adds three relocation owners and one action, removing the unused folder legend.
    // Issue 167 adds sixteen updater domain, IPC and production UI owners.
    // UI focus continuity adds the shared focus-order owner (Modal trap, NumberField).
    // Includes startup cache, refresh coordination, font workspace cleanup and Codex schema owners.
    // Issue #176 adds nine per-job storage, cache and shared import policy owners.
    // Credential recovery adds five storage, error, contract and production UI owners.
    // Image framing recovery and local Gemma stream handling have measured floors.
    // Qwen image restoration and shared crop validation extend the tracked inventory.
    // Qwen crop masks, print substrates and punctuation use dedicated source measurements.
    // Registered cover print, jacket boundaries and selected caption geometry.
    // Native Qwen reference inputs and measured sound-effect geometry have separate owners.
    // Phase-scoped Qwen workers include both the session controller and the native C binding.
    // Native layout and Qwen CPU inference add six process and worker modules.
    // Ruled page headers and the measured scan palette have separate coverage records.
    // Sparse layout transfer and measured paper, ink, and sound restoration.
    // Constrained FLUX captions add a verified gradient reconstruction.
    // Retained output failure diagnostics are measured separately from rotating session logs.
    // Partial backup recovery adds three native modules and the recovery choices view.
    // Selective restore adds two copy modules and the restore mode picker.
    // Development font matching adds the chapter resolver and source crop recovery.
    // The installed chapter runtime and the reader for earlier typography have their own coverage floors.
    // Source-size estimation for editorial vocal turns has its own measured floor.
    // Native and WASM font inference share a measured thread-policy module.
    // Partial translation no longer has a worker that OCRs unselected font context pages.
    // Dragging the checked chapters has a measured renderer hook.
    // Qwen archive and multi-region modules.
    // Includes OCR, reading order, typography, export, local model management
    // and inpainting with Ideogram lettering, line repair and ruby text removal.
    // Includes reviewed effects, lettering placement, punctuation and title styling.
    // Title borders, pen outlines and the relative size of the last glyph.
    // Ten modules cover automatic Qwen dialogue repairs and Ideogram screentone recovery.
    // Ideogram SFX layout, style sampling and glyph verification.
    // Region lettering, review frames and shared generator options.
    // Reviewed ink, colour title detection and title lettering.
    // Selected-block lettering, background sounds, dialogue repair and layout reuse.
    // Automatic dialogue masks, caption layout, raster PNG filtering, sound restoration and dot screens.
    // Dialogue marks and edges, sound contours, pixel decisions and native binding.
    // Includes contour recovery, verified OCR, title credits and layout measurement.
    // ABI 9 raster adapters and the shared layout projection.
    // ABI 10 image processing adapters and their portable print helpers.
    // Automatic print selection, surface reconstruction and balloon detail.
    // ABI 11 native image, font, page and model runtime adapters.
    // Library snapshot comparison and stable result row props.
    // ABI 12 image stages, protected lettering, dialogue paper and library updates.
    // Prepared paragraphs and the ABI 17 natural text adapter have their own floors.
    // Workflow print gap recovery has its own mask and peer-protection tests.
    // The page workflow SFX pass and the session work queue add three modules each.
    // Job scope, page workflow image options and work center details add eight owners.
    // Balloon recovery, guided re-detection and print validation add six modules.
    expect(scope.added).toHaveLength(2347);
    expect(scope.deleted).toHaveLength(12);
  });
});

function fixturePath(fixture: Fixture): string {
  return fixture.existingFileAbsolute;
}

type Fixture = {
  root: string;
  existingFile: string;
  existingFileAbsolute: string;
  addedFile: string;
  addedFileAbsolute: string;
  manifestPath: string;
  coveragePath: string;
  manifest: CoverageManifest;
  coverage: Record<string, CoverageRecord>;
  writeManifest(): void;
  writeCoverage(): void;
};

const CURRENT_NODE_V8_FAMILY = `${process.versions.node.split(".")[0]}/${process.versions.v8
  .split(".")
  .slice(0, 2)
  .join(".")}`;

function createFixture(
  addedFile = "src/shared/added.ts",
  existingFile = "src/main/existing.ts",
): Fixture {
  const root = mkdtempSync(
    join(tmpdir(), "manga-production-cleanup-coverage-test-"),
  );
  temporaryDirectories.push(root);
  const existingFileAbsolute = join(root, existingFile);
  const addedFileAbsolute = join(root, addedFile);
  const manifestPath = join(root, "scripts", "coverage-floors.json");
  const coveragePath = join(root, "coverage", "coverage-summary.json");
  write(existingFileAbsolute, "export const existing = true;\n");
  write(addedFileAbsolute, "export const added = true;\n");

  const manifest: CoverageManifest = {
    schemaVersion: 3,
    provenance: {
      baseCommit: gate.CLEANUP_BASE_COMMIT,
      baselinePlatform: "win32",
      coverageProvider: "vitest-v8-json-summary",
      sourceArtifact: ".tmp/production-cleanup-coverage-baseline.json",
      sourceArtifactSha256: "a".repeat(64),
      introducedArtifact:
        ".tmp/production-cleanup-coverage-accepted-node22.json",
      introducedArtifactSha256: "b".repeat(64),
      validatedNodeV8: [
        ...new Set(["22/12.4", "24/13.6", CURRENT_NODE_V8_FAMILY]),
      ],
      vitestVersion: "4.1.11",
      coverageV8Version: "4.1.11",
    },
    toolchain: {
      validatedNodeV8: [CURRENT_NODE_V8_FAMILY],
      vitestVersion: "5.1.2",
      coverageV8Version: "5.1.2",
    },
    floors: {
      [existingFile]: {
        lines: coverageFloorMetric(80),
        statements: coverageFloorMetric(80),
        functions: coverageFloorMetric(80),
        branches: coverageFloorMetric(80),
      },
    },
    introducedFloors: {
      [addedFile]: {
        lines: coverageFloorMetric(80),
        statements: coverageFloorMetric(80),
        functions: coverageFloorMetric(80),
        branches: coverageFloorMetric(80),
      },
    },
    deletedFiles: [],
  };
  const coverage: Record<string, CoverageRecord> = {
    total: coverageRecord(160, 200),
    [existingFileAbsolute]: coverageRecord(80),
    [addedFileAbsolute]: coverageRecord(80),
  };
  const fixture: Fixture = {
    root,
    existingFile,
    existingFileAbsolute,
    addedFile,
    addedFileAbsolute,
    manifestPath,
    coveragePath,
    manifest,
    coverage,
    writeManifest: () => writeJson(manifestPath, manifest),
    writeCoverage: () => writeJson(coveragePath, coverage),
  };
  fixture.writeManifest();
  fixture.writeCoverage();
  return fixture;
}

function runGate(
  fixture: Fixture,
  platform: NodeJS.Platform | string,
  collectScope: () => CoverageScope = () => ({
    existing: [fixture.existingFile],
    added: [fixture.addedFile],
    deleted: [],
  }),
) {
  return gate.checkProductionCleanupCoverage({
    root: fixture.root,
    manifestPath: fixture.manifestPath,
    coveragePath: fixture.coveragePath,
    platform,
    collectScope,
  });
}

function coverageRecord(covered: number, total = 100): CoverageRecord {
  return Object.fromEntries(
    gate.COVERAGE_METRICS.map((metric) => [
      metric,
      coverageMetric(covered, total),
    ]),
  );
}

function coverageMetric(covered: number, total = 100): CoverageMetric {
  return {
    total,
    covered,
    skipped: 0,
    pct:
      total === 0 ? 100 : Math.floor((1000 * 100 * covered) / total / 10) / 100,
  };
}

function coverageFloorMetric(
  covered: number,
  total = 100,
): CoverageFloorMetric {
  const metric = coverageMetric(covered, total);
  return {
    total: metric.total,
    covered: metric.covered,
    pct: metric.pct,
  };
}

function writeJson(filePath: string, value: unknown): void {
  write(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function write(filePath: string, contents: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents, "utf8");
}
