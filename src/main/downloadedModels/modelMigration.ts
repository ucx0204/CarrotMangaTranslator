import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

type ModelRoots = {
  dataRoot: string;
  executableDir: string;
  isPackaged: boolean;
};
const removals = ".mgt-model-removals";

function recordPath(dataRoot: string, path: string) {
  const normalized = relative(dataRoot, path).split(sep).join("/");
  const key =
    process.platform === "win32" ? normalized.toLowerCase() : normalized;
  if (!/^(?:models|hf-cache\/hub|ocr-runtime\/paddlex-cache)\//.test(key))
    return;
  if (!/\.(?:gguf|safetensors|onnx|pdiparams|pth|pt|f32|u8)$/i.test(key))
    return;
  return join(
    dataRoot,
    removals,
    createHash("sha256").update(key).digest("hex"),
  );
}

function regularRecord(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size === 0 && stat.nlink === 1;
}

/** A missing packaged payload must stay missing during automatic legacy import.
 * This directory is outside the model trees, so an explicit download works normally. */
export function rememberRemoval(paths: ModelRoots, path: string) {
  if (
    !paths.isPackaged ||
    resolve(paths.dataRoot) === resolve(paths.executableDir, "data")
  )
    return;
  const record = recordPath(paths.dataRoot, path);
  if (!record) throw new Error("Unexpected model location");
  const root = join(paths.dataRoot, removals);
  if (!lstatSync(root, { throwIfNoEntry: false })) mkdirSync(root);
  if (!lstatSync(root).isDirectory())
    throw new Error("Invalid model removal records");
  if (!regularRecord(record))
    writeFileSync(record, "", { flag: "wx", mode: 0o600 });
}

/** Only the legacy install directory copier consults this predicate. */
export function excludedModelImports(dataRoot: string) {
  const root = join(dataRoot, removals);
  const hasRecords = lstatSync(root, { throwIfNoEntry: false })?.isDirectory();
  return (path: string) => {
    if (path === root) return true;
    if (!hasRecords) return false;
    const payload = path.replace(/\.(mgt-sha256|mgtmeta)\.json$/, "");
    const record = recordPath(dataRoot, payload);
    return !!record && !!regularRecord(record);
  };
}
