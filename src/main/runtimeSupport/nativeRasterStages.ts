import { lineStages } from "./nativeReadingLayoutStages";
import { pageContextStages } from "./nativePageContextStages";
import { repairChecksStages } from "./nativeRepairChecksStages";
import { inkSurfaceStages } from "./nativeInkSurfaceStages";
import { balloonLayoutStages } from "./nativeBalloonLayoutStages";
import { paperEdgesStages } from "./nativePaperEdgesStages";
import { inkRenderStages } from "./nativeInkRenderStages";
import { pageExchangeStages } from "./nativePageExchangeStages";
import { editingStages } from "./nativeEditingStages";
import { pageStages } from "./nativePageStages";
type Ffi = typeof import("koffi", { with: { "resolution-mode": "import" } });
type Library = ReturnType<Ffi["load"]>;

const views = {
  uint8_t: Uint8Array,
  uint32_t: Uint32Array,
  float: Float32Array,
  double: Float64Array,
  int32_t: Int32Array,
  uint16_t: Uint16Array,
} as const;
type Plane = {
  uint8_t: Uint8Array;
  uint32_t: Uint32Array;
  float: Float32Array;
  double: Float64Array;
  int32_t: Int32Array;
  uint16_t: Uint16Array;
};
type Kind = keyof Plane;
const signatures = {
  detectPrint: ["uint8_t", "double", "uint8_t", "uint32_t"],
  displayInk: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  outlineInk: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  printTone: ["uint8_t", "uint32_t", "float"],
  smoothTone: ["float", "double", "float"],
  measureGlow: ["uint8_t", "float", "uint8_t", "uint8_t"],
  crossingMargin: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  publisherGlow: ["uint8_t", "uint8_t", "float", "float", "double", "uint8_t"],

  brushRim: ["uint8_t", "uint8_t", "uint8_t"],

  gradientInk: ["uint8_t", "uint32_t", "uint8_t", "uint8_t", "uint8_t"],
  paperRinging: ["uint8_t", "uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  pastePaper: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  clipPaper: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint8_t",
    "uint8_t",
  ],

  drawMask: ["double", "uint8_t"],
  retouch: ["double", "uint8_t", "uint8_t", "uint8_t"],

  sampleTile: ["uint8_t", "uint8_t", "float", "double", "int32_t", "float"],
  sampleBlend: [
    "uint8_t",
    "uint8_t",
    "int32_t",
    "float",
    "float",
    "int32_t",
    "uint8_t",
  ],
  sampleApply: ["int32_t", "uint8_t", "uint8_t"],
  sampleChanged: ["int32_t", "uint8_t", "uint8_t", "uint8_t"],
  sampleDifference: ["uint8_t", "uint8_t", "int32_t", "uint8_t"],

  fontSamples: ["uint8_t", "uint32_t", "double", "float"],

  captionEnvelope: ["uint8_t", "uint8_t", "uint8_t", "uint8_t"],
  whitePrint: ["uint8_t", "uint8_t", "uint8_t"],

  colourHalo: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  layeredTitle: ["uint8_t", "uint32_t", "uint8_t"],

  screenOffsets: ["uint8_t", "uint8_t", "uint32_t", "double", "double"],
  toneOffsets: ["float", "uint8_t", "uint32_t", "double", "double"],
  screenPitch: ["uint8_t", "uint8_t", "uint32_t", "double"],

  measureLattice: ["uint8_t", "uint8_t", "uint8_t", "uint8_t", "uint32_t"],
  restoreLattice: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint8_t",
  ],
  screenRule: ["uint8_t", "uint8_t", "uint8_t", "double"],

  balloonDash: ["uint8_t", "uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  diamondPlate: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint8_t",
    "uint8_t",
    "double",
  ],

  plateBacking: ["uint8_t", "uint32_t", "double", "uint8_t", "uint8_t"],

  duotone: ["uint8_t", "uint32_t", "uint8_t"],
  paperLettering: ["uint8_t", "uint32_t", "uint8_t", "uint8_t"],
  finishLetters: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  artworkKind: ["uint8_t", "uint8_t", "uint32_t"],
  displayWash: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  artworkWeights: ["uint8_t", "uint8_t", "float"],
  artworkBlend: ["uint8_t", "float", "uint8_t"],
  artworkFeather: ["uint8_t", "uint8_t", "float", "uint8_t"],

  coverPlate: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  coverContours: ["uint8_t", "uint8_t", "uint32_t"],
  magazineLine: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  editionInk: ["uint8_t", "uint8_t", "uint32_t"],
  plateEnvelope: ["uint8_t", "double", "uint8_t"],
  brushComposite: ["uint8_t", "float", "uint8_t"],
  titleRows: ["uint8_t", "float", "uint8_t"],

  neutralCrop: ["uint8_t", "uint32_t", "uint8_t"],
  paperShadow: ["uint8_t", "uint8_t", "uint32_t"],
  lostPaperInk: ["uint8_t", "uint8_t", "uint8_t", "uint32_t"],

  letterBorder: ["uint8_t", "uint8_t"],
  letterAlpha: ["uint8_t", "uint8_t"],
  letterBounds: ["uint8_t", "double", "uint32_t"],
  letterMatte: ["uint8_t", "uint8_t", "uint8_t"],
  separateLetters: ["uint8_t", "uint8_t", "uint8_t", "uint8_t"],

  letterStyle: ["uint8_t", "double", "double"],

  letterCoverage: ["uint8_t", "uint8_t", "uint8_t"],
  letterHoles: ["uint8_t", "double"],
  soundLabels: ["uint8_t", "uint32_t", "uint32_t", "uint32_t"],

  joinedLetters: ["uint8_t", "uint8_t", "uint32_t"],
  printDetail: ["uint8_t", "uint8_t"],
  soundOrientation: ["uint8_t", "uint8_t"],
  soundReflect: ["uint8_t", "uint8_t", "uint8_t"],

  letterEdges: ["uint8_t", "uint8_t", "double", "double"],

  strokeWidthBins: ["uint8_t", "uint32_t"],
  strokeWidths: ["uint8_t", "double"],
  strokeCounts: ["uint8_t", "double", "uint32_t"],
  strokeStrengthen: ["uint16_t", "double", "uint8_t"],
  strokePress: ["uint8_t", "double", "uint8_t"],
  strokeFit: ["uint8_t", "uint8_t", "double", "uint8_t", "double"],

  setLetterAlpha: ["uint8_t", "uint8_t"],

  printDistances: ["uint8_t", "uint8_t"],
  printAttenuation: ["uint8_t", "uint8_t", "uint32_t"],

  jpegSelect: ["double", "double", "uint8_t", "uint8_t"],
  jpegRecover: ["double", "double", "uint8_t", "double", "double", "double"],

  columnInk: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  layeredInk: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  windowCrop: ["uint8_t", "uint32_t", "uint8_t"],
  windowIntersection: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  windowUnion: ["uint8_t", "uint8_t", "uint32_t", "uint8_t", "uint32_t"],
  windowSpans: ["uint32_t", "double", "double", "uint8_t"],

  croppedMasks: ["uint8_t", "uint32_t", "uint32_t", "uint8_t"],

  bubbleGutter: ["double", "uint8_t", "uint8_t"],
  largestBubble: ["uint8_t", "uint8_t"],
  bubbleExtents: ["uint8_t", "uint32_t"],

  textMask: ["float", "double", "uint8_t", "double"],
  tailOverlap: ["uint8_t", "uint8_t", "double", "uint32_t"],
  retainSide: ["uint8_t", "uint32_t", "uint8_t"],

  balloonMark: ["uint8_t", "uint32_t"],

  paperStop: ["uint8_t", "uint8_t", "uint32_t", "uint32_t", "uint8_t"],
  restoreMark: ["uint8_t", "uint8_t", "uint32_t", "uint8_t", "uint8_t"],

  marginPrint: ["uint8_t", "uint8_t", "uint8_t", "double", "uint8_t"],
  normalizedInk: ["uint8_t", "float"],

  captionStrips: ["uint8_t", "uint8_t", "uint32_t", "uint8_t", "uint8_t"],
  captionRings: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  captionColumn: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  sharedBalloon: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  peerTips: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  extendPrint: ["uint8_t", "uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  isolatedType: ["uint8_t", "uint8_t", "uint8_t", "float", "uint32_t"],

  framedScreen: ["uint8_t", "uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  ruledGutter: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  captionBand: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint8_t",
    "uint32_t",
  ],
  publisherRibbon: ["uint8_t", "uint32_t", "uint8_t"],
  subtitleRules: ["uint8_t", "uint8_t", "uint8_t"],

  refineCaption: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint8_t",
  ],

  paperMono: ["uint8_t", "uint8_t", "uint8_t", "uint8_t", "uint32_t"],
  paperSurround: ["uint8_t", "uint32_t"],
  paperCells: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint32_t",
  ],
  opaqueMask: ["uint8_t", "uint8_t", "uint32_t"],

  screenAverage: ["uint32_t", "float", "float"],
  screenDensity: [
    "uint8_t",
    "uint8_t",
    "float",
    "float",
    "double",
    "float",
    "float",
  ],
  screenPredict: ["float", "double", "uint8_t"],

  dotMargins: ["uint8_t", "uint8_t", "uint32_t"],
  dotRestore: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "float",
    "uint32_t",
    "double",
    "uint8_t",
    "uint8_t",
  ],

  inkField: ["double", "double", "uint8_t"],

  printFinish: [
    "uint8_t",
    "uint32_t",
    "double",
    "uint32_t",
    "uint8_t",
    "uint16_t",
  ],

  printHarmonics: ["double", "double", "double", "double"],
  printProjections: ["uint8_t", "uint8_t", "uint8_t", "uint8_t", "double"],
  generatedScreen: ["uint8_t", "uint8_t"],

  printBands: [
    "uint8_t",
    "uint8_t",
    "uint16_t",
    "uint32_t",
    "double",
    "double",
  ],
  screenMoments: ["uint16_t", "double"],
  printLattice: ["uint8_t", "uint8_t", "double", "uint8_t"],
  printPose: ["uint8_t", "uint8_t", "uint16_t"],

  clearedPoints: ["uint8_t", "uint8_t", "uint32_t", "double", "double"],
  shadowLetters: ["uint8_t"],
  soundDivider: ["uint8_t", "uint8_t", "uint32_t", "double"],
  soundLanes: ["uint8_t", "uint8_t", "uint32_t", "double"],
  soundShift: ["double", "double", "uint8_t"],

  soundEvidence: ["uint8_t", "uint8_t", "uint8_t", "uint32_t"],
  soundSelect: ["uint8_t", "uint8_t", "uint8_t", "uint32_t"],
  soundPreserve: ["uint8_t", "uint8_t", "uint8_t"],

  dryGrain: ["uint8_t", "float"],
  grainPrint: ["uint8_t", "uint8_t", "uint32_t", "float", "uint8_t"],

  nibDirections: ["uint8_t", "uint8_t", "uint32_t", "double"],
  nibOutline: ["uint8_t", "uint32_t", "double"],

  knownPaper: ["uint8_t", "uint8_t", "uint8_t"],
  restorePaperTone: ["uint8_t", "uint8_t", "uint8_t", "uint8_t", "uint8_t"],

  ownedPaper: ["uint8_t", "uint8_t", "uint8_t", "uint8_t"],
  patchPaper: ["uint8_t", "uint8_t", "uint8_t"],

  edgeRim: ["uint8_t", "uint8_t", "uint8_t", "uint8_t", "uint32_t", "int32_t"],
  edgeQuality: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "int32_t",
    "double",
    "uint32_t",
  ],
  edgeChannels: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "int32_t",
    "int32_t",
    "double",
    "float",
  ],
  edgeMix: ["uint8_t", "uint8_t", "int32_t", "float", "uint32_t", "uint8_t"],

  haloChannels: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "int32_t",
    "uint32_t",
    "float",
  ],
  haloSeam: ["uint8_t", "uint8_t", "uint8_t", "int32_t", "uint32_t"],
  haloBlend: ["uint8_t", "int32_t", "float", "float", "uint32_t", "uint8_t"],

  softenTint: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  solidStock: ["uint8_t", "uint8_t"],
  paperCalibration: ["uint8_t", "uint8_t", "uint8_t", "int32_t", "uint8_t"],
  paperPaint: ["uint8_t", "uint8_t", "int32_t", "uint8_t"],

  fluxProtect: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  uniformScreen: ["uint8_t", "uint32_t", "uint8_t"],

  sourceSamples: ["uint8_t", "uint8_t", "uint8_t", "uint32_t", "uint32_t"],
  sourceRepair: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint32_t",
    "uint32_t",
  ],
  sourceSubstrate: ["uint8_t", "uint8_t", "uint8_t", "uint32_t"],
  sourceAgreement: ["uint8_t", "uint8_t", "uint32_t"],
  sourceEvidence: ["uint8_t", "uint8_t", "uint8_t", "uint32_t"],

  closedPaper: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  burstPaper: ["uint8_t", "uint8_t", "uint32_t", "uint8_t", "uint8_t"],

  inkBands: ["uint8_t", "double"],
  inkCast: ["uint8_t", "double", "uint8_t"],

  maskedChange: ["uint8_t", "uint8_t", "uint8_t", "uint32_t", "double"],

  printedColumns: ["uint8_t", "uint8_t"],
  separatePaper: ["uint8_t", "uint8_t", "uint8_t", "uint8_t"],
  smallReadings: ["uint8_t", "uint8_t", "uint8_t"],

  outlineGuard: ["uint8_t", "uint8_t", "uint8_t", "uint32_t", "uint8_t"],

  frameOpaque: ["uint8_t"],
  frameSwap: ["uint32_t", "uint8_t"],
  frameStencil: ["uint8_t", "uint8_t"],
  frameInspect: ["uint8_t", "uint8_t"],
  frameGuide: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  framePad: ["uint8_t", "uint32_t", "uint8_t"],
  frameGlow: ["uint8_t", "uint8_t", "uint32_t"],

  claimWindow: ["uint32_t", "uint32_t", "uint8_t", "uint16_t"],
  ownedWindow: ["uint32_t", "uint32_t", "uint8_t", "uint16_t", "uint8_t"],
  frameMask: ["uint8_t", "uint32_t", "uint8_t"],
  cropBgra: ["uint8_t", "uint32_t", "uint8_t"],
  cropGlyph: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  cropRuns: ["uint32_t", "uint32_t", "uint8_t"],
} as const satisfies Record<string, readonly Kind[]>;
type Signatures = typeof signatures &
  typeof lineStages &
  typeof pageStages &
  typeof editingStages &
  typeof balloonLayoutStages &
  typeof paperEdgesStages &
  typeof inkRenderStages &
  typeof inkSurfaceStages &
  typeof repairChecksStages &
  typeof pageContextStages &
  typeof pageExchangeStages;
