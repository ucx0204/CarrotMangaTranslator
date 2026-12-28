import type { Debugger } from "electron";
import type { PageExportRasterSize } from "../shared/pageExportLimits";
import { throwIfAborted, withTimeout } from "./pageExportLifecycle";
import { decodeBoundedPageExportScreenshot } from "./pageExportRasterSafety";

type Layer = PageExportRasterSize & {
  drawsContent: boolean;
  layerId: string;
  parentLayerId: string;
  offsetX: number;
  offsetY: number;
  transform?: number[];
};
type PaintOp = { method: string; params?: { paint?: { color?: string } } };
const PNG_PREFIX = "data:image/png;base64,";
const LAYER_TIMEOUT_MS = 1_000;

// The guide consists of one black fill and its transparent outline. Reject
// split, transformed or decorated layers instead of silently losing glyphs.
function maskPair(layers: Layer[], size: PageExportRasterSize) {
  const pair = layers.filter(
    (l) => l.drawsContent && l.width === size.width && l.height === size.height,
  );
  if (
    pair.length !== 2 ||
    pair[0].layerId === pair[1].layerId ||
    pair[0].parentLayerId !== pair[1].parentLayerId ||
    pair.some((l) => l.transform || l.offsetX !== 0 || l.offsetY !== 0) ||
    layers.some((l) =>
      pair.some((parent) => parent.layerId === l.parentLayerId),
    )
  )
    return [];
  return pair;
}

function hasBlackText(commands: PaintOp[]) {
  const colors = new Set<string | undefined>();
  for (const op of commands) {
    const color = op.params?.paint?.color;
    if (op.method === "drawTextBlob") colors.add(color);
    else if (op.method === "drawPaint" && color === "#00000000") continue;
    else if (op.method.startsWith("draw"))
      throw new Error("Unexpected mask paint");
  }
  if (colors.size === 1 && colors.has("#FF000000")) return true;
  if (colors.size === 1 && colors.has("#00000000")) return false;
  throw new Error("Unexpected text mask color");
}

async function replayTextLayer(
  send: Debugger["sendCommand"],
  layerId: string,
  expected: PageExportRasterSize,
  pageName: string,
) {
  const { snapshotId } = await send("makeSnapshot", { layerId });
  try {
    const { commandLog } = await send("snapshotCommandLog", { snapshotId });
    if (!hasBlackText(commandLog)) return;
    const { dataURL } = await send("replaySnapshot", { snapshotId });
    if (!dataURL.startsWith(PNG_PREFIX))
      throw new Error("Invalid mask snapshot");
    return decodeBoundedPageExportScreenshot(
      dataURL.slice(PNG_PREFIX.length),
      expected,
      pageName,
    );
  } finally {
    await send("releaseSnapshot", { snapshotId });
  }
}

/** Replay Chromium's own text paint before the compositor chooses a GPU glyph raster.
 * Unsupported CDP versions retain the normal transparent screenshot path. */
export async function captureLetteringMask(
  api: Debugger,
  expected: PageExportRasterSize,
  pageName: string,
  setTransparent: () => Promise<unknown>,
  signal?: AbortSignal,
) {
  const wait = <T>(action: Promise<T>) =>
    withTimeout(action, LAYER_TIMEOUT_MS, "Text layer capture timeout", signal);
  const send: Debugger["sendCommand"] = async (method, args) =>
    wait(api.sendCommand("LayerTree." + method, args));
  let accept: (layers: Layer[]) => void;
  const ready = new Promise<Layer[]>((resolve) => {
    accept = resolve;
  });
  const receive = (
    _event: unknown,
    method: string,
    params: { layers?: Layer[] },
  ) => {
    if (method === "LayerTree.layerTreeDidChange" && params?.layers)
      accept(params.layers);
  };
  // Subscribe before the transparent background change triggers a new frame.
  api.on("message", receive);
  try {
    const enabled = await send("enable").then(
      () => true,
      () => false,
    );
    throwIfAborted(signal);
    await setTransparent();
    if (!enabled) return;
    try {
      const masks = [];
      for (const { layerId } of maskPair(await wait(ready), expected)) {
        masks.push(await replayTextLayer(send, layerId, expected, pageName));
      }
      const painted = masks.filter(Boolean);
      return painted.length === 1 ? painted[0] : undefined;
    } catch (_error) {
      throwIfAborted(signal);
      return undefined;
    }
  } finally {
    api.off("message", receive);
    try {
      await send("disable");
    } catch (_error) {
      // Older or detached debuggers can reject the entire LayerTree domain.
      throwIfAborted(signal);
    }
  }
}
