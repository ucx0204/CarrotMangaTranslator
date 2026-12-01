// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  appendRetouchStrokePoint,
  beginRetouchShape,
  beginRetouchStroke,
  clearRetouchLiveOverlay,
  finishRetouchStroke,
  queueRetouchCursor,
  replaceRetouchStrokePreview,
  updateRetouchShape,
} from "../src/renderer/src/lib/retouchLiveOverlay";
import type { RetouchCanvasContext } from "../src/renderer/src/lib/retouchCanvasContext";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("retouch live overlay", () => {
  it("finishes the sampled endpoint after the last animation frame consumed its points", () => {
    const frames = installAnimationFrameController();
    const context = makeCanvasContext();
    const putImageData =
      vi.fn<(image: ImageData, x: number, y: number) => void>();
    const scratch: Partial<CanvasRenderingContext2D> = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      putImageData,
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      scratch as CanvasRenderingContext2D,
    );
    vi.stubGlobal(
      "ImageData",
      class {
        data: Uint8ClampedArray;
        constructor(width: number, height: number) {
          this.data = new Uint8ClampedArray(width * height * 4);
        }
      },
    );
    const { stage } = makeStage(context);
    const source = document.createElement("img");
    Object.defineProperty(source, "naturalWidth", { value: 1000 });
    const geometry = {
      imageWidth: 1000,
      imageHeight: 1000,
      displayWidth: 100,
      displayHeight: 100,
    };
    beginRetouchStroke(stage, { x: 100, y: 100 }, geometry, {
      color: "#ffffff",
      mode: "clone",
      radiusPx: 20,
      sourceImage: source,
      sampled: {
        source: "current",
        offset: { x: 0, y: 0 },
        hardness: 1,
        opacity: 1,
      },
    });
    appendRetouchStrokePoint(stage, { x: 101, y: 100 }, geometry);
    frames.flush();
    const alpha = putImageData.mock.calls[0][0];
    expect(alpha.data[(100 * 256 + 121) * 4 + 3]).toBe(0);
    finishRetouchStroke(stage, Infinity);
    for (let i = 0; frames.count() && i < 100; i++) frames.flush();
    expect(frames.count()).toBe(0);
    expect(alpha.data[(100 * 256 + 121) * 4 + 3]).toBe(255);
    expect(putImageData).toHaveBeenCalledTimes(2);
    // A coalesced jump must continue on later frames instead of monopolizing
    // the pointer-up task. Use a deterministic clock, keeping the real raster.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 5));
    beginRetouchStroke(stage, { x: 100, y: 100 }, geometry, {
      color: "#ffffff",
      mode: "clone",
      radiusPx: 20,
      sourceImage: source,
      sampled: {
        source: "current",
        offset: { x: 0, y: 0 },
        hardness: 1,
        opacity: 1,
      },
    });
    appendRetouchStrokePoint(stage, { x: 180, y: 100 }, geometry);
    finishRetouchStroke(stage, Infinity);
    expect(frames.count()).toBe(1);
    let count = 0;
    while (frames.count() && count++ < 100) frames.flush();
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThan(100);
    expect(
      putImageData.mock.calls.at(-1)?.[0].data[(100 * 256 + 200) * 4 + 3],
    ).toBe(255);
    clearRetouchLiveOverlay(stage);
  });
  it("publishes cursor and incremental brush drawing at most once per frame", () => {
    const frames = installAnimationFrameController();
    const context = makeCanvasContext();
    const { canvas, cursor, stage } = makeStage(context);
    const geometry = {
      displayHeight: 100,
      displayWidth: 100,
      imageHeight: 1000,
      imageWidth: 1000,
    };

    beginRetouchStroke(stage, { x: 10, y: 10 }, geometry, {
      color: "#ffffff",
      mode: "brush",
      radiusPx: 20,
    });
    for (let index = 1; index <= 50; index += 1) {
      const point = { x: (index + 1) * 10, y: (index + 1) * 10 };
      appendRetouchStrokePoint(stage, point, geometry);
      queueRetouchCursor(stage, point, geometry, 20);
    }

    expect(frames.count()).toBe(1);
    expect(context.stroke).not.toHaveBeenCalled();

    frames.flush();

    expect(frames.count()).toBe(0);
    expect(canvas.hidden).toBe(false);
    expect(context.fill).toHaveBeenCalledTimes(1);
    expect(context.stroke).toHaveBeenCalledTimes(50);
    expect(cursor.style.transform).toContain("translate3d(51px, 51px, 0px)");
    clearRetouchLiveOverlay(stage);
  });

  it("redraws the latest filled rectangle or ellipse once per frame", () => {
    const frames = installAnimationFrameController();
    const context = makeCanvasContext();
    const { canvas, stage } = makeStage(context);
    stage.style.setProperty("--accent", "#b85c42");
    const geometry = {
      displayHeight: 100,
      displayWidth: 100,
      imageHeight: 1000,
      imageWidth: 1000,
    };

    beginRetouchShape(stage, { x: 100, y: 200 }, geometry, {
      color: "#ffffff",
      kind: "rectangle",
      mode: "paint",
    });
    updateRetouchShape(stage, { x: 700, y: 800 }, geometry);
    updateRetouchShape(stage, { x: 800, y: 900 }, geometry);

    expect(frames.count()).toBe(1);
    expect(context.fillRect).not.toHaveBeenCalled();

    frames.flush();

    expect(canvas.hidden).toBe(false);
    expect(context.fillRect).toHaveBeenCalledOnce();
    expect(context.fillRect).toHaveBeenLastCalledWith(10, 20, 70, 70);
    expect(context.fillStyle).toBe("#b85c42");
    expect(context.globalAlpha).toBe(0.25);
    expect(context.stroke).not.toHaveBeenCalled();

    beginRetouchShape(stage, { x: 900, y: 800 }, geometry, {
      color: "#ffcc00",
      kind: "ellipse",
      mode: "paint",
    });
    updateRetouchShape(stage, { x: 100, y: 200 }, geometry);
    frames.flush();

    expect(context.ellipse).toHaveBeenCalledOnce();
    expect(context.ellipse).toHaveBeenLastCalledWith(
      50,
      50,
      40,
      30,
      0,
      0,
      Math.PI * 2,
    );
    expect(context.fillStyle).toBe("#b85c42");
    expect(context.globalAlpha).toBe(0.25);
    expect(context.stroke).not.toHaveBeenCalled();
    clearRetouchLiveOverlay(stage);
  });

  it("previews rectangle restore with a distinct dashed boundary", () => {
    const frames = installAnimationFrameController();
    const context = makeCanvasContext();
    const { stage } = makeStage(context);
    const geometry = {
      displayHeight: 100,
      displayWidth: 100,
      imageHeight: 1000,
      imageWidth: 1000,
    };

    beginRetouchShape(stage, { x: 100, y: 200 }, geometry, {
      color: "#ffffff",
      kind: "rectangle",
      mode: "restore",
    });
    updateRetouchShape(stage, { x: 700, y: 800 }, geometry);
    frames.flush();

    expect(context.fillRect).toHaveBeenCalledWith(10, 20, 60, 60);
    expect(context.setLineDash).toHaveBeenCalledWith([7, 4]);
    expect(context.stroke).toHaveBeenCalledOnce();
    expect(context.lineTo).toHaveBeenCalledTimes(3);
    clearRetouchLiveOverlay(stage);
  });

  it("replaces a shifted brush preview with only the latest straight line", () => {
    const frames = installAnimationFrameController();
    const context = makeCanvasContext();
    const { stage } = makeStage(context);
    const geometry = {
      displayHeight: 100,
      displayWidth: 100,
      imageHeight: 1000,
      imageWidth: 1000,
    };

    beginRetouchStroke(stage, { x: 100, y: 100 }, geometry, {
      color: "#ffffff",
      mode: "brush",
      radiusPx: 20,
    });
    appendRetouchStrokePoint(stage, { x: 400, y: 300 }, geometry);
    frames.flush();
    context.clearRect.mockClear();
    context.moveTo.mockClear();
    context.lineTo.mockClear();
    context.stroke.mockClear();

    replaceRetouchStrokePreview(
      stage,
      [
        { x: 100, y: 100 },
        { x: 800, y: 900 },
      ],
      geometry,
    );
    replaceRetouchStrokePreview(
      stage,
      [
        { x: 100, y: 100 },
        { x: 700, y: 800 },
      ],
      geometry,
    );

    expect(frames.count()).toBe(1);
    frames.flush();

    expect(context.clearRect).toHaveBeenCalledOnce();
    expect(context.moveTo).toHaveBeenLastCalledWith(10, 10);
    expect(context.lineTo).toHaveBeenLastCalledWith(70, 80);
    expect(context.stroke).toHaveBeenCalledOnce();
    clearRetouchLiveOverlay(stage);
  });
});

