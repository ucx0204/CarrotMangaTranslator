import { describe, expect, it, vi } from "vitest";
import {
  createIdeogramLetteringPreviewService,
  type IdeogramLetteringPorts,
} from "../src/main/application/ideogramLetteringPreview";
import {
  applyApprovedIdeogramLettering,
  withIdeogramLettering,
  type IdeogramLetteringRequest,
} from "../src/shared/ideogramLettering";
import {
  createPageJobTargetSnapshot,
  createPageRevision,
} from "../src/shared/pageRevision";
import { getActiveGeneratedLettering } from "../src/shared/generatedLettering";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { TranslationBlock } from "../src/shared/textTypes";

const block: TranslationBlock = {
  id: "sfx",
  bbox: { x: 125, y: 250, w: 500, h: 300 },
  type: "nonsolid",
  sourceText: "ドン",
  translatedText: "쿵",
  confidence: 1,
  sourceDirection: "horizontal",
  renderDirection: "horizontal",
  fontSizePx: 28,
  lineHeight: 1.2,
  textAlign: "center",
  textColor: "#000000",
  opacity: 0,
  backgroundColor: "#ffffff",
};
const page: MangaPage = {
  id: "p",
  name: "p",
  imagePath: "p.png",
  dataUrl: "",
  width: 800,
  height: 1200,
  blocks: [block, { ...block, id: "dialogue", translatedText: "언제?" }],
  analysisStatus: "completed",
  createdAt: "",
  updatedAt: "",
};
const target = createPageJobTargetSnapshot("chapter", page);
const request: IdeogramLetteringRequest = {
  requestId: "request",
  target,
  variant: "ideogram-4.6-q8",
  blockIds: ["sfx"],
  seed: 42,
};
const guide = "data:image/png;base64,Zw==";
const generated = "data:image/png;base64,bQ==";
const item = {
  blockId: "sfx",
  sourceText: "ドン",
  translatedText: "쿵",
  guide,
  generated,
};
const approval = {
  target,
  requestId: request.requestId,
  selections: [{ blockId: "sfx", choice: "generated" as const }],
};
function service(overrides: Partial<IdeogramLetteringPorts> = {}) {
  return createIdeogramLetteringPreviewService({
    createPageRevision,
    openPage: async () => page,
    prepare: async () => [item],
    ...overrides,
  });
}

