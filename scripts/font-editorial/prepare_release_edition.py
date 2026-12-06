"""Prepare native R31 packaging inputs from the same immutable model archive as the app."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import zipfile

from prepare_windows_edition import ROOT, VERSION, acquire, prepare as prepare_windows


def main(mac_python=None):
    release = json.loads((ROOT / "src/main/pipeline/editorialFontRelease.json").read_text("utf-8"))
    cache = ROOT / ".tmp/editorial-font-downloads"
    archive = release["archive"]
    url = f"https://github.com/ucx0204/CarrotMangaTranslator/releases/download/{release['tag']}/{archive['path']}"
    source = acquire(dict(url=url, sha256=archive["sha256"]), cache)
    if source.stat().st_size != archive["bytes"]:
        raise ValueError("Unexpected editorial release archive size.")
    with tempfile.TemporaryDirectory(dir=cache) as temporary, zipfile.ZipFile(source) as package:
        root = Path(temporary)
        # Only the flat model and worker data directories are inputs to the native producer.
        # The archive digest pins all entries. copy_models also verifies its recursive model seals.
        for name in package.namelist():
            if not re.fullmatch(r"(model|worker)/[\w-][\w.-]*", name):
                continue
            target = root / name
            target.parent.mkdir(exist_ok=True)
            with package.open(name) as src, target.open("xb") as dest:
                shutil.copyfileobj(src, dest, 1024 * 1024)
        editions = ROOT / "models/font-editorial"
        if sys.platform == "win32":
            prepare_windows(root / "model", editions / VERSION, cache)
        elif sys.platform == "darwin":
            from prepare_macos_edition import prepare
            runtime = Path(os.environ.get("MGT_MAC_RUNTIME_ROOT", ROOT / ".tmp/mac-runtime"))
            prepare(root / "model", editions / f"{VERSION}-macos-arm64", cache,
                    mac_python or runtime / "tools/python/bin/python3", root)
        else:
            raise RuntimeError("R31 packaging requires Windows x64 or macOS arm64.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mac-python", type=Path,
                        help="arm64 Python 3.12 for a native CI smoke before the app runtime is staged")
    main(parser.parse_args().mac_python)
