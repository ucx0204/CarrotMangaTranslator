import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import type { MangaPage } from "../../shared/libraryTypes";
import type { ComicPageDetectionResult } from "./contracts";
import { createLayoutScratch } from "./layoutScratch";

/** Private scratch files shared by the layout prepass and its input cache.
 * Only bytes written by this instance may be read, never library/input files. */
export class LayoutDetectionFiles {
  private directory?: Promise<string>;
  private entries = new Map<string, string>();
  private next = 0;

  has(key: string) {
    return this.entries.has(key);
  }

  async write(key: string, bytes: Buffer, signal: AbortSignal) {
    signal.throwIfAborted();
    const dir = await (this.directory ??= createLayoutScratch().catch(
      (error) => {
        this.directory = undefined;
        throw error;
      },
    ));
    const path = join(dir, `${this.next++}.bin`);
    await writeFile(path, bytes, { signal, flag: "wx" });
    this.entries.set(key, path);
  }

  async read(key: string, signal?: AbortSignal) {
    const path = this.entries.get(key);
    return path ? readFile(path, { signal }) : undefined;
  }

  async take(key: string, signal: AbortSignal) {
    const path = this.entries.get(key);
    if (!path) return;
    const bytes = await readFile(path, { signal });
    await rm(path);
    this.entries.delete(key);
    return bytes;
  }

  async dispose() {
    this.entries.clear();
    if (!this.directory) return;
    const dir = await this.directory;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    this.directory = undefined;
  }
}

/** Job-local spill storage: preserve mask floats without retaining a chapter in RAM. */
export class PreparedLayoutDetections {
  private files = new LayoutDetectionFiles();
  private preparing = false;
  private ready = false;

  async prepare(
    pages: readonly MangaPage[],
    signal: AbortSignal,
    detect: (page: MangaPage) => Promise<ComicPageDetectionResult>,
    release: () => Promise<unknown>,
    onProgress?: (page: MangaPage, index: number) => void,
  ): Promise<void> {
    if (this.preparing)
      throw new Error("말풍선 사전 분석이 이미 진행 중입니다.");
    this.preparing = true;
    try {
      await this.dispose();
      signal.throwIfAborted();
      for (const [index, page] of pages.entries()) {
        signal.throwIfAborted();
        onProgress?.(page, index);
        const key = await sourceKey(page.imagePath);
        if (this.files.has(key)) continue;
        const detection = await detect(page);
        signal.throwIfAborted();
        if (key !== (await sourceKey(page.imagePath)))
          throw new Error("사전 분석 중 원본 이미지가 변경되었습니다.");
        await this.files.write(key, serialize(detection), signal);
      }
    } finally {
      try {
        // Await physical GPU release, including cancellation and failed detection.
        await release();
      } finally {
        this.preparing = false;
      }
    }
    signal.throwIfAborted();
    this.ready = true;
  }

  async read(imagePath: string): Promise<ComicPageDetectionResult> {
    const bytes =
      this.ready && (await this.files.read(await sourceKey(imagePath)));
    if (!bytes)
      throw Object.assign(
        new Error(
          "말풍선 사전 분석 결과가 없거나 원본이 변경되었습니다. 작업을 다시 시작해 주세요.",
        ),
        { nonRetriable: true },
      );
    return deserialize(bytes) as ComicPageDetectionResult;
  }

  async dispose(): Promise<void> {
    this.ready = false;
    await this.files.dispose();
  }
}

async function sourceKey(path: string): Promise<string> {
  const source = await stat(path);
  return `${path}:${source.size}:${source.mtimeMs}:${source.ctimeMs}`;
}
