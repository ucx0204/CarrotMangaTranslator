"""Assemble the ordinary Windows app's relocatable V9 edition from sealed model data and upstream wheels."""

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import tempfile
import urllib.request
import zipfile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
VERSION = "v9-r2"
MODEL_ROOTS = {
    "model-seal.json": "a5a7d0d20fea9037919c2cedd84f65f46a436c090c4aaa632338b9d244323bbd",
    "imprint-seal.json": "a0d3b084dbb4acfde16df0738b2b6631d569aef7aa94fbce7e739f43a3b2a6fa",
    "reletter-manifest.json": "aabd0e94ab9e2699b0c1d906895f58cb0906deefc8bcbe92701fbd2a1f04db9c",
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def acquire(source, cache):
    cache.mkdir(exist_ok=True, parents=True)
    target = cache / source["sha256"]
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=cache) as root:
            temporary = Path(root) / "download"
            with urllib.request.urlopen(source["url"], timeout=120) as response, temporary.open("wb") as stream:
                shutil.copyfileobj(response, stream, 1024 * 1024)
            if digest(temporary) != source["sha256"]:
                raise ValueError("Upstream checksum mismatch for " + source["url"])
            temporary.replace(target)
    elif digest(target) != source["sha256"]:
        raise ValueError("Cached download checksum mismatch for " + target.name)
    return target


def copy_models(source, output):
    pending = dict(MODEL_ROOTS)
    finished = {}
    output.mkdir()
    while pending:
        name, expected = pending.popitem()
        if Path(name).name != name:
            raise ValueError("Model manifest contains a non-local file.")
        if name in finished:
            if finished[name] != expected:
                raise ValueError("Conflicting model hashes for " + name)
            continue
        target = output / name
        shutil.copyfile(source / name, target)
        if digest(target) != expected:
            raise ValueError("Model checksum mismatch for " + name)
        finished[name] = expected
        if name in ("imprint-seal.json", "model-seal.json") or name.endswith("-manifest.json"):
            metadata = json.loads(target.read_text("utf-8"))
            if name == "series-manifest.json":
                children = {"vision-manifest.json": metadata["visionManifestHash"]}
            elif name.endswith("-seal.json"):
                children = metadata
            else:
                children = metadata["files"]
            for child, value in children.items():
                if child in pending and pending[child] != value:
                    raise ValueError("Conflicting model hashes for " + child)
                pending[child] = value
    return finished


def make_packages(site, cache, *, apple=False):
    lock = "macos-wheels.json" if apple else "windows-wheels.json"
    wheels = json.loads((HERE / lock).read_text("utf-8"))
    native_suffixes = {".so", ".dylib"} if apple else {".dll", ".pyd"}
    seen = set()
    site.mkdir()
    blas = None
    with zipfile.ZipFile(site / "extras.zip", "w") as packages:
        for wheel in wheels:
            with zipfile.ZipFile(acquire(wheel, cache)) as archive:
                for info in sorted(archive.infolist(), key=lambda item: item.filename):
                    path = PurePosixPath(info.filename)
                    if info.is_dir() or path.parts[0].endswith(".data") or "__pycache__" in path.parts:
                        continue
                    if path.is_absolute() or ".." in path.parts or "\\" in info.filename or ":" in info.filename:
                        raise ValueError("Invalid wheel member " + info.filename)
                    if info.filename in seen:
                        raise ValueError("Duplicate wheel member " + info.filename)
                    seen.add(info.filename)
                    if not apple and path.parts[0] == "numpy.libs" and path.suffix == ".dll":
                        if blas is not None or len(path.parts) != 2:
                            raise ValueError("Unexpected NumPy native dependency.")
                        target = site / "blas.bin"
                        with archive.open(info) as source, target.open("wb") as stream:
                            shutil.copyfileobj(source, stream)
                        blas = {"name": path.name, "sha256": digest(target)}
                        continue
                    physical = (path.parts[0] in {"PIL", "cv2", "numpy"} or
                                info.filename == "onnxruntime/__init__.py" or
                                info.filename.startswith("onnxruntime/capi/"))
                    if physical and (path.suffix == ".py" or path.suffix in native_suffixes) and not (
                            {"test", "tests", "include", "f2py", "distutils"} & set(path.parts)):
                        if not apple and len("resources/f9/" + info.filename) > 79:
                            raise ValueError("Native runtime path exceeds installer limit: " + info.filename)
                        target = site / info.filename
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with archive.open(info) as source, target.open("wb") as stream:
                            shutil.copyfileobj(source, stream)
                        continue
                    # Supplemental pure Python packages and upstream notices can be read
                    # in-place by zipimport without writing thousands of files at startup.
                    if path.suffix in native_suffixes or any(p in {"test", "tests"} for p in path.parts):
                        continue
                    entry = zipfile.ZipInfo(info.filename)
                    entry.compress_type = zipfile.ZIP_DEFLATED
                    with archive.open(info) as source, packages.open(entry, "w") as target:
                        shutil.copyfileobj(source, target, 1024 * 1024)
    if not apple and blas is None:
        raise ValueError("Missing NumPy BLAS dependency.")
    return blas


def prepare(source, output, cache):
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists():
        manifest = json.loads((output / "edition.json").read_text("utf-8"))
        if (manifest["version"] != VERSION or manifest["platform"] != "win32" or
                any(digest(output / name) != expected for name, expected in manifest["files"].items())):
            raise ValueError("The existing edition differs from its inventory.")
        return
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        stage = Path(work) / VERSION
        stage.mkdir()
        copy_models(source, stage / "model")
        python = json.loads((ROOT / "src/main/runtime/runtime-integrity-manifest.json").read_text("utf-8"))["managedPython"]["archive"]
        with zipfile.ZipFile(acquire(python, cache)) as archive:
            archive.extractall(stage / "python")
        blas = make_packages(stage / "site", cache)
        files = {p.relative_to(stage).as_posix(): digest(p) for p in sorted(stage.rglob("*")) if p.is_file()}
        manifest = dict(version=VERSION, platform="win32", architecture="x64", blas=blas, files=files)
        (stage / "edition.json").write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
        stage.rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "models/font-editorial" / VERSION)
    parser.add_argument("--download-cache", type=Path, default=ROOT / ".tmp/editorial-font-downloads")
    args = parser.parse_args()
    prepare(args.assets, args.output, args.download_cache)
    print(args.output.resolve())
