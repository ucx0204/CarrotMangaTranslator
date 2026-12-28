import { lstatSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { sha256File } from "../runtimeSupport/fileProbe";
import type { AppPaths } from "../appPaths";
import { rememberRemoval } from "./modelMigration";
import {
  activeDownload,
  fileStamp,
  plainDirectory,
  type ModelFile,
} from "./modelFiles";

function unchanged(path: string, stamp: string) {
  if (!plainDirectory(dirname(path))) return false;
  const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return (
    !!current &&
    current.isFile() &&
    current.nlink === 1n &&
    fileStamp(current) === stamp
  );
}

function canRemove(file: ModelFile) {
  const { item, sha256 } = file;
  return (
    !!sha256 &&
    !item.selected &&
    !item.protection &&
    unchanged(item.path, file.stamp) &&
    !activeDownload(item.path) &&
    file.markers.every(({ path, stamp }) => unchanged(path, stamp))
  );
}

export async function verifyModelFile(
  file: ModelFile,
  signal: AbortSignal,
  received: (bytes: number) => void,
) {
  if (!canRemove(file)) return "changed";
  const digest = await sha256File(file.item.path, signal, received);
  if (digest !== file.sha256) return "verification";
  return undefined;
}

/** The gate and settings lock are still held. No async gap after the final lstat. */
export function unlinkModelFile(
  file: ModelFile,
  report: (error: unknown) => void,
  paths?: AppPaths,
) {
  if (!canRemove(file)) return "changed";
  if (paths) rememberRemoval(paths, file.item.path);
  if (!unchanged(file.item.path, file.stamp)) return "changed";
  unlinkSync(file.item.path);
  for (const marker of file.markers) {
    try {
      if (!unchanged(marker.path, marker.stamp)) return "metadata";
      unlinkSync(marker.path);
    } catch (error) {
      report(error);
      return "metadata";
    }
  }
  return undefined;
}
