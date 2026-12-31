import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { completeCaptionReading } from "../src/main/inpainting/supplementaryCaptionReading";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import { projectWindowMask } from "../src/main/inpainting/bubbleLayoutConstraintMask";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";

// Detector cuts the last cell. One truncated stem, one registered short stroke
// and one lower curve on white paper in the same vertical column.
export function scene(
  direction: "horizontal" | "vertical" = "horizontal",
  x = 132,
) {
  const word = { x: 110, y: 88, w: 100, h: 114 },
    f = paperScene(word, 24);
  const { b, bitmap, page, paint, detect, selection, width, height } = f;
  b.sourceDirection = direction;
  b.sourceText = "時間はずいぶんかかった";
  b.translatedText = "시간이 꽤 걸렸다";
  const frame = expandRect(word, width, height, 16);
  const mask = plane(frame, 0),
    composite = plane(frame, 0),
    allowed = plane(frame);
  const pos = (dx: number, dy: number) =>
    (186 + dy - frame.y) * frame.w + x + dx - frame.x;
  function line(
    dx: number,
    dy: number,
    w: number,
    h: number,
    seen = h,
    write = seen,
    g = 21,
  ) {
    paint(x + dx, 186 + dy, w, h, g);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const index = pos(dx + i, dy + j);
        if (j < seen) mask.data[index] = 1;
        if (j < write) composite.data[index] = 1;
      }
  }
  for (const y of [-54, -27]) {
    line(4, y, 2, 21);
    line(0, y + 7, 17, 2);
  }
  line(3, 0, 2, 24, 8, 17);
  line(0, 4, 13, 2);
  line(13, 8, 11, 2, 1, 2);
  line(10, 16, 2, 8, 0);
  line(10, 22, 15, 2, 0);
  line(27, 18, 2, 3, 0);
  detect("text", word);
  const plan: FluxPlan = {
    constraint: allowed,
    featherPx: 16,
    modelMask: mask,
    compositeMask: composite,
    speechBubble: false,
    usesTypographySegmentation: true,
  };
  const o: Parameters<typeof completeCaptionReading>[0] = {
    ...selection,
    workflowDialogueRunId: received(page),
    blockIds: [b.id],
  };
  const run = () => completeCaptionReading(o, b, plan);
  const result = () => projectWindowMask(plan.compositeMask, frame);
  const sample = (dx: number, dy: number) => 4 * ((186 + dy) * width + x + dx);
  return {
    plan,
    o,
    b,
    bitmap,
    paint,
    pos,
    allowed,
    line,
    sample,
    word,
    detection: f.segmentation.detections[0],
    detect,
    run,
    mask,
    composite,
    result,
  };
}