function makeStage(context: RetouchCanvasContext & MockContext): {
  canvas: HTMLCanvasElement;
  cursor: HTMLDivElement;
  stage: HTMLDivElement;
} {
  const stage = document.createElement("div");
  const canvas = document.createElement("canvas");
  canvas.dataset.retouchLiveCanvas = "";
  Object.defineProperty(canvas, "getContext", {
    configurable: true,
    value: vi.fn(() => context),
  });
  const cursor = document.createElement("div");
  cursor.dataset.retouchLiveCursor = "";
  stage.append(canvas, cursor);
  document.body.append(stage);
  return { canvas, cursor, stage };
}

type MockContext = {
  arc: Mock<RetouchCanvasContext["arc"]>;
  beginPath: Mock<RetouchCanvasContext["beginPath"]>;
  clearRect: Mock<RetouchCanvasContext["clearRect"]>;
  clip: Mock<RetouchCanvasContext["clip"]>;
  closePath: Mock<RetouchCanvasContext["closePath"]>;
  drawImage: Mock<RetouchCanvasContext["drawImage"]>;
  ellipse: Mock<RetouchCanvasContext["ellipse"]>;
  fill: Mock<RetouchCanvasContext["fill"]>;
  fillRect: Mock<RetouchCanvasContext["fillRect"]>;
  lineTo: Mock<RetouchCanvasContext["lineTo"]>;
  moveTo: Mock<RetouchCanvasContext["moveTo"]>;
  restore: Mock<RetouchCanvasContext["restore"]>;
  save: Mock<RetouchCanvasContext["save"]>;
  setLineDash: Mock<RetouchCanvasContext["setLineDash"]>;
  setTransform: Mock<RetouchCanvasContext["setTransform"]>;
  stroke: Mock<RetouchCanvasContext["stroke"]>;
};

