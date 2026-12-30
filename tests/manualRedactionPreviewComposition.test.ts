import { nativeImage } from "electron";
import { PNG } from "pngjs";
import { imageNativeBoundary } from "./mcpImageNative.fixture";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  openRedactionWorkspaceSession,
  closeRedactionWorkspace,
  saveRedactionWorkspace,
} from "../src/main/imageRedactionWorkspaceSessions";
import { getRedactionWorkspacePreview } from "../src/main/imageRedactionWorkspacePreview";

// Only the Electron image-decoder boundary is replaced; sessions, fingerprints,
// immutable snapshots, temporary files and workspace persistence are real.
vi.mock("electron", () => ({
  nativeImage: { createFromBuffer: vi.fn(), createFromPath: vi.fn() },
}));
const roots: string[] = [],
  sessions: string[] = [];
const empty = { isEmpty: () => true } as Electron.NativeImage;
const decoded = {
  isEmpty: () => false,
  getSize: () => ({ width: 20, height: 20 }),
  toDataURL: () => "data:image/png;base64,fixture",
} as Electron.NativeImage;
beforeEach(() => {
  vi.mocked(nativeImage.createFromBuffer).mockReset().mockReturnValue(empty);
  vi.mocked(nativeImage.createFromPath).mockReset().mockReturnValue(empty);
});
afterEach(async () => {
  for (const id of sessions.splice(0)) await closeRedactionWorkspace(id);
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture(bytes: Buffer = Buffer.from("source bytes")) {
  const root = await mkdtemp(join(tmpdir(), "redaction-composition-"));
  roots.push(root);
  const path = join(root, "original.jpg");
  await writeFile(path, bytes);
  const page = {
    id: "page",
    name: "original.jpg",
    imagePath: path,
    fingerprint: createHash("sha256").update(bytes).digest("hex"),
    width: 20,
    height: 20,
    strokes: [],
  };
  const id = randomUUID();
  sessions.push(id);
  const workspace = await openRedactionWorkspaceSession([page], id, root);
  const request = { sessionId: id, pageId: page.id, maxEdge: 320 as const };
  return { root, path, bytes, page, workspace, request };
}
it("uses the supplied decoder with frozen source bytes and the session cancellation signal", async () => {
  const f = await fixture();
  const decode = vi.fn(async (path: string, signal?: AbortSignal) => {
    expect(path).not.toBe(f.path);
    expect(await readFile(path)).toEqual(f.bytes);
    expect(signal?.aborted).toBe(false);
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue(decoded);
    return Buffer.from("decoded bytes");
  });
  expect(await getRedactionWorkspacePreview(f.request, decode)).toBe(
    decoded.toDataURL(),
  );
  expect(decode).toHaveBeenCalledOnce();
  await expect(readFile(decode.mock.calls[0][0])).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await readFile(f.path)).toEqual(f.bytes);
  await expect(getRedactionWorkspacePreview(f.request, decode)).resolves.toBe(
    decoded.toDataURL(),
  );
  expect(decode).toHaveBeenCalledOnce();
});
it("rejects replaced source bytes before decoding or returning a cached preview", async () => {
  const f = await fixture();
  vi.mocked(nativeImage.createFromBuffer).mockReturnValue(decoded);
  const decode = vi.fn(async () => null);
  await getRedactionWorkspacePreview(f.request, decode);
  await writeFile(f.path, "replacement");
  await expect(getRedactionWorkspacePreview(f.request, decode)).rejects.toThrow(
    "변경",
  );
  expect(decode).not.toHaveBeenCalled();
});
it("aborts a decoder when the owning session closes and does not return its late image", async () => {
  const f = await fixture();
  const decode = vi.fn(async (_path: string, signal?: AbortSignal) => {
    await closeRedactionWorkspace(f.workspace.sessionId);
    expect(signal?.aborted).toBe(true);
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue(decoded);
    return Buffer.from("late image");
  });
  await expect(
    getRedactionWorkspacePreview(f.request, decode),
  ).rejects.toThrow();
  expect(decode).toHaveBeenCalledOnce();
});
it("stores and reopens decisions only in the supplied data root", async () => {
  const f = await fixture();
  await saveRedactionWorkspace({
    sessionId: f.workspace.sessionId,
    expectedRevision: 0,
    changes: [
      {
        id: f.page.id,
        fingerprint: f.page.fingerprint,
        strokes: f.page.strokes,
        decision: "reviewed",
      },
    ],
    view: f.workspace.view,
    preferences: f.workspace.preferences,
    presets: [],
  });
  const other = await mkdtemp(join(tmpdir(), "redaction-separate-root-"));
  roots.push(other);
  const id = randomUUID();
  sessions.push(id);
  const isolated = await openRedactionWorkspaceSession([f.page], id, other);
  expect(isolated.pages[0].decision).toBe("unreviewed");
  expect(isolated.revision).toBe(0);
  expect(await readFile(f.path)).toEqual(f.bytes);
});

async function reopen(f: Awaited<ReturnType<typeof fixture>>, page = f.page) {
  const sessionId = randomUUID();
  sessions.push(sessionId);
  await openRedactionWorkspaceSession([page], sessionId, f.root);
  return { ...f.request, sessionId };
}

it("shares only overlapping decodes, then releases the native page for a new variant", async () => {
  const f = await fixture();
  const accepted = Buffer.from("decoded");
  vi.mocked(nativeImage.createFromBuffer, { partial: true }).mockImplementation(
    (input) =>
      input.equals(accepted) ? { ...decoded, crop: () => decoded } : empty,
  );
  const decode = vi.fn(async () => accepted);
  const overview = { ...f.request, maxEdge: 2048 as const };
  expect(
    await Promise.all([
      getRedactionWorkspacePreview(f.request, decode),
      getRedactionWorkspacePreview(overview, decode),
    ]),
  ).toEqual([decoded.toDataURL(), decoded.toDataURL()]);
  expect(decode).toHaveBeenCalledOnce();
  const region = { x: 0, y: 0, width: 20, height: 20 };
  expect(
    await getRedactionWorkspacePreview({ ...overview, region }, decode),
  ).toBe(decoded.toDataURL());
  expect(decode).toHaveBeenCalledTimes(2);
});

it("rejects a replacement during an earlier snapshot decode before using its pixels", async () => {
  const f = await fixture();
  const second = vi.fn(async () => null);
  const first = async (path: string) => {
    await writeFile(f.path, "replacement");
    await expect(
      getRedactionWorkspacePreview({ ...f.request, maxEdge: 2048 }, second),
    ).rejects.toThrow("변경");
    expect(await readFile(path)).toEqual(f.bytes);
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue(decoded);
    return Buffer.from("frozen");
  };
  await expect(getRedactionWorkspacePreview(f.request, first)).resolves.toBe(
    decoded.toDataURL(),
  );
  expect(second).not.toHaveBeenCalled();
  await expect(getRedactionWorkspacePreview(f.request, second)).rejects.toThrow(
    "변경",
  );
});

it("isolates pending decodes across sessions and permits retry after a failure", async () => {
  const f = await fixture();
  const other = await reopen(f);
  const accepted = Buffer.from("decoded");
  vi.mocked(nativeImage.createFromBuffer).mockImplementation((input) =>
    input.equals(accepted) ? decoded : empty,
  );
  const decode = vi
    .fn(async () => accepted)
    .mockRejectedValueOnce(new Error("decode interrupted"));
  const first = async () => {
    await expect(getRedactionWorkspacePreview(other, decode)).rejects.toThrow(
      "decode interrupted",
    );
    expect(await getRedactionWorkspacePreview(other, decode)).toBe(
      decoded.toDataURL(),
    );
    await closeRedactionWorkspace(f.request.sessionId);
    return accepted;
  };
  await expect(getRedactionWorkspacePreview(f.request, first)).rejects.toThrow(
    "closed",
  );
  expect(await getRedactionWorkspacePreview(other, decode)).toBe(
    decoded.toDataURL(),
  );
  expect(decode).toHaveBeenCalledTimes(2);
});

it("survives quick reopen and concurrent owners, then releases only idle previews", async () => {
  const f = await fixture();
  const load = vi.mocked(nativeImage.createFromBuffer).mockReturnValue(decoded);
  const decode = vi.fn(async () => null);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await getRedactionWorkspacePreview(f.request, decode);
    await closeRedactionWorkspace(f.request.sessionId);
    vi.advanceTimersByTime(4_999);
    const owner = await reopen(f),
      peer = await reopen(f);
    await getRedactionWorkspacePreview(owner, decode);
    await getRedactionWorkspacePreview(peer, decode);
    await closeRedactionWorkspace(owner.sessionId);
    vi.advanceTimersByTime(5_000);
    await getRedactionWorkspacePreview(peer, decode);
    expect(load).toHaveBeenCalledOnce();
    await closeRedactionWorkspace(peer.sessionId);
    vi.advanceTimersByTime(5_000);
    await getRedactionWorkspacePreview(await reopen(f), decode);
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("does not let an old overview hide changed dimensions on a reopened page", async () => {
  const f = await fixture();
  vi.mocked(nativeImage.createFromBuffer).mockReturnValue(decoded);
  const decode = vi.fn(async () => null);
  await getRedactionWorkspacePreview(f.request, decode);
  const changed = await reopen(f, { ...f.page, height: f.page.height + 1 });
  await expect(getRedactionWorkspacePreview(changed, decode)).rejects.toThrow(
    "크기",
  );
});

it("delivers an opaque neutral preview without reusing source bytes or flattening screen tones", async () => {
  const image = new PNG({ width: 20, height: 20 });
  for (let p = 0; p < image.data.length; p += 4) {
    const value = (p / 4) % 256;
    image.data.set([value, value, value, 255], p);
  }
  const f = await fixture(PNG.sync.write(image));
  vi.mocked(nativeImage.createFromBuffer, { partial: true }).mockImplementation(
    (bytes) => {
      const page = imageNativeBoundary.createFromBuffer(bytes);
      return {
        isEmpty: () => page.isEmpty(),
        getSize: () => page.getSize(),
        getScaleFactors: () => [1],
        toBitmap: () => page.toBitmap(),
        crop: (rect) =>
          ({ toPNG: () => page.crop(rect).toPNG() }) as Electron.NativeImage,
        toDataURL: () => page.toDataURL(),
      };
    },
  );
  const url = await getRedactionWorkspacePreview(f.request, async () => null);
  const preview = Buffer.from(url.split(",")[1], "base64");
  expect(preview[25]).toBe(0);
  expect(PNG.sync.read(preview).data.equals(image.data)).toBe(true);
  expect((await readFile(f.path)).equals(f.bytes)).toBe(true);
});
