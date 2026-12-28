import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ChapterSnapshot, MangaPage } from "../src/shared/libraryTypes";
import {
  createPageJobTargetSnapshot,
  createPageRevision,
  createSoundEffectReviewPageRevision,
} from "../src/shared/pageRevision";
import { pageContentResource } from "../src/shared/appActivityTypes";
import {
  SOUND_EFFECT_IMAGE_RECOVERY_FILE,
  SOUND_EFFECT_IMAGE_RECOVERY_RUN_ID,
  type SoundEffectImageRecoveryPlan,
} from "../src/main/soundEffectImageRecoveryPlan";
import { mcpAppEnvironment } from "./mcpAppEnvironment.fixture";
import { makeBlock, makeChapter } from "./unifiedInpaintingUiFixtures";

const runId = "d242523b-1aa1-459b-ac41-097ecd2dc985";
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

function recovery(stored: ChapterSnapshot): SoundEffectImageRecoveryPlan {
  return {
    version: 2,
    runId,
    chapterId: stored.id,
    eraseOriginal: true,
    output: "image",
    ideogramLettering: { variant: "ideogram-4.6-q4", seed: 42 },
    pages: stored.pages.flatMap((page) => {
      const blocks = page.blocks.filter((block) => block.textRole === "sound");
      if (!blocks.length) return [];
      const blockIds = blocks.map(({ id }) => id);
      return [
        {
          pageId: page.id,
          revision: createPageRevision(page),
          blockIds,
          erasedBlockIds: page.inpaintedImagePath ? blockIds : [],
          completed: false,
          reading: {
            summary: "",
            regions: blocks.map((block) => ({
              id: block.id,
              action: "image" as const,
              role: "sound" as const,
              direction: "horizontal" as const,
              background: "artwork" as const,
              reason: "",
              sourceText: block.sourceText,
              translatedText: block.translatedText,
              sourceBbox: block.bbox,
              renderBbox: block.renderBbox ?? block.bbox,
            })),
          },
        },
      ];
    }),
  };
}

async function fixture(count = 2) {
  const { libraryDir: root, close } = await mcpAppEnvironment();
  cleanups.push(close);
  const { getLibraryRoot } =
    await import("../src/main/libraryStore/libraryPaths");
  expect(getLibraryRoot()).toBe(root);
  const chapter = makeChapter();
  const workDir = join(root, "works", chapter.workId);
  const directory = join(workDir, "chapters", chapter.id);
  const chapterPath = join(directory, "chapter.json");
  const workPath = join(workDir, "work.json");
  const runDir = join(directory, "runs", runId);
  const sidecar = join(runDir, SOUND_EFFECT_IMAGE_RECOVERY_FILE);
  await mkdir(directory, { recursive: true });
  const original = join(directory, "original.png");
  const image = {
    inpaintedImagePath: join(directory, "clean.png"),
    inpaintMaskPath: join(directory, "mask.png"),
  };
  for (const path of [original, ...Object.values(image)])
    await writeFile(path, "fixture");
  const pages = Array.from({ length: count }, (_, i): MangaPage => ({
    ...chapter.pages[0],
    id: `page-${i}`,
    imagePath: original,
    blocks: [{ ...makeBlock(), id: `other-${i}` }],
    soundEffectReview: {
      contractVersion: 3,
      producer: "hayai-regions-v1",
      regions: [
        {
          id: "FX001",
          bbox: { x: 340, y: 125, w: 100, h: 120 },
          detectorConfidence: 1,
        },
      ],
      resolvedRegions: [],
      regionOverrides: [],
      manualRegions: [],
    },
  }));
  await writeFile(
    join(root, "index.json"),
    JSON.stringify({ workOrder: [chapter.workId] }),
  );
  await writeFile(
    workPath,
    JSON.stringify({
      id: chapter.workId,
      title: "fixture",
      chapterOrder: [chapter.id],
      createdAt: chapter.createdAt,
      updatedAt: chapter.updatedAt,
    }),
  );
  await writeFile(
    chapterPath,
    JSON.stringify({
      ...chapter,
      pageOrder: pages.map(({ id }) => id),
      pages: pages.map(({ dataUrl: _data, ...page }) => page),
    }),
  );
  const library = await import("../src/main/library");
  const tx = await import("../src/main/libraryStore/libraryTransaction");
  const { installLinkedWorkspaceSaveNotifier } =
    await import("../src/main/linkedWorkspace/linkedWorkspaceNotifications");
  const notify = vi.fn(async () => {});
  cleanups.push(installLinkedWorkspaceSaveNotifier(notify, vi.fn()));
  const points: string[] = [];
  cleanups.push(
    tx.setLibraryTransactionCrashInjectorForTests((point) => {
      points.push(point);
    }),
  );
  const read = () => library.openChapter(chapter.id);
  const initial = await read();
  const updates = initial.pages.map((page) => ({
    pageId: page.id,
    expectedRevision: createSoundEffectReviewPageRevision(page),
    entries: [
      {
        regionId: "FX001",
        block: {
          ...makeBlock(),
          id: `${page.id}-${runId}-sfx-1`,
          textRole: "sound" as const,
          translatedText: "슥",
        },
        additionalBlocks: [
          {
            ...makeBlock(),
            id: `${page.id}-${runId}-sfx-2`,
            textRole: "sound" as const,
          },
        ],
      },
    ],
  }));
  const originals = async () => [
    await readFile(chapterPath, "utf8"),
    await readFile(workPath, "utf8"),
  ];
  const baseline = await originals();
  return {
    root,
    directory,
    runDir,
    sidecar,
    image,
    chapterId: chapter.id,
    initial,
    read,
    library,
    tx,
    notify,
    points,
    updates,
    originals,
    baseline,
  };
}

