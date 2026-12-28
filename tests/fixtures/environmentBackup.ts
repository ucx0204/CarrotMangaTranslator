import { randomUUID, createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach } from "vitest";
import type { AppPaths } from "../../src/main/appPaths";
import { PageWorkflowPlanSchema } from "../../src/shared/pageWorkflowTypes";
import { createPageRevision } from "../../src/shared/pageRevision";
import { emptyRedactionDraft } from "../../src/main/imageRedactionWorkspaceIndex";
import { writeRedactionSnapshot } from "../../src/main/imageRedactionWorkspaceSnapshot";
import { resolveDefaultAppSettings } from "../../src/main/appSettings";
import { commitSettingsPair } from "../../src/main/settingsSecretStore";
import { clipboardBlock } from "./blockClipboard";
const dirs: string[] = [];
afterEach(async () => {
  for (const directory of dirs.splice(0))
    await rm(directory, { recursive: true, force: true });
});
export async function temp() {
  const root = await mkdtemp(join(tmpdir(), "carrot-backup-test-"));
  dirs.push(root);
  return root;
}
export function paths(root: string): AppPaths {
  return {
    dataRoot: root,
    libraryDir: join(root, "library"),
    settingsPath: join(root, "settings.json"),
    fontsDir: join(root, "fonts"),
    isPackaged: false,
    repoRoot: root,
    executableDir: root,
    resourcesDir: root,
    logsDir: root,
    logFile: join(root, "test.log"),
    runtimeDir: root,
    toolsDir: root,
    ocrRuntimeDir: root,
    llamaRuntimeDir: root,
    llamaServerPath: "",
  };
}
export function packagedModelPaths(root: string) {
  return {
    ...paths(root),
    isPackaged: true,
    ocrRuntimeDir: join(root, "ocr-runtime"),
    hfHomeDir: join(root, "hf-cache"),
    hfHubCacheDir: join(root, "hf-cache", "hub"),
    llamaCacheDir: join(root, "llama.cpp"),
  } satisfies AppPaths;
}
export async function put(root: string, path: string, value: unknown) {
  const target = join(root, path);
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(
    target,
    typeof value === "string" ? value : JSON.stringify(value),
  );
}
export const signal = () => new AbortController().signal;
export const progress = () => undefined;
export const fixtureWorkId = "00000000-0000-4000-8000-000000000001";
export const fixtureChapterId = "00000000-0000-4000-8000-000000000002";
export const fixturePageId = "00000000-0000-4000-8000-000000000003";
export const fixtureWork = `library/works/${fixtureWorkId}`;
export const fixtureChapter = `${fixtureWork}/chapters/${fixtureChapterId}`;
export const chapterPath = `${fixtureChapter}/chapter.json`;
export async function fixture(root: string) {
  const stamp = "2026-09-24T00:00:00.000Z";
  await put(root, "library/index.json", { workOrder: [fixtureWorkId] });
  await put(root, `${fixtureWork}/work.json`, {
    id: fixtureWorkId,
    title: "이관 테스트",
    chapterOrder: [fixtureChapterId],
    createdAt: stamp,
    updatedAt: stamp,
  });
  const imagePath = join(root, `${fixtureChapter}/pages/source.png`);
  await put(root, `${fixtureChapter}/pages/source.png`, "original bytes");
  const page = {
    id: fixturePageId,
    name: "원본",
    imagePath,
    width: 100,
    height: 100,
    blocks: [clipboardBlock()],
    inpaintedImagePath: join(root, `${fixtureChapter}/pages/result.png`),
    inpaintMaskPath: join(root, `${fixtureChapter}/pages/mask.png`),
    analysisStatus: "idle" as const,
    createdAt: stamp,
    updatedAt: stamp,
  };
  const checkpoint = {
    schemaVersion: 1,
    pipelineContractVersion: "whole-page-prepared-v1",
    pageId: page.id,
    inputRevision: createPageRevision(page),
    sourceLanguage: "ja",
    targetLanguage: "ko",
    blockMode: "auto",
    savedAt: stamp,
    translationDurationMs: 1,
    prepared: {
      kind: "ready",
      resultKind: "no-text",
      warnings: [],
      blocks: [],
    },
  };
  await put(root, `${fixtureChapter}/pages/result.png`, "inpainted bytes");
  await put(root, `${fixtureChapter}/pages/mask.png`, "mask bytes");
  await writeRedactionSnapshot(root, {
    state: {
      ...emptyRedactionDraft(),
      pages: {
        [imagePath]: {
          fingerprint: "a".repeat(64),
          width: 100,
          height: 100,
          strokes: [],
          decision: "reviewed",
        },
      },
    },
  });
  const checkpointBytes = JSON.stringify(checkpoint);
  await put(
    root,
    `${fixtureChapter}/.translation-checkpoint-test/checkpoint.json`,
    checkpointBytes,
  );
  const savedPage = {
    ...page,
    translationCheckpoint: {
      schemaVersion: 1,
      pipelineContractVersion: "whole-page-prepared-v1",
      artifactPath: ".translation-checkpoint-test/checkpoint.json",
      sha256: createHash("sha256").update(checkpointBytes).digest("hex"),
      byteSize: Buffer.byteLength(checkpointBytes),
      inputRevision: createPageRevision(page),
      sourceLanguage: "ja",
      targetLanguage: "ko",
      blockMode: "auto",
      savedAt: stamp,
    },
  };
  await put(root, chapterPath, {
    id: fixtureChapterId,
    workId: fixtureWorkId,
    title: "1화",
    sourceKind: "images",
    status: "idle",
    pageOrder: [page.id],
    pages: [savedPage],
    createdAt: stamp,
    updatedAt: stamp,
  });
  await put(root, "fonts/custom.ttf", "font bytes");
  const runId = "11111111-1111-4111-8111-111111111111";
  await put(root, `page-workflows/${runId}.json`, {
    id: runId,
    request: {
      plan: PageWorkflowPlanSchema.parse({ version: 1, stages: ["detect"] }),
      selection: [{ chapterId: randomUUID(), pageIds: [randomUUID()] }],
    },
    rules: {},
  });
  await put(root, "block-library.json", { schemaVersion: 1, entries: [] });
  await put(
    root,
    "batch-edit-schemes.yaml",
    "schemaVersion: 1\nschemes: []\nsequences: []\n",
  );
  await put(root, "linked-workspaces.json", {
    records: [{ rootPath: "D:\\external-originals" }],
  });
  await put(root, "codex/auth.json", "SOURCE_LOGIN_MUST_NOT_TRAVEL");
  await put(root, "hf-cache/model.bin", "MODEL_MUST_NOT_TRAVEL");
  const settings = resolveDefaultAppSettings({}, null);
  settings.api.sessionHeaderEnabled = true;
  settings.api.sessionHeaderName = "x-session";
  settings.api.customProfiles = {
    portable: {
      ...settings.api,
      name: "Portable session",
      sessionHeaderEnabled: true,
      sessionHeaderName: "x-session",
      extraBodyJson: '{"private":"BODY_SECRET"}',
    },
  };
  settings.api.activeCustomProfileId = "portable";
  await commitSettingsPair(
    paths(root),
    { ...settings },
    {
      apiProfiles: {
        custom: { apiKey: "SOURCE_API_KEY" },
        "custom:portable": { apiKey: "SOURCE_PROFILE_KEY" },
      },
    },
  );
  return { imagePath, checkpoint };
}