describe("local lettering preview", () => {
  it("returns only explicit one-time selections, with no renderer image input", async () => {
    const session = service();
    const preview = await session.previewIdeogramLettering(request);
    preview.items[0].generated = guide;
    const approved = await session.approveIdeogramLettering(approval);
    const next = applyApprovedIdeogramLettering(
      "chapter",
      page,
      approved,
      createPageRevision,
    );
    expect(next.blocks[0].generatedLettering?.dataUrl).toBe(generated);
    expect(page.blocks[0].generatedLettering).toBeUndefined();
    expect(next.blocks[1]).toBe(page.blocks[1]);
    expect(next.imagePath).toBe(page.imagePath);
    expect(
      getActiveGeneratedLettering({
        ...next.blocks[0],
        translatedText: "edited",
      }),
    ).toBeNull();
    expect(() =>
      applyApprovedIdeogramLettering(
        "chapter",
        next,
        approved,
        createPageRevision,
      ),
    ).toThrow();
    expect(() =>
      applyApprovedIdeogramLettering(
        "other",
        page,
        approved,
        createPageRevision,
      ),
    ).toThrow();
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow();
  });

  it("keeps only page-space occlusion when replacing older editable artwork", () => {
    const prior = withIdeogramLettering(block, guide);
    const mask = {
      shape: "circle" as const,
      mode: "hide" as const,
      points: [{ x: 50, y: 20 }],
      radiusX: 5,
      radiusY: 5,
      softness: 0,
    };
    const previous = {
      ...prior.generatedLettering,
      enabled: false,
      maskStrokes: [
        { ...mask, space: "page" as const },
        { ...mask, space: "asset" as const },
      ],
      paintStrokes: [],
      partMoves: [],
    };
    const next = withIdeogramLettering(
      { ...block, generatedLettering: previous },
      generated,
    );
    expect(next.generatedLettering.maskStrokes).toEqual([
      previous.maskStrokes[0],
    ]);
    expect(next.generatedLettering.partMoves).toBeUndefined();
    expect(next.generatedLettering.paintStrokes).toBeUndefined();
    expect(getActiveGeneratedLettering(next)?.dataUrl).toBe(generated);
    expect(previous.maskStrokes).toHaveLength(2);
    expect(() =>
      withIdeogramLettering(
        { ...block, imageGenerationBlocked: "sexual" },
        guide,
      ),
    ).toThrow();
  });

  it("never substitutes a guide on generation failure", async () => {
    const session = service({
      prepare: async () => [{ ...item, generated: undefined, issue: "edge" }],
    });
    await session.previewIdeogramLettering(request);
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow();
    await session.previewIdeogramLettering({ ...request, requestId: "second" });
    const selected = await session.approveIdeogramLettering({
      target,
      requestId: "second",
      selections: [{ blockId: "sfx", choice: "guide" }],
    });
    expect(selected.patches[0].generatedLettering.dataUrl).toBe(guide);
  });

  it("carries the reviewed SFX occlusion into subsequent edits without changing the source", () => {
    const polygon = [
      { x: 13, y: 21 },
      { x: 22, y: 15 },
      { x: 20, y: 36 },
    ];
    const first = withIdeogramLettering(block, generated, [polygon]);
    const edited = withIdeogramLettering(first, guide);
    expect(edited.generatedLettering.occlusionPolygons).toEqual([polygon]);
    const updated = withIdeogramLettering(edited, generated, [
      [...polygon].reverse(),
    ]);
    expect(updated.generatedLettering.occlusionPolygons).toEqual([
      [...polygon].reverse(),
    ]);
    expect(edited.generatedLettering.occlusionPolygons).toEqual([polygon]);
    expect(block.generatedLettering).toBeUndefined();
    expect(() => withIdeogramLettering(first, guide, [[polygon[0]]])).toThrow();
  });

  it("checks revision before rendering, after preparation and again on approval", async () => {
    const changed = { ...page, blocks: [{ ...block, translatedText: "탁" }] };
    const prepare = vi.fn(async () => [item]);
    const openPage = vi.fn(async () => changed);
    const session = service({ openPage, prepare });
    await expect(session.previewIdeogramLettering(request)).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
    openPage.mockResolvedValueOnce(page);
    await expect(session.previewIdeogramLettering(request)).rejects.toThrow();
    expect(prepare).toHaveBeenCalledTimes(1);
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow();
    openPage.mockResolvedValueOnce(page).mockResolvedValueOnce(page);
    await session.previewIdeogramLettering(request);
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow();
  });

  it("discards pending approval if the editor cancels during the final page read", async () => {
    const openPage = vi.fn(async () => page);
    const session = service({ openPage });
    await session.previewIdeogramLettering(request);
    let finish!: (fresh: MangaPage) => void;
    openPage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const applying = session.approveIdeogramLettering(approval);
    const cancel = session.cancelIdeogramLettering(request);
    finish(page);
    await expect(applying).rejects.toThrow();
    await cancel;
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow();
    await session.previewIdeogramLettering(request);
    await session.dispose();
  });

  it("does not allow duplicate, absent, or mismatched block identities", async () => {
    const session = service();
    for (const blockIds of [[], ["wrong"], ["sfx", "sfx"], ["dialogue"]])
      await expect(
        session.previewIdeogramLettering({ ...request, blockIds }),
      ).rejects.toThrow();
    await expect(
      session.previewIdeogramLettering({ ...request, variant: "guide" }),
    ).rejects.toThrow();
    await session.previewIdeogramLettering(request);
    await expect(
      session.approveIdeogramLettering({
        ...approval,
        selections: [...approval.selections, ...approval.selections],
      }),
    ).rejects.toThrow();
  });

  it.each([
    ["changed source", [{ ...item, sourceText: "ゴン" }]],
    ["changed translation", [{ ...item, translatedText: "펑" }]],
    ["duplicate result", [item, { ...item }]],
    [
      "unrequested block",
      [{ ...item, blockId: "dialogue", translatedText: "언제?" }],
    ],
    ["unknown block", [{ ...item, blockId: "missing" }]],
  ] as const)(
    "rejects a %s returned by preparation and accepts a fresh preview",
    async (_case, results) => {
      const prepare = vi
        .fn<IdeogramLetteringPorts["prepare"]>()
        .mockResolvedValueOnce([...results])
        .mockResolvedValueOnce([item]);
      const session = service({ prepare });
      await expect(session.previewIdeogramLettering(request)).rejects.toThrow(
        /일치하지/,
      );
      await expect(session.approveIdeogramLettering(approval)).rejects.toThrow(
        /만료/,
      );
      await session.previewIdeogramLettering(request);
      const approved = await session.approveIdeogramLettering(approval);
      expect(approved.patches[0].generatedLettering.dataUrl).toBe(generated);
      await session.dispose();
    },
  );

  it("rejects a partial response before even the returned artwork can be approved", async () => {
    const session = service();
    await expect(
      session.previewIdeogramLettering({
        ...request,
        blockIds: ["sfx", "dialogue"],
      }),
    ).rejects.toThrow(/결과가 누락/);
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow(
      /만료/,
    );
    expect(page.blocks.every((value) => !value.generatedLettering)).toBe(true);
    await session.dispose();
  });

  it("retains an explicit guide failure while allowing approval of an independent successful block", async () => {
    const failed = {
      blockId: "dialogue",
      sourceText: page.blocks[1].sourceText,
      translatedText: page.blocks[1].translatedText,
      issue: "guide" as const,
    };
    const session = service({ prepare: async () => [failed, item] });
    const preview = await session.previewIdeogramLettering({
      ...request,
      blockIds: ["sfx", "dialogue"],
    });
    expect(preview.items).toEqual([failed, item]);
    const approved = await session.approveIdeogramLettering(approval);
    expect(approved.patches.map((patch) => patch.blockId)).toEqual(["sfx"]);
    expect(approved.patches[0].generatedLettering.dataUrl).toBe(generated);
    await session.dispose();
  });

  it("consumes invalid approvals without defaulting to any available bitmap", async () => {
    const session = service();
    await session.previewIdeogramLettering(request);
    await expect(
      session.approveIdeogramLettering({
        ...approval,
        selections: [],
      }),
    ).rejects.toThrow(/적용할 글자를 선택/);
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow(
      /만료/,
    );
    await session.previewIdeogramLettering(request);
    await expect(
      session.approveIdeogramLettering({
        ...approval,
        selections: [{ blockId: "sfx", choice: "original" as never }],
      }),
    ).rejects.toThrow(/선택한 글자 그림이 없습니다/);
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow(
      /만료/,
    );
    await session.dispose();
  });

  it("serializes, cancels in-flight work, and disposes a ready preview", async () => {
    const prepare = vi.fn<IdeogramLetteringPorts["prepare"]>();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    prepare.mockImplementationOnce(async (_page, _request, signal) => {
      started();
      await new Promise<void>((done) =>
        signal.addEventListener("abort", () => done(), { once: true }),
      );
      return [item];
    });
    prepare.mockResolvedValue([item]);
    const session = service({ prepare });
    const pending = session.previewIdeogramLettering(request);
    await ready;
    await expect(session.previewIdeogramLettering(request)).rejects.toThrow();
    await session.cancelIdeogramLettering({ requestId: "unrelated" });
    await session.cancelIdeogramLettering(request);
    await expect(pending).rejects.toThrow();
    await session.previewIdeogramLettering(request);
    await session.dispose();
    await expect(session.approveIdeogramLettering(approval)).rejects.toThrow();
    await expect(session.previewIdeogramLettering(request)).rejects.toThrow();
  });
});
