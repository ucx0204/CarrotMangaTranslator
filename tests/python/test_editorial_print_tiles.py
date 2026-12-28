from io import BytesIO
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/font-editorial"))
from optical_style import OpticalStyle, PackedPrintTiles, PrintAtlas


class EditorialPrintTilesTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "atlas.npz"

    def test_sparse_scans_match_the_dense_atlas_across_chunk_boundaries(self):
        rng = np.random.default_rng(729)
        codes = np.arange(0x3400, 0x3400 + 521, dtype=np.int32)
        aspects = rng.standard_normal((len(codes), 7)).astype(np.float32)
        aspects[aspects < .15] = np.nan
        aspects[0] = np.nan
        aspects[1] = np.inf
        aspects[2] = .1
        aspects[-1] = [.25, np.nan, np.nan, np.nan, np.nan, np.nan, -.5]
        tiles = rng.integers(0, 256, (*aspects.shape, 24, 24), dtype=np.uint8)
        np.savez_compressed(self.path, codes=codes, aspects=aspects, tiles=tiles)
        actual = PrintAtlas(self.path)
        self.path.unlink()

        # Evaluate the same dense lookup used by the original R31 reader.
        reference = object.__new__(PrintAtlas)
        reference.index = {int(code): i for i, code in enumerate(codes)}
        reference.aspects, reference.tiles = aspects, tiles
        reference.face_count = aspects.shape[1]
        self.assertEqual(actual.face_count, reference.face_count)
        for i, code in enumerate(codes):
            valid = np.flatnonzero(np.isfinite(aspects[i]))
            np.testing.assert_array_equal(actual.tiles[i, valid], tiles[i, valid])
            if i in (0, 1, 2, 255, 256, 511, 512, 520):
                for before, after in zip(reference.scan_variants(code), actual.templates(code), strict=True):
                    np.testing.assert_array_equal(after, before)

    def test_empty_atlas_keeps_no_tile_payload(self):
        valid = np.zeros((259, 4), dtype=bool)
        stream = BytesIO()
        np.save(stream, np.ones((*valid.shape, 24, 24), np.uint8))
        stream.seek(0)
        tiles = PackedPrintTiles(stream, valid)
        self.assertEqual(tiles.pixels.shape, (1, 24, 24))
        self.assertFalse(tiles[258].any())

    def test_rejects_incompatible_or_incomplete_tiles(self):
        valid = np.ones((3, 4), dtype=bool)
        tiles = np.zeros((*valid.shape, 24, 24), np.uint8)

        def encoded(array, version=(1, 0)):
            stream = BytesIO()
            np.lib.format.write_array(stream, array, version=version)
            return stream.getvalue()

        for data in (encoded(tiles[:-1]), encoded(tiles.astype(np.float32)),
                     encoded(np.asfortranarray(tiles)), encoded(tiles, (2, 0)),
                     encoded(tiles)[:-1], encoded(tiles) + b"unexpected"):
            with self.assertRaises(ValueError):
                PackedPrintTiles(BytesIO(data), valid)

    @patch("optical_style.PaletteStyle.__init__", return_value=None)
    def test_model_verification_is_eager_even_when_the_chapter_cache_skips_decoding(self, _base):
        directory = self.path.parent
        atlas = directory / "japanese-print-atlas.npz"
        forest = directory / "optical-forest.npz"
        palette = directory / "palette-manifest.json"
        np.savez_compressed(atlas, codes=[1], aspects=np.zeros((1, 3)),
                            tiles=np.zeros((1, 3, 24, 24), np.uint8))
        np.savez_compressed(forest, classes=np.arange(3))
        palette.write_text("{}", encoding="utf8")
        files = {p.name: sha256(p.read_bytes()).hexdigest() for p in (atlas, forest, palette)}
        (directory / "optical-manifest.json").write_text(
            json.dumps(dict(version=OpticalStyle.version, files=files, blend=.5)), encoding="utf8"
        )
        with patch("optical_style.np.load", wraps=np.load) as decode:
            model = OpticalStyle(directory)
            decode.assert_not_called()
            self.assertIs(model.optical_atlas, model.optical_atlas)
            self.assertIs(model.optical_forest, model.optical_forest)
            self.assertEqual(decode.call_count, 2)
        atlas.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Optical model checksum mismatch"):
            OpticalStyle(directory)
