"""Read chapter observations and return their font choices to the translation app."""

import json
from itertools import chain
import os
import sys
from pathlib import Path
import onnxruntime as ort
from match_chapter import Matcher
from reletter_style import track_print_collisions

_ort_errors = ort.capi.onnxruntime_pybind11_state
DEVICE_ERRORS = (_ort_errors.EPFail, _ort_errors.Fail, _ort_errors.RuntimeException,
                 _ort_errors.NotImplemented)


def create_matcher(directory):
    if os.environ.get("MGT_EDITORIAL_FONT_VISION_DEVICE") == "auto":
        if sys.platform == "win32" and "DmlExecutionProvider" in ort.get_available_providers():
            os.environ["MGT_EDITORIAL_FONT_VISION_DEVICE"] = "directml"
            try:
                return create_matcher(directory)
            except (RuntimeError, *DEVICE_ERRORS) as error:
                print(f"DirectML initialization failed: {error}", file=sys.stderr, flush=True)
        os.environ["MGT_EDITORIAL_FONT_VISION_DEVICE"] = "cpu"
    if os.environ.get("MGT_EDITORIAL_FONT_REVIEWED_PRINT") == "1":
        from reviewed_print import ReviewedPrintMatcher

        return ReviewedPrintMatcher(directory)
    if os.environ.get("MGT_EDITORIAL_FONT_REPRESENTATIVES") == "1":
        from representative_chapter import RepresentativeChapterMatcher

        return RepresentativeChapterMatcher(directory)
    return Matcher(directory)


def earlier_chapter_choices(matcher, rows, cache, graph, command):
    reference = command.get("reference")
    if cache is None or not reference or matcher.version != "editorial-reletter-v9":
        return rows, matcher.version
    from confirmed_types import VERSION, apply_confirmed, reference_votes

    if graph is not None and graph.is_file():
        from rehearsed_types import VERSION as rehearsed_version, apply_rehearsed

        try:
            chosen, changed = apply_rehearsed(matcher, cache, graph, rows, command)
            return chosen, rehearsed_version if changed else matcher.version
        except (KeyError, ValueError, OSError, RuntimeError, *DEVICE_ERRORS) as error:
            print(f"Previous-page rehearsal unavailable: {error}", file=sys.stderr, flush=True)
    try:
        votes = reference_votes(matcher, cache, reference, command["workId"], command["chapterId"], command["targets"])
        chosen, changed = apply_confirmed(rows, votes, matcher.policy["choices"])
        return chosen, VERSION if changed else matcher.version
    except (KeyError, ValueError, OSError, RuntimeError, *DEVICE_ERRORS) as error:
        print(f"Earlier typography sample unavailable: {error}", file=sys.stderr, flush=True)
        return rows, matcher.version