function makeCanvasContext(): RetouchCanvasContext & MockContext {
  return {
    arc: vi.fn<RetouchCanvasContext["arc"]>(),
    beginPath: vi.fn<RetouchCanvasContext["beginPath"]>(),
    clearRect: vi.fn<RetouchCanvasContext["clearRect"]>(),
    clip: vi.fn<RetouchCanvasContext["clip"]>(),
    closePath: vi.fn<RetouchCanvasContext["closePath"]>(),
    drawImage: vi.fn<RetouchCanvasContext["drawImage"]>(),
    ellipse: vi.fn<RetouchCanvasContext["ellipse"]>(),
    fill: vi.fn<RetouchCanvasContext["fill"]>(),
    fillRect: vi.fn<RetouchCanvasContext["fillRect"]>(),
    fillStyle: "#000000",
    globalAlpha: 1,
    lineCap: "butt",
    lineJoin: "miter",
    lineWidth: 1,
    lineTo: vi.fn<RetouchCanvasContext["lineTo"]>(),
    moveTo: vi.fn<RetouchCanvasContext["moveTo"]>(),
    restore: vi.fn<RetouchCanvasContext["restore"]>(),
    save: vi.fn<RetouchCanvasContext["save"]>(),
    setLineDash: vi.fn<RetouchCanvasContext["setLineDash"]>(),
    setTransform: vi.fn<RetouchCanvasContext["setTransform"]>(),
    stroke: vi.fn<RetouchCanvasContext["stroke"]>(),
    strokeStyle: "#000000",
  } satisfies RetouchCanvasContext & MockContext;
}

function installAnimationFrameController(): {
  count: () => number;
  flush: () => void;
} {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    }),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    vi.fn((id: number) => {
      callbacks.delete(id);
    }),
  );
  return {
    count: () => callbacks.size,
    flush: () => {
      const queued = Array.from(callbacks.values());
      callbacks.clear();
      for (const callback of queued) callback(16.67);
    },
  };
}
