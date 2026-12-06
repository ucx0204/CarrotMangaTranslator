"""Launch general translation with the local whole-chapter font matcher."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys


def directml_python(current):
    interpreters = (
        Path(sys.executable),
        current / "directml" / "venv" / "Scripts" / "python.exe",
    )
    probe = (
        "import onnxruntime as ort, sys; "
        "sys.exit('DmlExecutionProvider' not in ort.get_available_providers())"
    )
    for interpreter in dict.fromkeys(interpreters):
        if interpreter.is_file() and subprocess.run(
            [str(interpreter), "-E", "-s", "-c", probe],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ).returncode == 0:
            return str(interpreter)
    return None


def check_worker(python, assets, env):
    return subprocess.run(
        [
            python, "-E", "-s", "-B", "-c",
            "from pathlib import Path; import sys; from app_worker import create_matcher; "
            "create_matcher(Path(sys.argv[1]))",
            str(assets),
        ],
        cwd=Path(__file__).resolve().parent,
        env=env,
    ).returncode


def main():
    root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__)
    experiments = root / "artifacts" / "experiments"
    current = experiments / "font-editorial-20261203"
    profiles = {
        "glyph": experiments / "font-editorial-20261202",
        "print": current / "cpu-print-v2",
        "sequence": current / "cpu-sequence-v3-r3",
        "vision": current / "cpu-vision-v4",
        "series": current / "cpu-series-v5",
        "palette": current / "cpu-palette-v6-r1",
        "optical": current / "cpu-optical-v7-r1",
        "impression": current / "cpu-impression-v8-r1",
        "reletter": current / "cpu-reletter-v9-r1",
        "representative": current / "cpu-reletter-v9-r1",
        "reviewed": current / "cpu-reletter-v9-r1",
    }
    locations = parser.add_mutually_exclusive_group()
    locations.add_argument("--profile", choices=profiles, default="reletter")
    locations.add_argument(
        "--assets", type=Path, help="Extracted editorial model package"
    )
    parser.add_argument(
        "--references", type=Path, help="Local directory of reviewed earlier chapters"
    )
    parser.add_argument(
        "--vision-device", choices=("auto", "cpu", "directml"), default="auto",
        help="The reletter profile uses DirectML on Windows when available. CPU works on other platforms.",
    )
    parser.add_argument(
        "--page-backend", choices=("cpu", "wasm", "dml"),
        help="Page font inference follows the chapter device unless explicitly selected.",
    )
    args = parser.parse_args()
    assets = (args.assets or profiles[args.profile]).resolve(strict=True)
    if (
        args.vision_device == "directml"
        and not (assets / "vision-manifest.json").is_file()
    ):
        parser.error("DirectML requires a package containing the visual encoder.")
    if args.page_backend == "dml" and sys.platform != "win32":
        parser.error("The DirectML page backend requires Windows.")
    node = shutil.which("node")
    if not node:
        parser.error("Node.js is required to launch the development app.")
    python = sys.executable
    device = "cpu"
    auto_reletter = args.vision_device == "auto" and (assets / "reletter-manifest.json").is_file()
    if args.vision_device == "directml" or (auto_reletter and sys.platform == "win32"):
        accelerated = directml_python(current) if sys.platform == "win32" else None
        if accelerated:
            python, device = accelerated, "directml"
        elif args.vision_device == "directml":
            parser.error("DirectML requires a Windows Python environment with requirements-directml.txt.")
    env = dict(os.environ, MGT_EDITORIAL_FONT_ASSETS=str(assets))
    env["MGT_EDITORIAL_FONT_PAGE_SOUNDS"] = "1" if (assets / "reletter-manifest.json").is_file() else "0"
    env["MGT_EDITORIAL_FONT_REPRESENTATIVES"] = "1" if args.profile in ("representative", "reviewed") else "0"
    env["MGT_EDITORIAL_FONT_REVIEWED_PRINT"] = "1" if args.profile == "reviewed" else "0"
    env["MGT_EDITORIAL_FONT_VISION_DEVICE"] = device
    status = check_worker(python, assets, env)
    if status and auto_reletter and device == "directml":
        print("DirectML model initialization failed. Trying the CPU font matcher.", file=sys.stderr)
        # This interpreter has the full matcher dependencies even when the launcher uses system Python.
        device = env["MGT_EDITORIAL_FONT_VISION_DEVICE"] = "cpu"
        status = check_worker(python, assets, env)
    if status:
        return status
    env["MGT_EDITORIAL_FONT_PYTHON"] = python
    env["MANGA_TRANSLATOR_FONT_MATCHING_BACKEND"] = args.page_backend or (
        "dml" if device == "directml" else "cpu"
    )
    env.setdefault("MANGA_TRANSLATOR_FONT_MATCHING_THREADS", "1")
    if args.references:
        env["MGT_EDITORIAL_FONT_REFERENCES"] = str(args.references.resolve(strict=True))
    return subprocess.call([node, str(root / "scripts/dev.cjs")], cwd=root, env=env)


if __name__ == "__main__":
    sys.exit(main())
