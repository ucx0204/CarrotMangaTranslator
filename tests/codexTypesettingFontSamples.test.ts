import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderFontSamples } from "../src/main/pipeline/codexTypesettingRaster";
import { getAppPaths } from "../src/main/appPaths";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { PageExportLayoutEvidence } from "../src/shared/pageExportContracts";
import { parseRichText } from "../src/shared/richTextMarkup";
import { segmentNaturalTextGraphemes } from "../src/shared/naturalTextLayoutSegmentation";

vi.mock("electron", () => ({ nativeImage: {}, app: { isPackaged: false } }));
vi.mock(import("node:fs/promises"), async (original) => {
  const fs = await original();
  return { ...fs, unlink: vi.fn(fs.unlink) };
});
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sample-test-"));
});
afterEach(async () => {
  vi.mocked(unlink).mockReset();
  await rm(dir, { recursive: true, force: true });
});

function composite(n = 6) {
  const image = new PNG({ width: 1200, height: 600 });
  image.data.fill(255);
  for (let i = 0; i < n; i++) {
    const offset =
      ((12 + 186 * Math.floor(i / 2)) * 1200 + 24 + 600 * (i % 2)) * 4;
    image.data.fill(0, offset, offset + 3);
  }
  return PNG.sync.write(image);
}
const painted = composite();
const options = {
  version: 1 as const,
  preset: {
    id: "qa",
    name: "custom",
    fonts: [{ fontId: "nanum-gothic", purpose: "natural handwriting" }],
  },
};

function withFonts(...ids: string[]) {
  return {
    ...options,
    preset: {
      ...options.preset,
      fonts: ids.map((fontId) => ({ fontId, purpose: "qa" })),
    },
  };
}

function raster(x?: number, y = 12) {
  const image = new PNG({ width: 1200, height: 600 });
  image.data.fill(0);
  if (x !== undefined) image.data[(y * 1200 + x) * 4 + 3] = 1;
  return PNG.sync.write(image);
}

const cells = [12, 198, 384].flatMap((y) => [
  raster(24, y),
  raster(1187, y + 179),
]);

function renderer(limit: number) {
  let page: MangaPage;
  return {
    close: () => {},
    renderPage: vi.fn(async (next: MangaPage) => {
      page = next;
      return painted;
    }),
    renderTransparentPage: vi.fn(
      async (p: MangaPage, capture?: { visibleBlockIds?: string[] }) => {
        const i = p.blocks.findIndex(
          (b) => b.id === capture?.visibleBlockIds?.[0],
        );
        expect(capture?.visibleBlockIds).toEqual([p.blocks[i].id]);
        return cells[i];
      },
    ),
    inspectLastLayout: vi.fn(async (): Promise<PageExportLayoutEvidence> =>
      page.blocks.map((block) => ({
        blockId: block.id,
        lines: [parseRichText(block.translatedText).plainText],
        fontSizePx: block.fontSizePx,
        innerWidth: 564,
        innerHeight: 180,
        overflow:
          segmentNaturalTextGraphemes(
            parseRichText(block.translatedText).plainText,
          ).length > limit,
      })),
    ),
  };
}

