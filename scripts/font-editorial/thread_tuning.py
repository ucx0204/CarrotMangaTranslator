"""Measure the installed CPU encoders on this host, one session at a time."""

from contextlib import closing
import hashlib
import json
import math
import os
import platform
from statistics import median
from time import perf_counter

import numpy as np
import onnxruntime as ort

from inference_options import session_options

try:
    import sqlite3
except ImportError:
    sqlite3 = None
_database = None
_device = None
_remaining = 0


def configure(cache, edition_digest):
    global _database, _device, _remaining
    _database = cache / "cpu-font-timing.sqlite3"
    _device = [
        "encoder-probe-v1", edition_digest, platform.system(), platform.machine(),
        os.environ.get("MGT_EDITORIAL_FONT_CPU_MODEL") or platform.processor(),
        ort.__version__,
    ]
    # Only tuning consumes this allowance. Later jobs can finish a slow first pass.
    _remaining = 2.0


def candidates(count, start, glyph):
    sizes = [start, max(1, count // 2), max(1, count // 4), count]
    if glyph or count <= 8:
        sizes.extend((1, 2, 4))
    if count > 8:
        sizes.extend((4, 8))
    return list(dict.fromkeys(n for n in sizes if 1 <= n <= count))


def use_recorded_timings():
    global _remaining
    _remaining = 0


def fastest(samples, fallback):
    if not samples:
        return fallback
    cutoff = min(samples.values()) * 1.05
    return min(n for n, elapsed in samples.items() if elapsed <= cutoff)


def probe_inputs(name):
    # Use normal production tensor dimensions, independent of the user's pages.
    rng = np.random.default_rng(9317)
    if name == "glyphdna.onnx":
        return {
            "img": rng.standard_normal((3, 1, 40, 160), dtype=np.float32),
            "cols": np.full(3, 20, np.int64),
        }
    vision = name == "vision.onnx"
    positions, width = (144, 1536) if vision else (400, 256)
    return {
        "patches" if vision else "gray": rng.standard_normal((2, positions, width), dtype=np.float32),
        "mass": np.full((2, positions), 1 / positions, np.float32),
    }


def measure(path, threads, inputs):
    session = ort.InferenceSession(str(path), session_options(threads=threads),
                                   providers=["CPUExecutionProvider"])
    session.run(None, inputs)
    durations = []
    measuring = perf_counter()
    for _ in range(3):
        started = perf_counter()
        session.run(None, inputs)
        durations.append(perf_counter() - started)
        if perf_counter() - measuring >= 0.4:
            break
    return median(durations)


def cpu_encoder_options(path):
    global _remaining
    initial = session_options(parallel_encoder=True)
    seed = initial.intra_op_num_threads
    try:
        count = int(os.environ.get("MGT_EDITORIAL_FONT_PROCESSORS") or 1)
    except ValueError:
        return initial
    if _database is None or sqlite3 is None or count <= 1:
        return initial

    sizes = candidates(count, seed, path.name == "glyphdna.onnx")
    key = hashlib.sha256(json.dumps([_device, path.name, count, sizes]).encode()).hexdigest()
    samples = {}
    try:
        _database.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(_database, timeout=0)) as db:
            db.execute("CREATE TABLE IF NOT EXISTS samples "
                       "(profile TEXT, threads INTEGER, elapsed REAL, PRIMARY KEY(profile, threads))")
            for n, elapsed in db.execute("SELECT threads, elapsed FROM samples WHERE profile=?", (key,)):
                if n in sizes and isinstance(elapsed, (int, float)) and math.isfinite(elapsed) and elapsed > 0:
                    samples[n] = elapsed
            inputs = None
            for n in sizes:
                if n in samples or _remaining <= 0:
                    continue
                # Competing app instances can immediately use their current best setting.
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT elapsed FROM samples WHERE profile=? AND threads=?", (key, n)).fetchone()
                if row is not None and isinstance(row[0], (int, float)) and math.isfinite(row[0]) and row[0] > 0:
                    samples[n] = row[0]
                    db.commit()
                    continue
                started = perf_counter()
                try:
                    if inputs is None:
                        inputs = probe_inputs(path.name)
                    elapsed = measure(path, n, inputs)
                finally:
                    _remaining -= perf_counter() - started
                db.execute("INSERT OR REPLACE INTO samples VALUES (?,?,?)", (key, n, elapsed))
                db.commit()
                samples[n] = elapsed
    except Exception:
        # Cache or optional probe failure must not prevent the real model from running.
        pass
    return session_options(threads=fastest(samples, seed))
