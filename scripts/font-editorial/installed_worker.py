"""Start the installed worker with its isolated Python dependencies."""

import ctypes
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile


def native_dependency(site, cache, manifest):
    """The upstream OpenBLAS DLL name exceeds the Windows installer's ZIP path limit."""
    name, digest = manifest["blas"]["name"], manifest["blas"]["sha256"]
    if (Path(name).name != name or not name.startswith("libopenblas") or not name.endswith(".dll")
            or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest)):
        raise ValueError("Invalid NumPy DLL identity.")
    directory = cache / digest
    target = directory / name

    def verified(path):
        if not path.is_file():
            return False
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == digest

    if verified(target):
        return target
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory) as work:
        temporary = Path(work) / "blas"
        shutil.copyfile(site / "blas.bin", temporary)
        if not verified(temporary):
            raise ValueError("Bundled NumPy DLL checksum mismatch.")
        try:
            temporary.replace(target)
        except OSError:
            if not verified(target):
                raise
    return target


def main():
    edition, site, cache, *external = map(Path, sys.argv[1:])
    manifest = json.loads((edition / "edition.json").read_text("utf-8"))
    if manifest["version"] != "v9-r2" or manifest["platform"] != sys.platform:
        raise ValueError("Unsupported editorial font edition.")
    if sys.platform == "win32":
        # Keep the exact upstream DLL loaded while NumPy's extension modules use it.
        blas = ctypes.WinDLL(str(native_dependency(site, cache, manifest)))
    elif sys.platform == "darwin" and manifest["architecture"] == "arm64":
        blas = None
    else:
        raise ValueError("Unsupported editorial font platform.")
    sys.path[1:1] = [str(site), str(site / "extras.zip")]
    model_root = external[0] if external else edition
    sys.argv[1:] = [str(model_root / "model")]
    from app_worker import main as run_worker
    import editorial_raster
    from thread_tuning import configure

    from series_print_palette import GALLERY_NAME

    editorial_raster.configure()
    configure(cache, hashlib.sha256((edition / "edition.json").read_bytes()).hexdigest())
    graph = edition.parent / "ppocrv6-print-v1.onnx" if (edition.parent / GALLERY_NAME).is_file() else None
    run_worker(cache, graph, model_root / "worker" if external else Path(__file__).parent)
    del blas


if __name__ == "__main__":
    main()
