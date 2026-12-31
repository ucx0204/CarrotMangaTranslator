import { height, sample, width } from "../workflowPrint.fixture";

type Pattern = "left" | "right" | "single" | "plain" | "noise";

const word = { x: 72, y: 42, w: 56, h: 174 };

function paper(x: number, y: number, pattern: Pattern) {
  if (pattern === "plain") return 255;
  if (pattern === "noise") return 180 + ((x * 31 + y * 13) % 68);
  if (y < 58 && (x === 11 || (x === 15 && pattern !== "single"))) return 165;
  const level = y < 116 ? 205 : 223 + Math.floor((y - 116) / 3);
  return level + (x % 2 ? 5 : -5);
}

// Six isolated strokes approach a vertical contour. Two lines remain
// visible above the white collar. The lower wash gradually lightens.
export function speedLineColumn(pattern: Pattern) {
  const scene = sample(word);
  const { o, b, bitmap, detection, paint } = scene;
  b.sourceText = "ああああああ";
  b.sourceDirection = "vertical";
  b.sourceFontFacePx = 32;
  o.workflowDialogueRunId = "initial";
  o.measureQwenBrush = false;
  o.selectedDialogue = new Set([b.id]);
  delete o.blockIds;
  const logits = new Float32Array(width * height).fill(-10);
  detection.mask = { width, height, logits };
  const px = (x: number) => word.x + (pattern === "right" ? word.w - 1 - x : x);
  for (let y = 0; y < word.h; y++) {
    const row = word.y + y;
    const bar = y < 58 ? 25 : y < 116 ? 14 : 10;
    const bank = y < 58 ? 16 : bar - 4;
    for (let x = 2; x <= bank; x++)
      paint(px(x), row, 1, 1, paper(x, y, pattern));
    if (y >= 58 && y % 2 && pattern !== "plain")
      paint(px(bar - 3), row, 1, 1, 247);
    paint(px(1), row, 1, 1, 22);
    if (y % 29 < 3 || y % 29 > 24) continue;
    for (let x = bar; x < bar + 5; x++) {
      paint(px(x), row, 1, 1, 12);
      logits[row * width + px(x)] = 10;
    }
  }
  const field = {
    o,
    em: 32,
    bounds: { x: 0, y: 0, w: width, h: height },
    word,
    gray: Uint8Array.from(logits, (_, i) => bitmap[i * 4]),
    mark: Uint8Array.from(logits, (v) => Number(v > 0)),
  };
  return { ...scene, field, px, py: (y: number) => word.y + y };
}