describe("actual-size font sample inputs", () => {
  it("keeps the existing six sizes/weights while shortening only the specimen at grapheme boundaries", async () => {
    const render = renderer(8);
    const sample = "가나다라마바사아자차카타파하".normalize("NFD");
    const images = await renderFontSamples(options, sample, dir, render);
    expect(render.renderPage).toHaveBeenCalledTimes(1);
    const page = render.renderPage.mock.calls[0][0];
    expect(page.blocks.map((block) => [block.fontSizePx, block.bold])).toEqual([
      [24, false],
      [24, true],
      [40, false],
      [40, true],
      [60, false],
      [60, true],
    ]);
    const expected = segmentNaturalTextGraphemes(sample).slice(0, 8).join("");
    expect(
      page.blocks.every(
        (block) =>
          parseRichText(block.translatedText).plainText === expected &&
          block.fontFamily === "nanum-gothic" &&
          block.autoFitText === false,
      ),
    ).toBe(true);
    expect(render.inspectLastLayout).toHaveBeenCalledTimes(1);
    expect(render.renderTransparentPage).toHaveBeenCalledTimes(6);
    expect(render.renderPage).toHaveBeenCalledWith(page, {
      format: "png",
      observeReadiness: true,
    });
    for (const [, capture] of render.renderTransparentPage.mock.calls)
      expect(capture).toMatchObject({ observeReadiness: true });
    expect(images[0].label).toContain("24px,40px,60px");
    expect(images[0].label).toContain("all six rows measured without overflow");
  });

  it("shortens a wide specimen instead of shrinking its stated point sizes", async () => {
    const render = renderer(4);
    await renderFontSamples(options, "아주 긴 한국어 견본 문구", dir, render);
    expect(
      render.renderPage.mock.calls.map(
        ([page]) =>
          segmentNaturalTextGraphemes(
            parseRichText(page.blocks[0].translatedText).plainText,
          ).length,
      ),
    ).toEqual([8, 4]);
    expect(
      render.renderPage.mock.calls.every(
        ([page]) => page.blocks[4].fontSizePx === 60,
      ),
    ).toBe(true);
  });

  it("rejects a specimen that still overflows after two repairs", async () => {
    const render = renderer(0);
    await expect(
      renderFontSamples(options, "긴폰트견본문자열입니다", dir, render),
    ).rejects.toThrow("견본");
    expect(
      render.renderPage.mock.calls.map(
        ([page]) =>
          segmentNaturalTextGraphemes(
            parseRichText(page.blocks[0].translatedText).plainText,
          ).length,
      ),
    ).toEqual([8, 4, 1]);
  });

  it("does not send unmeasured or partially measured samples", async () => {
    const render = renderer(8);
    await expect(
      renderFontSamples(options, "가나다", dir, {
        ...render,
        inspectLastLayout: undefined,
      }),
    ).rejects.toThrow("측정");
    render.inspectLastLayout.mockResolvedValue([]);
    await expect(
      renderFontSamples(options, "가나다", dir, render),
    ).rejects.toThrow("Font sample");
  });

  it("renders literal markup and rejects an empty specimen", async () => {
    const render = renderer(8);
    await renderFontSamples(options, "**AB**", dir, render);
    expect(
      parseRichText(render.renderPage.mock.calls[0][0].blocks[0].translatedText)
        .plainText,
    ).toBe("**AB**");
    await expect(
      renderFontSamples(options, " \n ", dir, render),
    ).rejects.toThrow("견본");
  });
});

