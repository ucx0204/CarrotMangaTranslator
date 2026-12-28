import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { installIdeogramQa } from "../scripts/ui-qa/ideogram-preview";
import { ideogramGateway as api } from "../src/renderer/src/api/ideogramGateway";
import {
  applyApprovedIdeogramLettering,
  type IdeogramLetteringRequest,
} from "../src/shared/ideogramLettering";
import {
  createPageJobTargetSnapshot,
  createPageRevision,
} from "../src/shared/pageRevision";
import { clipboardChapter, clipboardBlock } from "./fixtures/blockClipboard";

afterEach(() => vi.unstubAllGlobals());

async function freshWindow() {
  const file = new URL("../scripts/ui-qa/bridge-source.mjs", import.meta.url);
  const { qaBridgeSource } = await import(file.href);
  const window = { addEventListener: vi.fn() };
  runInNewContext(qaBridgeSource("stable"), {
    window,
    structuredClone,
    crypto: { randomUUID },
  });
  vi.stubGlobal("window", window);
}

it("previews in a fresh window and verifies selection, cancellation and revision checks", async () => {
  await freshWindow();
  const chapter = clipboardChapter([
    clipboardBlock("sound"),
    clipboardBlock("dialogue"),
  ]);
  let page = chapter.pages[0];
  const target = createPageJobTargetSnapshot(chapter.id, page);
  const items = page.blocks.map(
    ({ id, sourceText, translatedText, generatedLettering }) => ({
      blockId: id,
      sourceText,
      translatedText,
      guide: generatedLettering?.dataUrl,
      generated: generatedLettering?.dataUrl,
    }),
  );
  const fixture = { chapterId: chapter.id, page: () => page, items };
  await installIdeogramQa(fixture);
  const request: IdeogramLetteringRequest = {
    requestId: randomUUID(),
    target,
    blockIds: items.map((item) => item.blockId),
    seed: 42,
    variant: "ideogram-4.6-q8",
    guideStyle: "myeongjo-bold",
  };
  const cancel = () =>
    api.cancelIdeogramLettering({ requestId: request.requestId });
  const approve = () =>
    api.approveIdeogramLettering({
      requestId: request.requestId,
      target,
      selections: [{ blockId: "dialogue", choice: "generated" }],
    });
  const guide = await api.previewIdeogramLettering({
    ...request,
    variant: "guide",
  });
  expect(guide.guideStyle).toBe("myeongjo-bold");
  expect(guide.items[0].generated).toBeUndefined();
  await cancel();
  const listener = vi.fn();
  const off = api.onIdeogramLetteringProgress(listener);
  await api.previewIdeogramLettering(request);
  off();
  expect(listener).toHaveBeenCalledTimes(2);
  const next = applyApprovedIdeogramLettering(
    chapter.id,
    page,
    await approve(),
    createPageRevision,
  );
  expect(next.blocks[0]).toBe(page.blocks[0]);
  expect(next.blocks[1]).not.toBe(page.blocks[1]);
  await expect(approve()).rejects.toThrow();
  await api.previewIdeogramLettering(request);
  page = { ...page, width: page.width + 1 };
  await expect(approve()).rejects.toThrow(/변경/);
  page = chapter.pages[0];
  await installIdeogramQa({ ...fixture, delayMs: 60_000 });
  const started = new Promise<void>((resolve) => {
    const unsubscribe = api.onIdeogramLetteringProgress(() => {
      unsubscribe();
      resolve();
    });
  });
  const pending = api.previewIdeogramLettering(request);
  await started;
  await cancel();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