export type Stages = {
  [K in keyof Signatures]: (
    width: number,
    ...planes: Arguments<Signatures[K]>
  ) => number | undefined;
};

type Arguments<K extends readonly Kind[]> = {
  [I in keyof K]: Plane[K[I]];
};

// Each stage in ffi/stages.rs receives a width and a sequence of typed
// slices. Derive element counts here, never from incoming image metadata.
// The Rust boundary separately checks alignment, bounds and aliasing.
export function bindRasterStages(
  lib: Library,
  abi: number,
  onError: (error: unknown) => void,
  privateView: (v: Plane[Kind]) => boolean,
) {
  function stage(method: string, types: readonly Kind[]) {
    const symbol = method.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
    const parameters = types.map((kind) => `${kind} *, size_t`).join(", ");
    const invoke = lib.func(`int32_t carrot_${symbol}(size_t, ${parameters})`);
    return (width: number, ...args: Plane[Kind][]): number | undefined => {
      if (
        args.length !== types.length ||
        !Number.isSafeInteger(width) ||
        width <= 0 ||
        width > 0x7fffffff
      )
        return;
      const params: (number | ArrayBufferView)[] = [width];
      for (let i = 0; i < types.length; i++) {
        const data = args[i];
        if (
          !(data instanceof views[types[i]]) ||
          !data.length ||
          !privateView(data)
        )
          return;
        params.push(data, data.length);
      }
      try {
        const status = invoke(...params);
        if (Number.isInteger(status) && status >= 0) return status;
      } catch (error) {
        onError(error);
      }
    };
  }
  return Object.fromEntries(
    Object.entries({
      ...signatures,
      ...(abi >= 11 ? pageStages : {}),
      ...(abi >= 12 ? editingStages : {}),
      ...(abi >= 13 ? balloonLayoutStages : {}),
      ...(abi >= 13 ? paperEdgesStages : {}),
      ...(abi >= 13 ? inkRenderStages : {}),
      ...(abi >= 13 ? pageExchangeStages : {}),
      ...(abi >= 14 ? pageContextStages : {}),
      ...(abi >= 14 ? repairChecksStages : {}),
      ...(abi >= 14 ? inkSurfaceStages : {}),
      ...(abi >= 17 ? lineStages : {}),
    }).map(([name, types]) => [name, stage(name, types)]),
  ) as Partial<Stages>;
}
