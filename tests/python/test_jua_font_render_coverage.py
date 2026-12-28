"""Keep mapped-but-unpainted glyphs from swallowing fallback text."""

from pathlib import Path
import re
import unittest

from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parents[2]


class JuaRenderCoverageTest(unittest.TestCase):
    def check_coverage(self, family, path):
        source = (ROOT / "src/renderer/src/styles/fonts.css").read_text("utf-8")
        faces = re.findall(r"@font-face\s*\{([^}]+)\}", source)
        selected = [face for face in faces if f'font-family: "MGT {family}";' in face]
        self.assertEqual(len(selected), 1)
        descriptor = re.search(r"unicode-range:\s*([^;]+);", selected[0])
        self.assertIsNotNone(descriptor)
        covered = set()
        for item in descriptor.group(1).split(","):
            bounds = item.strip().removeprefix("U+").split("-")
            covered.update(range(int(bounds[0], 16), int(bounds[-1], 16) + 1))

        font_path = ROOT / "src/renderer/src/assets/fonts" / path
        with TTFont(font_path) as font:
            glyph_set = font.getGlyphSet()
            expected = set()
            for codepoint, glyph_name in font.getBestCmap().items():
                pen = BoundsPen(glyph_set)
                glyph_set[glyph_name].draw(pen)
                if pen.bounds is not None or chr(codepoint).isspace() or codepoint < 32:
                    expected.add(codepoint)
        self.assertEqual(covered, expected)
        return covered

    def test_css_keeps_every_outline_and_space_but_excludes_empty_visible_glyphs(self):
        covered = self.check_coverage("Jua", "ko/jua.ttf")
        self.assertTrue(all(ord(char) in covered for char in "주아 가나다 ABC 123!?…"))
        self.assertTrue(all(ord(char) not in covered for char in "—―─·「」갂힣"))
        self.assertTrue(all(ord(char) in covered for char in " \t\n\u00a0\u3000"))

    def test_sans_and_brush_coverage_matches_the_actual_outlines(self):
        for family, path, count in [
            ("Dohyeon", "ko/dohyeon.ttf", 2437),
            ("Chosun Gungseo", "chosun-gungseo.ttf", 2932),
        ]:
            with self.subTest(family=family):
                covered = self.check_coverage(family, path)
                self.assertEqual(len(covered.intersection(range(0xAC00, 0xD7A4))), count)
                self.assertTrue(all(ord(c) in covered for c in "가짱쿵튿 ?…!"))
                self.assertFalse(any(ord(c) in covered for c in "쐭쒹힣"))


if __name__ == "__main__":
    unittest.main()
