import { stat } from "node:fs/promises";
import type { MangaPage } from "../../shared/libraryTypes";
import type { KoharuTypographySegmentation as Segmentation } from "../bubbleLayout/contracts";
import { loadPageImage } from "./imageIO";
import type { ImageDecodeFallback } from "./inpaintingTypes";

type Prepared = {
  id: string;
  path: string;
  version: string;
  bitmap: WeakRef<Buffer>;
};
// The segmentation is per call, even if the detector caches the logits.
// Keep this handoff out of persisted layout and the worker-bound detector data.
const offered = new WeakMap<Segmentation, Prepared>();
async function versionOf(path: string) {
  try {
    const s = await stat(path, { bigint: true });
    if (s.isFile() && s.ino && s.size > 0n)
      return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/");
  } catch (_error) {
    // Stat is an optimization only. The ordinary loader owns I/O errors.
    return undefined;
  }
}

/** The erasure prepass and the subsequent raster scan both need the
 * original page. Offer the exact read-only pixels once, to that pass only. */
export function prepareEraseSource(
  page: MangaPage,
  fallback?: ImageDecodeFallback,
  segmentation?: Segmentation,
) {
  const path = page.imagePath;
  let image: ReturnType<typeof loadPageImage> | undefined,
    version: string | undefined;
  async function decode() {
    if (!segmentation || page.inpaintedImagePath)
      return loadPageImage(path, fallback);
    version = await versionOf(path);
    return loadPageImage(
      path,
      fallback &&
        ((file) => {
          version = undefined;
          return fallback(file);
        }),
    );
  }
  const load = () => (image ??= decode());
  function pixels(source: Electron.NativeImage) {
    const bitmap = source.toBitmap();
    if (
      version &&
      segmentation &&
      bitmap.length === page.width * page.height * 4
    ) {
      offered.set(segmentation, {
        id: page.id,
        path,
        version,
        bitmap: new WeakRef(bitmap),
      });
    }
    return bitmap;
  }
  return { load, pixels };
}

export async function takeEraseSource(
  page: MangaPage,
  path: string,
  segmentation?: Segmentation,
) {
  if (!segmentation) return;
  const entry = offered.get(segmentation);
  if (!entry) return;
  offered.delete(segmentation);
  if (
    path !== entry.path ||
    page.imagePath !== path ||
    page.id !== entry.id ||
    page.width !== segmentation.imageWidth ||
    page.height !== segmentation.imageHeight
  )
    return;
  const bitmap = entry.bitmap.deref();
  if (
    bitmap &&
    bitmap.length === page.width * page.height * 4 &&
    entry.version === (await versionOf(path))
  )
    return { assetPath: path, width: page.width, height: page.height, bitmap };
}
