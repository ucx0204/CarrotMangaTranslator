import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { PNG } from "pngjs";
import { afterEach, expect, it, vi } from "vitest";
import { captureExportPageImage } from "../src/main/pageExportCapture";

const size = { width: 64, height: 32 };
const template = {
  format: "png",
  resolutionMode: "original",
  letteringMask: true,
} as const;
const change = "LayerTree.layerTreeDidChange";
const background = "Emulation.setDefaultBackgroundColorOverride";
const paint = (color: string, method = "drawTextBlob") => ({
  method,
  params: { paint: { color } },
});
const outline = {
  ...size,
  drawsContent: true,
  offsetX: 0,
  offsetY: 0,
  layerId: "outline",
  parentLayerId: "root",
};
const fill = { ...outline, layerId: "fill" };
const pair = [outline, fill];

function image(opacity: number, width = size.width) {
  const png = new PNG({ ...size, width });
  png.data[3] = opacity;
  return PNG.sync.write(png);
}

function browser(alpha = 128) {
  const controller = new AbortController();
  const events = new EventEmitter();
  const methods: string[] = [];
  const snapshots: string[] = [];
  const screenshot = image(41);
  const mask = image(alpha);
  const settings = {
    layers: pair as unknown[] | null,
    failAt: "",
    pauseAt: "",
    url: "data:image/png;base64," + mask.toString("base64"),
    fill: [paint("#FF000000")],
    outline: [paint("#00000000")],
  };
  const sendCommand = vi.fn(
    async (method: string, args?: Record<string, string>) => {
      methods.push(method);
      if (method === settings.failAt) throw new Error("denied");
      if (method === settings.pauseAt) return new Promise(() => {});
      if (method === background && args && settings.layers) {
        events.emit("message", {}, "Page.loadEventFired", {});
        events.emit("message", {}, change, {});
        events.emit("message", {}, change, { layers: settings.layers });
      }
      if (method === "LayerTree.makeSnapshot")
        return { snapshotId: args?.layerId };
      if (method === "LayerTree.snapshotCommandLog")
        return {
          commandLog:
            args?.snapshotId === "fill" ? settings.fill : settings.outline,
        };
      if (method === "LayerTree.replaySnapshot")
        return { dataURL: settings.url };
      if (method === "LayerTree.releaseSnapshot" && args)
        snapshots.push(args.snapshotId);
      if (method === "Page.captureScreenshot")
        return { data: screenshot.toString("base64") };
      return {};
    },
  );
  const api: BrowserWindow["webContents"]["debugger"] = Object.assign(events, {
    sendCommand,
    attach: vi.fn(),
    detach: vi.fn(),
    isAttached: () => true,
  });
  const webContents = { debugger: api } as BrowserWindow["webContents"];
  const win = { webContents } as BrowserWindow;
  const capture = (guide = true, transparent = true) =>
    captureExportPageImage(
      win,
      size,
      "test",
      guide ? template : { format: "png" },
      transparent,
      {
        temporaryDirectory: "",
        signal: controller.signal,
      },
    );
  return {
    controller,
    mask,
    screenshot,
    capture,
    settings,
    events,
    methods,
    snapshots,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("replays only the verified black text, preserving alpha and releasing both snapshots", async () => {
  const b = browser();
  b.settings.layers = [{ ...size, drawsContent: false }, fill, outline];
  b.settings.fill.push(
    paint("#00000000", "drawPaint"),
    paint("", "save"),
    paint("", "concat44"),
    paint("", "restore"),
  );
  await expect(b.capture()).resolves.toEqual(b.mask);
  expect(b.snapshots).toEqual(["fill", "outline"]);
  expect(b.methods).not.toContain("Page.captureScreenshot");
  expect(b.methods.slice(-2)).toEqual(["LayerTree.disable", background]);
  expect(b.events.listenerCount("message")).toBe(0);
});

it.each([
  [true, false],
  [false, false],
  [false, true],
])(
  "leaves normal page and PSD captures on the screenshot path, mask %s transparent %s",
  async (guide, transparent) => {
    const b = browser();
    await expect(b.capture(guide, transparent)).resolves.toEqual(b.screenshot);
    expect(b.methods).toEqual(
      transparent
        ? [background, "Page.captureScreenshot", background]
        : ["Page.captureScreenshot"],
    );
  },
);

it.each([
  [fill],
  [fill, fill],
  [outline, fill, { ...fill, layerId: "extra" }],
  [outline, { ...fill, offsetX: 3 }],
  [outline, { ...fill, offsetY: 3 }],
  [outline, { ...fill, transform: [0, 1, -1, 0, 0, 0] }],
  [outline, { ...fill, parentLayerId: "outline" }],
  [
    outline,
    fill,
    { ...fill, layerId: "nested", parentLayerId: "fill", width: 12 },
  ],
])(
  "keeps the full screenshot when the layer geometry is ambiguous %#",
  async (...layers) => {
    const b = browser();
    b.settings.layers = layers;
    await expect(b.capture()).resolves.toEqual(b.screenshot);
    expect(b.snapshots).toEqual([]);
    expect(b.events.listenerCount("message")).toBe(0);
  },
);

it.each([
  "enable",
  "makeSnapshot",
  "snapshotCommandLog",
  "replaySnapshot",
  "releaseSnapshot",
])("falls back when the debugger refuses %s", async (command) => {
  const b = browser();
  b.settings.failAt = "LayerTree." + command;
  await expect(b.capture()).resolves.toEqual(b.screenshot);
  expect(b.events.listenerCount("message")).toBe(0);
  expect(b.methods.at(-1)).toBe(background);
});

it.each([
  { fill: [paint("#FF123456")] },
  { fill: [paint("#FF000000", "drawImage")] },
  { outline: [paint("#FF000000")] },
  { fill: [paint("#00000000")] },
  { url: "file:///local" },
  { url: "data:image/png;base64,invalid" },
  { url: "data:image/png;base64," + image(1, 12).toString("base64") },
])("rejects ambiguous paint or malformed replay %#", async (value) => {
  const b = browser();
  Object.assign(b.settings, value);
  await expect(b.capture()).resolves.toEqual(b.screenshot);
  expect(b.snapshots).toContain("fill");
});

it("keeps the original background setup failure and unsubscribes", async () => {
  const b = browser();
  b.settings.failAt = background;
  await expect(b.capture()).rejects.toThrow("denied");
  expect(b.methods).not.toContain("Page.captureScreenshot");
  expect(b.events.listenerCount("message")).toBe(0);
});

it("allows disposal when LayerTree is no longer supported", async () => {
  const b = browser();
  b.settings.failAt = "LayerTree.disable";
  await expect(b.capture()).resolves.toEqual(b.mask);
  expect(b.events.listenerCount("message")).toBe(0);
});

it.each(["event", "LayerTree.replaySnapshot"])(
  "falls back after a bounded wait for %s",
  async (phase) => {
    vi.useFakeTimers();
    const b = browser();
    if (phase === "event") b.settings.layers = null;
    else b.settings.pauseAt = phase;
    const done = b.capture();
    await vi.advanceTimersByTimeAsync(1500);
    await expect(done).resolves.toEqual(b.screenshot);
    expect(b.events.listenerCount("message")).toBe(0);
  },
);

it("does not substitute a screenshot on abort, even with a concurrent capture", async () => {
  const first = browser(),
    second = browser(199);
  first.settings.pauseAt = "LayerTree.replaySnapshot";
  const pending = first.capture();
  await expect(second.capture()).resolves.toEqual(second.mask);
  await vi.waitFor(() =>
    expect(first.methods).toContain("LayerTree.replaySnapshot"),
  );
  first.controller.abort(new Error("closed"));
  await expect(pending).rejects.toThrow("closed");
  expect(first.methods).not.toContain("Page.captureScreenshot");
  expect(first.snapshots).toContain("fill");
  expect(first.events.listenerCount("message")).toBe(0);
  expect(second.events.listenerCount("message")).toBe(0);
});