it("keeps single-page append, extra reviewed blocks, optional image and stale checks together", async () => {
  const f = await fixture();
  const { pageId, expectedRevision, entries } = f.updates[0];
  const append = () =>
    f.library.appendResolvedSoundEffectBlocks(
      f.chapterId,
      pageId,
      expectedRevision,
      entries,
      f.image,
    );
  const saved = await append();
  expect(saved.pages[0]).toMatchObject({
    ...f.image,
    analysisStatus: "completed",
    blocks: [
      f.initial.pages[0].blocks[0],
      entries[0].block,
      entries[0].additionalBlocks[0],
    ],
    soundEffectReview: {
      resolvedRegions: [
        { regionId: entries[0].regionId, blockId: entries[0].block.id },
      ],
    },
  });
  expect(saved.pages[1]).toEqual(f.initial.pages[1]);
  expect(await f.read()).toEqual(saved);
  await expect(append()).rejects.toThrow("변경");
  await expect(
    f.library.appendResolvedSoundEffectBlocks(
      f.chapterId,
      pageId,
      createSoundEffectReviewPageRevision(saved.pages[0]),
      entries,
    ),
  ).rejects.toThrow("이미 처리");
  expect(f.notify).toHaveBeenCalledExactlyOnceWith(
    f.chapterId,
    [pageId],
    undefined,
  );
  expect(
    f.points.filter((point) => point === "after-replace-step"),
  ).toHaveLength(2);
  expect(await f.read()).toEqual(saved);
});

it.each(["text", "image"])(
  "accepts a mask added during SFX translation and keeps it only for the same background (%s)",
  async (output) => {
    const f = await fixture(1);
    const { pageId, entries } = f.updates[0];
    const clean = {
      ...f.initial.pages[0],
      inpaintedImagePath: f.image.inpaintedImagePath,
    };
    const before = await f.library.updatePagesAfterInpainting(f.chapterId, [
      clean,
    ]);
    const expected = createSoundEffectReviewPageRevision(before.pages[0]);
    await f.library.updatePagesAfterInpainting(f.chapterId, [
      { ...before.pages[0], ...f.image, maskProvenance: "derived-diff" },
    ]);
    const replacement = join(f.directory, "replacement.png");
    await writeFile(replacement, "fixture");
    const saved = await f.library.appendResolvedSoundEffectBlocks(
      f.chapterId,
      pageId,
      expected,
      entries,
      output === "image" ? { inpaintedImagePath: replacement } : undefined,
    );
    expect(saved.pages[0].inpaintMaskPath).toBe(
      output === "image" ? undefined : f.image.inpaintMaskPath,
    );
    expect(saved.pages[0].maskProvenance).toBe(
      output === "image" ? undefined : "derived-diff",
    );
    expect(await f.read()).toEqual(saved);
  },
);