describe("font specimen evidence", () => {
  it("checks the registered file for a custom UUID, including deletion", async () => {
    const paths = getAppPaths();
    const previous = paths.fontsDir;
    const id = "f596ef7f-3971-4b4a-b877-4fa3041a6750";
    const folder = join(dir, "fonts");
    const file = join(folder, id + ".ttf");
    await mkdir(folder);
    await copyFile(
      join(paths.repoRoot, "src/renderer/src/assets/fonts/en/comic-neue.ttf"),
      file,
    );
    await writeFile(
      join(folder, "index.json"),
      JSON.stringify([
        { id, family: "MGTUser-" + id, label: "Custom", fileName: id + ".ttf" },
      ]),
    );
    paths.fontsDir = folder;
    try {
      const r = renderer(8);
      await expect(
        renderFontSamples(withFonts(id), "A", dir, r),
      ).resolves.toHaveLength(1);
      await expect(
        renderFontSamples(withFonts(id), "가", dir, r),
      ).rejects.toThrow("지원");
      await rm(file);
      await expect(
        renderFontSamples(withFonts(id), "A", dir, r),
      ).rejects.toThrow("등록");
      expect(r.renderPage).toHaveBeenCalledOnce();
    } finally {
      paths.fontsDir = previous;
    }
  });

  it.each(["「」", "가나"])(
    "checks Shilla text on either side of the punctuation fallback: %s",
    async (text) => {
      await expect(
        renderFontSamples(withFonts("shilla-culture"), text, dir, renderer(8)),
      ).resolves.toHaveLength(1);
    },
  );

  it("requires isolated rendering and rejects a mismatched transparent image", async () => {
    const r = renderer(8);
    await expect(
      renderFontSamples(options, "가", dir, {
        ...r,
        renderTransparentPage: undefined,
      }),
    ).rejects.toThrow("측정");
    r.renderTransparentPage.mockResolvedValueOnce(
      PNG.sync.write(new PNG({ width: 1, height: 1 })),
    );
    await expect(renderFontSamples(options, "가", dir, r)).rejects.toThrow(
      "해상도",
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it("stops before publishing and attempts background deletion only once", async () => {
    const failure = new Error("background locked");
    vi.mocked(unlink).mockRejectedValueOnce(failure);
    await expect(
      renderFontSamples(options, "가", dir, renderer(8)),
    ).rejects.toBe(failure);
    expect(unlink).toHaveBeenCalledExactlyOnceWith(
      join(dir, "font-sample-background.png"),
    );
    expect(await readdir(dir)).toEqual(["font-sample-background.png"]);
  });

  it("reports both render and rollback failures without retrying cleanup", async () => {
    const renderError = new Error("render failed");
    const cleanupError = new Error("cleanup failed");
    const r = renderer(8);
    r.renderPage.mockRejectedValueOnce(renderError);
    vi.mocked(unlink).mockRejectedValueOnce(cleanupError);
    await expect(
      renderFontSamples(options, "가", dir, r),
    ).rejects.toMatchObject({
      name: "AggregateError",
      cause: renderError,
      errors: [renderError, cleanupError],
    });
    expect(unlink).toHaveBeenCalledOnce();
    expect(await readdir(dir)).toEqual(["font-sample-background.png"]);
  });
  it.each(["comic-neue", "bangers", "yusei-magic", "zcool-kuaile"])(
    "rejects OS fallback for %s",
    async (id) => {
      const r = renderer(8);
      await expect(
        renderFontSamples(withFonts(id), "가나다라마바사아", dir, r),
      ).rejects.toThrow("지원");
      expect(r.renderPage).not.toHaveBeenCalled();
    },
  );

  it.each(["e\u0301👨‍👩‍👧‍👦 가\u0300나다라", "\u2800"])(
    "rejects missing visible glyphs in %j",
    async (text) => {
      await expect(
        renderFontSamples(options, text, dir, renderer(8)),
      ).rejects.toThrow("지원");
    },
  );

  it("checks the longest candidate before any width repair", async () => {
    const r = renderer(4);
    await expect(
      renderFontSamples(withFonts("gaegu"), "가나다라★", dir, r),
    ).rejects.toThrow("지원");
    expect(r.renderPage).not.toHaveBeenCalled();
    await renderFontSamples(withFonts("gaegu"), "가나다라", dir, r);
  });

  it.each([
    ["shilla-culture", "♥"],
    ["shilla-culture", "가나다라♥"],
    ["nanum-myeongjo", "10Å"],
    ["jua", "K"],
    ["jua", "K\u0301"],
  ])(
    "rejects unavailable specimen characters before rendering %s %s",
    async (id, text) => {
      const r = renderer(8);
      await expect(
        renderFontSamples(withFonts(id), text, dir, r),
      ).rejects.toThrow("지원");
      expect(r.renderPage).not.toHaveBeenCalled();
    },
  );
  it.each(["10Å", "10Å가"])(
    "preserves supported singleton mappings alongside decomposed text: %s",
    async (text) => {
      const [image] = await renderFontSamples(
        withFonts("nanum-myeongjo"),
        text,
        dir,
        renderer(8),
      );
      expect(image.label).toContain(text);
    },
  );
  it.each([
    ["Å", "Å"],
    ["가", "가"],
    ["Å가", "Å가"],
    ["ㄱ", "ㄱ"],
    ["—", "—"],
  ])("checks the same Jua text it paints: %s", async (text, expected) => {
    const r = renderer(8);
    const unsupported = /[Å—]/u.test(expected);
    if (unsupported)
      r.inspectLastLayout.mockRejectedValueOnce(
        new Error("지원하지 않는 글자"),
      );
    const result = renderFontSamples(withFonts("jua"), text, dir, r);
    if (unsupported) await expect(result).rejects.toThrow("지원");
    else await result;
    expect(r.inspectLastLayout).toHaveBeenCalledWith({
      family: '"MGT Jua"',
      text: expected,
    });
    const page = r.renderPage.mock.calls[0][0];
    expect(
      page.blocks.map((b) => parseRichText(b.translatedText).plainText),
    ).toEqual(Array(6).fill(expected));
  });
  it.each(["\u200d", "\u200c", "\ufe0f"])(
    "preserves a trailing ignorable mark when composing Jua jamo: %s",
    async (mark) => {
      const r = renderer(8);
      await renderFontSamples(withFonts("jua"), "가" + mark + "나", dir, r);
      expect(r.inspectLastLayout).toHaveBeenCalledWith({
        family: '"MGT Jua"',
        text: "가나",
      });
      const page = r.renderPage.mock.calls[0][0];
      expect(parseRichText(page.blocks[0].translatedText).plainText).toBe(
        "가" + mark + "나",
      );
    },
  );
  it("requests the effective Jua face without its fallback stack", async () => {
    const r = renderer(8);
    r.inspectLastLayout.mockRejectedValueOnce(new Error("지원하지 않는 글자"));
    await expect(
      renderFontSamples(withFonts("jua"), "가—나", dir, r),
    ).rejects.toThrow("지원");
    expect(r.inspectLastLayout).toHaveBeenCalledWith({
      family: '"MGT Jua"',
      text: "가—나",
    });
    expect(await readdir(dir)).toEqual([]);
  });

  it.each([
    ["kkubulim", "가", "가"],
    ["geummyeon-seongsil", "가\u200d나", "가\u200d나"],
    ["shilla-culture", "가", "가"],
    ["shilla-culture", "「가」『나』", "「가」『나』"],
  ])(
    "paints the supported composition in every %s cell: %s",
    async (id, text, expected) => {
      const r = renderer(8);
      await renderFontSamples(withFonts(id), text, dir, r);
      const page = r.renderPage.mock.calls[0][0];
      expect(
        page.blocks.map((b) => parseRichText(b.translatedText).plainText),
      ).toEqual(Array(6).fill(expected));
    },
  );
  it("allows the explicit Shilla punctuation fallback", async () => {
    await renderFontSamples(
      withFonts("shilla-culture"),
      "「가」『나』",
      dir,
      renderer(8),
    );
  });

  it.each(["\u2060", "\ufeff", "\u00ad", "\u180e", "\u034f"])(
    "ignores %j only during cmap validation",
    async (mark) => {
      const r = renderer(8);
      const [img] = await renderFontSamples(
        withFonts("gaegu"),
        "가" + mark + "나",
        dir,
        r,
      );
      expect(img.label).toContain(
        "가" + (mark === "\ufeff" ? " " : mark) + "나",
      );
    },
  );

  it("accepts wrap boundaries that omit spaces", async () => {
    const r = renderer(8);
    const original = r.inspectLastLayout.getMockImplementation();
    if (!original) throw new Error("Missing layout fixture");
    r.inspectLastLayout.mockImplementation(async () =>
      (await original()).map((row) => ({ ...row, lines: ["가", "나"] })),
    );
    await renderFontSamples(options, "가 나", dir, r);
  });

  it.each([
    ["corrupt", Buffer.from("invalid")],
    ["wrong dimensions", PNG.sync.write(new PNG({ width: 10, height: 20 }))],
    ["white", composite(0)],
    ["missing one cell", composite(5)],
  ] as const)(
    "rejects a %s composite despite valid isolated ink",
    async (_name, bytes) => {
      const r = renderer(8);
      const ordinary = r.renderPage.getMockImplementation();
      if (!ordinary) throw new Error("Missing render fixture");
      r.renderPage.mockImplementation(async (p) => {
        await ordinary(p);
        return bytes;
      });
      await expect(renderFontSamples(options, "가", dir, r)).rejects.toThrow(
        "견본",
      );
      expect(await readdir(dir)).toEqual([]);
    },
  );

  it("leaves no output if the second font fails", async () => {
    const r = renderer(8);
    const ordinary = r.renderPage.getMockImplementation();
    if (!ordinary) throw new Error("Missing render fixture");
    r.renderPage.mockImplementation(async (p) => {
      if (p.name === "gaegu") throw new Error("second font");
      return ordinary(p);
    });
    await expect(
      renderFontSamples(withFonts("nanum-gothic", "gaegu"), "가", dir, r),
    ).rejects.toThrow("second font");
    expect(await readdir(dir)).toEqual([]);
  });

  it("keeps earlier samples intact across sequential calls in one directory", async () => {
    const r = renderer(8);
    const sample = (id: string) =>
      renderFontSamples(withFonts(id), "가", dir, r);
    const files = async () =>
      Promise.all(
        (await readdir(dir))
          .sort()
          .map(async (name) => [
            name,
            await readFile(join(dir, name), "base64"),
          ]),
      );
    await sample("nanum-gothic");
    await sample("gaegu");
    const saved = await files();
    expect(saved.map(([name]) => name)).toEqual([
      "font-gaegu.json",
      "font-gaegu.png",
      "font-nanum-gothic.json",
      "font-nanum-gothic.png",
    ]);
    await expect(sample("gaegu")).rejects.toMatchObject({ code: "EEXIST" });
    expect(await files()).toEqual(saved);
    r.renderTransparentPage.mockRejectedValueOnce(new Error("capture failed"));
    await expect(sample("jua")).rejects.toThrow("capture failed");
    expect(await files()).toEqual(saved);
    await sample("jua");
    expect(await readdir(dir)).toHaveLength(6);
  });

  it.each(["font-sample-background.png", "font-gaegu.png", "font-gaegu.json"])(
    "does not replace a pre-existing %s",
    async (name) => {
      await writeFile(join(dir, name), "original");
      await expect(
        renderFontSamples(withFonts("gaegu"), "가", dir, renderer(8)),
      ).rejects.toMatchObject({ code: "EEXIST" });
      expect(await readdir(dir)).toEqual([name]);
      expect(await readFile(join(dir, name), "utf8")).toBe("original");
    },
  );

  it("rolls back only new files on a late output collision", async () => {
    const name = "font-gaegu.json";
    await writeFile(join(dir, name), "original");
    await expect(
      renderFontSamples(
        withFonts("nanum-gothic", "gaegu"),
        "가",
        dir,
        renderer(8),
      ),
    ).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readdir(dir)).toEqual([name]);
    expect(await readFile(join(dir, name), "utf8")).toBe("original");
    expect(vi.mocked(unlink).mock.calls.map(([path]) => path)).toEqual([
      join(dir, "font-sample-background.png"),
      join(dir, "font-nanum-gothic.png"),
      join(dir, "font-nanum-gothic.json"),
      join(dir, "font-gaegu.png"),
    ]);
  });
  it.each([
    "\u200b",
    "\u200c",
    "\u200d",
    "\ufeff",
    "\u2060",
    "\u00ad",
    "\u00a0",
  ])("rejects invisible input %j", async (text) => {
    const r = renderer(8);
    await expect(renderFontSamples(options, text, dir, r)).rejects.toThrow(
      "견본",
    );
    expect(r.renderPage).not.toHaveBeenCalled();
  });

  it("trims after truncation and never retries an identical prefix", async () => {
    const r = renderer(0);
    for (const text of ["가나다라마바사 아자", "가나다", "가"]) {
      await expect(renderFontSamples(options, text, dir, r)).rejects.toThrow(
        "넘습니다",
      );
    }
    expect(
      r.renderPage.mock.calls.map(
        ([p]) => parseRichText(p.blocks[0].translatedText).plainText,
      ),
    ).toEqual(["가나다라마바사", "가나다라", "가", "가나다", "가", "가"]);
  });

  it.each(
    [
      [],
      [""],
      ["typo"],
      ["nanum-gothic", "nanum-gothic"],
      ["a.b", "a b"],
      ["가", "나"],
    ].map((ids) => ({ ids })),
  )("rejects $ids before any writes", async ({ ids }) => {
    const fonts = ids.map((fontId) => ({ fontId, purpose: "qa" }));

    await expect(
      renderFontSamples(
        { ...options, preset: { ...options.preset, fonts } },
        "가",
        dir,
        renderer(8),
      ),
    ).rejects.toThrow("폰트");
    expect(await readdir(dir)).toEqual([]);
  });

  it.each([
    { fontSizePx: 40 },
    { innerWidth: 565 },
    { innerHeight: 179 },
    { lines: null },
    { lines: [] },
    { lines: [" "] },
    { lines: ["나"] },
  ])("rejects corrupt measurements %j", async (bad) => {
    const r = renderer(8);
    const original = r.inspectLastLayout.getMockImplementation();
    if (!original) throw new Error("Missing layout fixture");
    r.inspectLastLayout.mockImplementation(async () => {
      const rows = await original();
      Object.assign(rows[0], bad);
      return rows;
    });
    await expect(renderFontSamples(options, "가", dir, r)).rejects.toThrow(
      "측정",
    );
    expect(r.renderTransparentPage).not.toHaveBeenCalled();
  });

  it("rejects a blank isolated cell even if its neighbour is painted", async () => {
    const r = renderer(8);
    r.renderTransparentPage.mockResolvedValueOnce(raster());
    await expect(renderFontSamples(options, "가", dir, r)).rejects.toThrow(
      "글자",
    );
  });

  it.each([
    [600, 40],
    [30, 195],
    [1199, 599],
  ])(
    "skips isolated captures when the composite already spills at %i,%i",
    async (x, y) => {
      const r = renderer(8);
      const ordinary = r.renderPage.getMockImplementation();
      if (!ordinary) throw new Error("Missing render fixture");
      const spill = PNG.sync.read(painted);
      spill.data[(1200 * y + x) * 4] = 254;
      r.renderPage.mockImplementationOnce(async (p) => {
        await ordinary(p);
        return PNG.sync.write(spill);
      });
      const [sample] = await renderFontSamples(
        options,
        "가나다라마바사아",
        dir,
        r,
      );
      expect(sample.label).toContain('specimen="가나다라"');
      expect(r.renderTransparentPage).toHaveBeenCalledTimes(6);
      expect(r.renderTransparentPage.mock.calls[0][1]?.visibleBlockIds).toEqual(
        ["sample-2-true"],
      );
    },
  );

  it.each([
    [623, 384],
    [1188, 384],
    [624, 383],
    [624, 564],
    [587, 384],
    [624, 377],
  ])("retries on a single stray alpha pixel at %i,%i", async (x, y) => {
    const r = renderer(8);
    r.renderTransparentPage.mockResolvedValueOnce(raster(x, y));
    const [img] = await renderFontSamples(options, "가나다라마바사아", dir, r);
    expect(img.label).toContain('specimen="가나다라"');
    expect(r.renderPage).toHaveBeenCalledTimes(2);
    expect(r.renderTransparentPage).toHaveBeenCalledTimes(7);
  });
});
