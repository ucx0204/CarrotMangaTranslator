"""Prepare and exercise the CPU chapter matcher using the app's Apple Silicon Python."""

import argparse
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile

from prepare_windows_edition import HERE, ROOT, VERSION, copy_models, digest, make_packages


def smoke(python, edition, external_models=None):
    entry = "import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); runpy.run_module('installed_worker',run_name='__main__')"
    with tempfile.TemporaryDirectory() as work:
        directory = Path(work)
        picture = directory / "print.pgm"
        # Two columns of distinct ink marks provide real pixels to both encoders.
        picture.write_bytes(b"P5\n64 96\n255\n" + bytes(
            0 if 4 < x % 24 < 10 or (7 < y % 24 < 12 and x % 24 > 4) else 255
            for y in range(96) for x in range(64)
        ))
        block = dict(id="text", sourceText="春夏秋冬", bboxSpace="pixels",
                     bbox=dict(x=0, y=0, w=64, h=96), sourceDirection="vertical")
        observe = dict(id="1", type="observe", pages=[dict(id="page", imagePath=str(picture), blocks=[block])])
        commands = [observe, dict(type="choose", id="2"), dict(type="shutdown")]
        env = {k: v for k, v in os.environ.items() if not k.startswith("MGT_EDITORIAL_FONT_")}
        env.update(MGT_EDITORIAL_FONT_VISION_DEVICE="cpu", OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1",
                   VECLIB_MAXIMUM_THREADS="1")
        result = subprocess.run(
            [str(python), "-I", "-S", "-B", "-u", "-c", entry, str(HERE), str(edition),
             str(edition / "site"), str(directory / "cache"), *([str(external_models)] if external_models else [])],
            input="".join(json.dumps(c) + "\n" for c in commands), capture_output=True,
            env=env, encoding="utf-8", timeout=180,
        )
        if result.returncode:
            raise RuntimeError(result.stderr[-2500:])
        seen, judged = map(json.loads, result.stdout.splitlines())
        if not seen["ok"] or not judged["ok"] or len(judged["choices"]) != 1:
            raise RuntimeError("The Apple Silicon font worker did not complete a chapter.")
        choice, = judged["choices"]
        if (choice["page"], choice["id"], choice["runtimeVersion"], choice["font"], choice["weight"]) != (
                "page", "text", "editorial-reletter-v9", "seoul-namsan", 700):
            raise RuntimeError("Unexpected Apple Silicon font model output.")
        return choice


def prepare(source, output, cache, python, external_models=None):
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise RuntimeError("Build this edition on Apple Silicon with the staged app interpreter.")
    version = subprocess.check_output(
        [str(python), "-I", "-S", "-c", "import platform,sys;print(platform.machine(),*sys.version_info[:2])"],
        text=True,
    ).strip()
    if version != "arm64 3 12":
        raise RuntimeError("The staged app needs an arm64 Python 3.12 interpreter.")
    if output.exists():
        meta = json.loads((output / "edition.json").read_text("utf-8"))
        if (meta["version"], meta["platform"], meta["architecture"]) != (VERSION, "darwin", "arm64"):
            raise ValueError("Existing font edition has an unexpected identity.")
        for name, expected in meta["files"].items():
            if digest(output / name) != expected:
                raise ValueError("Existing font edition checksum mismatch: " + name)
        return smoke(python, output, external_models)
    output.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        stage = Path(work) / VERSION
        stage.mkdir()
        copy_models(source, stage / "model")
        site = stage / "site"
        make_packages(site, cache, apple=True)
        subprocess.run(
            ["node", "-e", "require('./scripts/prepare-mac-runtime.cjs').thinUniversalMachOFiles(process.argv[1]).catch(e=>{console.error(e);process.exitCode=1})", str(site)],
            cwd=ROOT, check=True,
        )
        files = {p.relative_to(stage).as_posix(): digest(p) for p in sorted(stage.rglob("*")) if p.is_file()}
        meta = dict(version=VERSION, platform="darwin", architecture="arm64", files=files)
        (stage / "edition.json").write_text(json.dumps(meta, indent=2) + "\n", "utf-8")
        choice = smoke(python, stage, external_models)
        stage.rename(output)
        return choice


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "models/font-editorial/v9-r2-macos-arm64")
    parser.add_argument("--download-cache", type=Path, default=ROOT / ".tmp/editorial-font-downloads")
    parser.add_argument("--runtime-root", type=Path, default=Path(os.environ.get("MGT_MAC_RUNTIME_ROOT", ROOT / ".tmp/mac-runtime")))
    args = parser.parse_args()
    print(prepare(args.assets, args.output.resolve(), args.download_cache, args.runtime_root.resolve() / "tools/python/bin/python3"))