def main(reference_cache=None, reference_graph=None, worker_assets=Path(__file__).parent):
    model = Path(sys.argv[1]).resolve()
    first_line = sys.stdin.buffer.readline()
    if not first_line:
        return
    first = json.loads(first_line)
    if first.get("type") == "shutdown":
        return
    if reference_cache is not None and first.get("type") == "probe":
        from chapter_print_cache import chapter_record_path
        from thread_tuning import use_recorded_timings

        scope = first.get("workId"), first.get("chapterId")
        if all(scope) and chapter_record_path(reference_cache, scope).is_file():
            use_recorded_timings()
    matcher = create_matcher(model)
    archive = None
    if reference_cache is not None and matcher.version == "editorial-reletter-v9":
        from printed_series import DIGEST, apply_archive, installed_archive, print_candidates

        archive = installed_archive(matcher.policy["choices"], worker_assets)
    pair_digest = caption_digest = context_digest = short_digest = chart_digest = None
    if reference_cache is not None and matcher.version == "editorial-reletter-v9":
        from paired_impressions import DIGEST as PAIR_DIGEST, apply_pairs
        from contrasting_letters import DIGEST as LETTER_DIGEST
        from series_style import file_digest

        letters = worker_assets / "contrasting-letters.npz"
        letter_digest = LETTER_DIGEST if letters.is_file() and file_digest(letters) == LETTER_DIGEST else None

        from caption_evidence import DIGEST as CAPTION_DIGEST

        pair_path = worker_assets / "paired-impressions.npz"
        caption_path = worker_assets / "caption-outlines.npz"
        pair_digest = PAIR_DIGEST if pair_path.is_file() and file_digest(pair_path) == PAIR_DIGEST else None
        caption_digest = CAPTION_DIGEST if caption_path.is_file() and file_digest(caption_path) == CAPTION_DIGEST else None
        from explanation_context import asset_identity
        context_digest = asset_identity(worker_assets)
        from short_printed_lines import DIGEST as SHORT_DIGEST
        short_path = worker_assets / "short-printed-lines.npz"
        short_digest = SHORT_DIGEST if short_path.is_file() and file_digest(short_path) == SHORT_DIGEST else None
        from chart_headings import DIGEST as CHART_DIGEST, load_headings
        chart_digest = CHART_DIGEST if load_headings(worker_assets) is not None else None
    observations = None
    chapter_cache = None
    cached_rows = None
    for command in chain((first,), map(json.loads, sys.stdin.buffer)):
        if command.get("type") == "shutdown":
            return
        try:
            operation = command.get("type")
            scope = (command.get("workId"), command.get("chapterId"))
            if operation == "probe":
                observations = chapter_cache = cached_rows = None
                if (reference_cache is not None and all(scope) and matcher.version == "editorial-reletter-v9"
                        and not os.environ.get("MGT_EDITORIAL_FONT_REFERENCES")):
                    from chapter_print_cache import ChapterPrintCache

                    try:
                        chapter_cache = ChapterPrintCache(reference_cache, model, matcher, command,
                                                         [DIGEST if archive is not None else None,
                                                          pair_digest, letter_digest, caption_digest, context_digest, short_digest, chart_digest])
                        cached_rows = chapter_cache.read()
                    except OSError:
                        chapter_cache = None
                print(json.dumps({"id": command["id"], "ok": True, "hit": cached_rows is not None}), flush=True)
                continue
            if operation == "observe":
                cached_rows = None
                if chapter_cache is not None and not chapter_cache.observe(command["pages"]):
                    chapter_cache = None
                observations = matcher.observations(command, False, observations,
                                                    preserve_horizontal=bool(chapter_cache and chapter_cache.horizontal_body))
                print(json.dumps({"id": command["id"], "ok": True}), flush=True)
                continue
            if chapter_cache is not None and scope != chapter_cache.scope:
                chapter_cache = cached_rows = None
            if operation is None and observations is None:
                observations = matcher.observations(command, False)
            elif operation != "choose" or (observations is None and cached_rows is None):
                raise ValueError("Unexpected editorial chapter operation.")
            if cached_rows is None:
                with track_print_collisions() as alternatives:
                    rows = matcher.styles_from_observations(observations, scope)
                if chapter_cache is not None:
                    native_rows = rows
                    if archive is not None:
                        blocks, _, _, glyphs, _ = observations
                        chapter_cache.print_series, chapter_cache.candidate_series = print_candidates(
                            archive, blocks, glyphs, set(chapter_cache.image_hashes))
                    if pair_digest is not None:
                        rows = apply_pairs(rows, chapter_cache.pages, matcher.policy["choices"],
                                           observations[3] if letter_digest else (), caption_digest,
                                           context_digest if chapter_cache.horizontal_body else None, short_digest, chart_digest,
                                           worker_assets)
                    # Confirmed table and caption matches take priority over source-only alternatives.
                    if alternatives and rows == native_rows:
                        chapter_cache.alternatives = alternatives
                    chapter_cache.store(rows)
            else:
                rows = cached_rows
            rows, version = earlier_chapter_choices(matcher, rows, reference_cache, reference_graph, command)
            if archive is not None and chapter_cache is not None and not command.get("reference"):
                series = chapter_cache.series_for(command.get("preceding"))
                if series is None:
                    rows = chapter_cache.unreviewed_choices(rows)
                else:
                    rows, changed = apply_archive(rows, archive, series, matcher.policy["choices"])
                    if changed:
                        version = "editorial-archived-print-v1"
            observations = chapter_cache = cached_rows = None
            choices = [
                {
                    "page": page,
                    "id": block["id"],
                    "font": style["id"],
                    "weight": style["weight"],
                    "runtimeVersion": version,
                }
                for page, block, style in rows
            ]
            result = {"id": command["id"], "ok": True, "choices": choices}
        except DEVICE_ERRORS as error:
            observations = chapter_cache = cached_rows = None
            result = {"id": command["id"], "ok": False, "error": str(error),
                      "retryOnCpu": os.environ.get("MGT_EDITORIAL_FONT_VISION_DEVICE") == "directml"}
        except (ValueError, KeyError, RuntimeError, OSError) as error:
            observations = chapter_cache = cached_rows = None
            result = {"id": command["id"], "ok": False, "error": str(error)}
        print(json.dumps(result, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    main()