it("keeps single-page text saves separate and refuses empty or duplicate entries before publishing", async () => {
  const f = await fixture();
  const { pageId, expectedRevision, entries } = f.updates[0];
  const append = (values: typeof entries) =>
    f.library.appendResolvedSoundEffectBlocks(
      f.chapterId,
      pageId,
      expectedRevision,
      values,
    );
  await expect(append([])).rejects.toThrow("없습니다");
  await expect(append([...entries, ...entries])).rejects.toThrow("중복");
  await expect(append([{ ...entries[0], regionId: "absent" }])).rejects.toThrow(
    "후보",
  );
  expect(f.points).toEqual([]);
  const saved = await append(entries);
  expect(saved.pages[0].inpaintedImagePath).toBeUndefined();
  expect(saved.pages[0].blocks).toHaveLength(3);
  await expect(readFile(f.sidecar)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["none", "runs", "run"] as const)(
  "stores twelve reviewed pages and one recovery record in a single transaction with %s already present",
  async (existing) => {
    const f = await fixture(13);
    expect(SOUND_EFFECT_IMAGE_RECOVERY_FILE).toBe(
      "sound-effect-image-recovery.json",
    );
    expect(runId).toMatch(SOUND_EFFECT_IMAGE_RECOVERY_RUN_ID);
    if (existing !== "none")
      await mkdir(existing === "run" ? f.runDir : join(f.directory, "runs"), {
        recursive: true,
      });
    const updates = f.updates.slice(0, 12).reverse();
    const build = vi.fn(recovery);
    const saved = await f.library.appendResolvedSoundEffectPages(
      f.chapterId,
      updates,
      build,
    );
    expect(build).toHaveBeenCalledExactlyOnceWith(saved);
    expect(
      f.points.filter((point) => point === "after-initial-journal"),
    ).toHaveLength(1);
    expect(
      f.points.filter((point) => point === "after-commit-point"),
    ).toHaveLength(1);
    expect(
      f.points.filter((point) => point === "after-replace-step"),
    ).toHaveLength(existing === "run" ? 3 : 2);
    expect(
      f.points.filter((point) => point === "after-publish-step"),
    ).toHaveLength(existing === "run" ? 0 : 1);
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(
      f.chapterId,
      updates.map(({ pageId }) => pageId),
      undefined,
    );
    expect(saved.pages[12]).toEqual(f.initial.pages[12]);
    expect(
      saved.pages
        .slice(0, 12)
        .every(
          (page) =>
            page.blocks.length === 3 && page.updatedAt === saved.updatedAt,
        ),
    ).toBe(true);
    expect(JSON.parse((await f.originals())[1]).updatedAt).toBe(
      saved.updatedAt,
    );
    const stored = await f.read();
    expect(stored).toEqual(saved);
    expect(JSON.parse(await readFile(f.sidecar, "utf8"))).toEqual(
      recovery(stored),
    );
    expect(await readdir(join(f.root, ".transactions", "active"))).toEqual([]);
  },
);

it("validates every page and review before creating any transaction", async () => {
  const f = await fixture();
  const [a, b] = f.updates;
  const build = vi.fn(recovery);
  const append = (updates: typeof f.updates) =>
    f.library.appendResolvedSoundEffectPages(f.chapterId, updates, build);
  await expect(append([])).rejects.toThrow("없습니다");
  await expect(append([a, a])).rejects.toThrow("중복");
  await expect(append([a, { ...b, pageId: "missing" }])).rejects.toThrow(
    "후보",
  );
  await expect(append([a, { ...b, entries: [] }])).rejects.toThrow("없습니다");
  await expect(
    append([a, { ...b, entries: [...b.entries, ...b.entries] }]),
  ).rejects.toThrow("중복");
  const duplicate = { ...b.entries[0], additionalBlocks: [b.entries[0].block] };
  await expect(append([a, { ...b, entries: [duplicate] }])).rejects.toThrow(
    "중복",
  );
  await expect(
    append([a, { ...b, expectedRevision: a.expectedRevision }]),
  ).rejects.toThrow("변경");
  await expect(
    append([a, { ...b, entries: [{ ...b.entries[0], regionId: "absent" }] }]),
  ).rejects.toThrow("후보");
  expect(f.points).toEqual([]);
  expect(build).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
  expect(await f.originals()).toEqual(f.baseline);
});

it("checks permission for the last page before writing and respects the matching job owner", async () => {
  const f = await fixture(12);
  const { AppActivityGate } = await import("../src/main/appActivityGate");
  const { libraryMutationCoordinator } =
    await import("../src/main/libraryStore/libraryMutationCoordinator");
  const { withLibraryActivityOwner } = await import("../src/main/library/lock");
  const gate = new AppActivityGate();
  libraryMutationCoordinator.configureActivityGate(gate);
  const held = gate.acquire({
    id: "job",
    ownerId: "owner",
    category: "job",
    kind: "sound-effect-translation",
    mutatesLibrary: true,
    blocksQuit: true,
    resources: [pageContentResource(f.chapterId, f.updates[11].pageId)],
  });
  cleanups.push(() => {
    held.release();
    libraryMutationCoordinator.configureActivityGate(null);
  });
  const append = () =>
    f.library.appendResolvedSoundEffectPages(f.chapterId, f.updates, recovery);
  await expect(append()).rejects.toMatchObject({ code: "APP_ACTIVITY_BUSY" });
  expect(f.points).toEqual([]);
  expect(await f.originals()).toEqual(f.baseline);
  expect(f.notify).not.toHaveBeenCalled();
  await withLibraryActivityOwner("owner", append);
  expect(f.notify).toHaveBeenCalledOnce();
});

it("rejects another chapter or an unsafe run ID before staging any recovery destination", async () => {
  const f = await fixture();
  // An array with a UUID would pass a coercing RegExp.test without a string check.
  await expect(
    f.library.appendResolvedSoundEffectPages(
      f.chapterId,
      f.updates,
      (stored) => {
        const plan = recovery(stored);
        Reflect.set(plan, "runId", [runId]);
        return plan;
      },
    ),
  ).rejects.toThrow("복구 작업 ID");
  for (const patch of [
    { chapterId: "other" },
    { runId: "../parent" },
    { runId: "bad-id" },
    { runId: "C:\\outside" },
    { runId: runId + "/nested" },
  ]) {
    await expect(
      f.library.appendResolvedSoundEffectPages(
        f.chapterId,
        f.updates,
        (stored) => ({
          ...recovery(stored),
          ...patch,
        }),
      ),
    ).rejects.toThrow("복구 작업 ID");
  }
  expect(await f.originals()).toEqual(f.baseline);
  await expect(readdir(join(f.directory, "runs"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(f.notify).not.toHaveBeenCalled();
});

async function preparedFixture() {
  const f = await fixture();
  const saved = await f.library.appendResolvedSoundEffectPages(
    f.chapterId,
    f.updates,
    recovery,
  );
  const original = saved.pages[0];
  const expected = createPageJobTargetSnapshot(f.chapterId, original);
  const build = vi.fn(recovery);
  const update = (assertCanCommit?: () => void) =>
    f.library.updatePagesAfterInpainting(
      f.chapterId,
      [{ ...original, ...f.image }],
      { expectedTargets: [expected], soundEffectRecovery: build },
      assertCanCommit,
    );
  f.notify.mockClear();
  f.points.length = 0;
  const files = async () => [
    ...(await f.originals()),
    await readFile(f.sidecar, "utf8"),
  ];
  const before = await files();
  return { ...f, saved, expected, build, update, files, before };
}

it("stages the new image and its exact stored revision in the same transaction and rejects a stale second update", async () => {
  const f = await preparedFixture();
  const saved = await f.update();
  expect(f.build).toHaveBeenCalledExactlyOnceWith(saved);
  const checkpoint = JSON.parse(await readFile(f.sidecar, "utf8"));
  expect(checkpoint).toEqual(recovery(await f.read()));
  expect(checkpoint.pages[0].erasedBlockIds).toHaveLength(2);
  expect(checkpoint.pages[1].erasedBlockIds).toEqual([]);
  expect(checkpoint.pages[0].revision).not.toBe(f.expected.revision);
  expect(f.points.filter((p) => p === "after-replace-step")).toHaveLength(3);
  expect(f.points.filter((p) => p === "after-commit-point")).toHaveLength(1);
  const after = await f.files();
  await expect(f.update()).rejects.toThrow();
  expect(await f.files()).toEqual(after);
  expect(f.build).toHaveBeenCalledOnce();
  expect(f.notify).toHaveBeenCalledExactlyOnceWith(
    f.chapterId,
    [saved.pages[0].id],
    undefined,
  );
});

it.each([1, 2])(
  "rolls back chapter, work and recovery when cancelled at publication check %i",
  async (boundary) => {
    const f = await preparedFixture();
    let checks = 0;
    const assertCanCommit = () => {
      if (++checks === boundary)
        throw new DOMException("cancelled", "AbortError");
    };
    await expect(f.update(assertCanCommit)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(f.points.filter((p) => p === "after-replace-step")).toHaveLength(
      boundary === 1 ? 0 : 3,
    );
    expect(await f.files()).toEqual(f.before);
    expect(await f.read()).toEqual(f.saved);
    expect(f.notify).not.toHaveBeenCalled();
  },
);

it("rolls back chapter and work if the staged recovery is damaged before installation", async () => {
  const f = await preparedFixture();
  const active = join(f.root, ".transactions", "active");
  let installed = 0;
  cleanups.push(
    f.tx.setLibraryTransactionCrashInjectorForTests(async (point) => {
      if (point !== "after-replace-step" || ++installed !== 2) return;
      const ids = await readdir(active);
      expect(ids).toHaveLength(1);
      const staged = join(active, ids[0], "staged");
      const remaining = await readdir(staged);
      expect(remaining).toHaveLength(1);
      const path = join(staged, remaining[0]);
      expect(JSON.parse(await readFile(path, "utf8")).runId).toBe(runId);
      await writeFile(path, "{truncated");
    }),
  );
  await expect(f.update()).rejects.toThrow("staged replacement hash");
  expect(installed).toBe(2);
  expect(await f.files()).toEqual(f.before);
  expect(f.notify).not.toHaveBeenCalled();
  expect(await readdir(active)).toEqual([]);
});

it.each(["none", "runs", "run"] as const)(
  "recovers a process interruption after installing the first recovery file with %s present",
  async (existing) => {
    const f = await fixture();
    if (existing !== "none")
      await mkdir(existing === "run" ? f.runDir : join(f.directory, "runs"), {
        recursive: true,
      });
    const restore = f.tx.setLibraryTransactionCrashInjectorForTests((point) => {
      if (point === "before-commit-point")
        throw new f.tx.SimulatedLibraryTransactionCrash(point);
    });
    try {
      await expect(
        f.library.appendResolvedSoundEffectPages(
          f.chapterId,
          f.updates,
          recovery,
        ),
      ).rejects.toBeInstanceOf(f.tx.SimulatedLibraryTransactionCrash);
    } finally {
      restore();
    }
    expect(await f.originals()).not.toEqual(f.baseline);
    expect(JSON.parse(await readFile(f.sidecar, "utf8")).pages).toHaveLength(2);
    const { recoverLibraryTransactions } =
      await import("../src/main/libraryStore/libraryTransactionRecovery");
    await recoverLibraryTransactions();
    expect(await f.originals()).toEqual(f.baseline);
    await expect(readFile(f.sidecar)).rejects.toMatchObject({ code: "ENOENT" });
    if (existing === "none")
      await expect(readdir(join(f.directory, "runs"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    else
      expect(
        await readdir(
          existing === "run" ? f.runDir : join(f.directory, "runs"),
        ),
      ).toEqual([]);
    expect(f.notify).not.toHaveBeenCalled();
  },
);

it("rejects a failing recovery builder and restores the unmodified chapter", async () => {
  const f = await fixture();
  await expect(
    f.library.appendResolvedSoundEffectPages(f.chapterId, f.updates, () => {
      throw new Error("cannot construct plan");
    }),
  ).rejects.toThrow("cannot construct plan");
  expect(await f.originals()).toEqual(f.baseline);
  expect(f.points).not.toContain("after-replace-step");
  expect(f.notify).not.toHaveBeenCalled();
});
