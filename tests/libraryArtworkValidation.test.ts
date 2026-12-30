import { describe, expect, it } from "vitest";
import { generatedLettering } from "../src/shared/blockFormatValueSchemas";
import { MAX_BUBBLE_REGION_SPANS } from "../src/shared/bubbleLayout";
import {
  BubbleLayoutSchema,
  TranslationBlockObjectSchema,
} from "../src/shared/ipcSchemaPrimitives";

describe("embedded PNGs in library artwork", () => {
  const header = "data:image/png;base64,";
  const original = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
  const accepts = (dataUrl: string) =>
    generatedLettering.shape.dataUrl.safeParse(dataUrl).success;

  it("keeps the exact standard alphabet and rejects non-ASCII lookalikes", () => {
    const characters = [
      ...Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)),
      "Ａ",
      "아",
      "é",
      "K",
      "ı",
      "\u2028",
      "\u2029",
      "💬",
    ];
    for (const character of characters) {
      for (const text of [
        character + "A",
        "A" + character + "Z",
        "/" + character,
      ]) {
        const value = header + text;
        expect(accepts(value), JSON.stringify(text)).toBe(original.test(value));
      }
    }
  });

  it("preserves the PNG header, non-empty data and zero to two trailing padding signs", () => {
    for (const prefix of [
      header,
      "data:image/jpeg;base64,",
      "data:image/png,",
      "",
    ]) {
      for (const body of [
        "",
        "=",
        "A",
        "/+==",
        "AA=",
        "A=B",
        "A===",
        "AA==\n",
        "Z_",
      ]) {
        const value = prefix + body;
        expect(accepts(value)).toBe(original.test(value));
      }
    }
  });

  it("counts the header and final padding against the same eight-million-character limit", () => {
    const data = header + "B".repeat(8_000_000 - header.length - 1);
    expect(accepts(data + "=")).toBe(true);
    expect(accepts(data + "==")).toBe(false);
    expect(accepts(data + "_")).toBe(false);
  });
});

describe("stored balloon geometry and the strict IPC contract", () => {
  const embedded = TranslationBlockObjectSchema.shape.bubbleLayout.unwrap();
  const base = {
    version: 1,
    direction: "horizontal",
    confidence: 0.5,
    insetRatio: 0.1,
  };
  const first = { inlineStart: 0, inlineEnd: 1, blockStart: 0, blockEnd: 0.5 };
  const last = { ...first, blockStart: 0.5, blockEnd: 1 };
  const regions = [{ spans: [first, last] }];

  function compare(input: unknown) {
    const reference = BubbleLayoutSchema.safeParse(input);
    const actual = embedded.safeParse(input);
    expect(actual.success).toBe(reference.success);
    if (reference.success && actual.success) {
      expect(actual.data).toStrictEqual(reference.data);
      expect(JSON.stringify(actual.data)).toBe(JSON.stringify(reference.data));
    } else if (!reference.success && !actual.success) {
      expect(actual.error.issues).toStrictEqual(reference.error.issues);
    }
  }

  it("makes independent, ordered copies for legacy, manual and detected balloons", () => {
    for (const metadata of [
      {},
      { origin: "manual", sourceImageRevision: undefined },
      { origin: "detected", sourceImageRevision: "p1", modelId: "koharu" },
    ]) {
      const input = { regions, ...metadata, ...base };
      compare(input);
      const copy = embedded.parse(input);
      copy.regions[0].spans[0].inlineStart = 0.1;
      copy.regions[0].spans.pop();
      copy.regions.pop();
      expect(first.inlineStart).toBe(0);
      expect(regions[0].spans).toHaveLength(2);
    }
    compare({
      ...base,
      regions: [Object.assign(Object.create(null), regions[0])],
    });
  });

  it("keeps every invalid nested path and provenance issue, including sparse and oversized data", () => {
    const spans = Array.from({ length: MAX_BUBBLE_REGION_SPANS }, (_, i) => ({
      ...first,
      blockStart: i / MAX_BUBBLE_REGION_SPANS,
      blockEnd: (i + 1) / MAX_BUBBLE_REGION_SPANS,
    }));
    compare({ ...base, regions: [{ spans }] });
    for (const malformed of [
      null,
      [],
      Array(1),
      Array(5).fill(regions[0]),
      [{ extra: true, spans: [first] }],
      [{ spans: [] }],
      [{ spans: Array(1) }],
      [{ spans: [...spans, first] }],
      [{ spans: [last, first] }],
      [{ spans: [{ ...first, extra: true }] }],
      [{ spans: [{ ...first, inlineStart: 1, inlineEnd: -1 }] }],
      [{ spans: [{ ...first, blockEnd: Number.NaN }] }],
      [{ spans: [{ ...first, blockStart: "0" }] }],
    ]) {
      compare({ ...base, origin: "detected", regions: malformed });
    }
    compare({ ...base, regions, extra: true });
    compare({ ...base, regions, origin: "manual", sourceImageRevision: "bad" });
    compare({
      ...base,
      regions,
      origin: "detected",
      modelId: "missing-revision",
    });
    compare({ ...base, regions, confidence: 1.1 });
  });
});
