import hashlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
from installed_worker import native_dependency


class InstalledFontWorkerTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.site = Path(temporary.name)
        self.source = self.site / "blas.bin"
        self.source.write_bytes(b"verified upstream bytes")
        self.cache = self.site / "사용자 데이터"
        self.manifest = {"blas": {"name": "libopenblas-test.dll",
                                  "sha256": hashlib.sha256(self.source.read_bytes()).hexdigest()}}

    def load(self):
        return native_dependency(self.site, self.cache, self.manifest)

    def test_concurrent_first_start_and_warm_reuse(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            starts = [pool.submit(self.load) for _ in range(2)]
            paths = [start.result() for start in starts]
        self.assertEqual(paths[0], paths[1])
        self.assertEqual(paths[0].read_bytes(), self.source.read_bytes())
        self.source.unlink()
        self.assertEqual(self.load(), paths[0])

    def test_repairs_damaged_cache_and_rejects_a_damaged_source(self):
        path = self.load()
        path.write_bytes(b"truncated")
        self.load()
        self.assertEqual(path.read_bytes(), self.source.read_bytes())
        self.source.write_bytes(b"modified")
        path.unlink()
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.load()
        self.assertFalse(path.exists())

    def test_rejects_nonlocal_dll_name(self):
        self.manifest["blas"]["name"] = "../libopenblas-test.dll"
        with self.assertRaisesRegex(ValueError, "identity"):
            self.load()
