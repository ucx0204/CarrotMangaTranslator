"""Optional CPU geometry from the raster library shipped with the application."""

import ctypes
import sys
from pathlib import Path

import cv2
import numpy as np

_raster = None
_HEADER = 6 * 4 + 1
_CELL = 5
_MAX_CELLS = 512


def load(worker_dir):
    """Resolve only the sibling application runtime, never model or chapter files."""
    if sys.platform not in ("win32", "darwin"):
        return None
    worker = Path(worker_dir).resolve()
    if worker.name == "font-editorial-worker":
        base = worker.parent
    elif worker.name == "font-editorial" and worker.parent.name == "scripts":
        base = worker.parents[1] / "out"
    else:
        return None
    name = "carrot_raster.dll" if sys.platform == "win32" else "libcarrot_raster.dylib"
    try:
        lib = ctypes.CDLL(str(base / "app-runtime" / name))
        abi = lib.carrot_raster_abi
        abi.argtypes = []
        abi.restype = ctypes.c_uint32
        if abi() not in (15, 16, 17, 18):
            return None
        regions = lib.carrot_editorial_regions
        impressions = lib.carrot_editorial_impressions
        strokes = lib.carrot_editorial_strokes
    except (OSError, AttributeError):
        return None
    regions.argtypes = [ctypes.c_size_t] + [ctypes.c_void_p, ctypes.c_size_t] * 5
    regions.restype = ctypes.c_int32
    impressions.argtypes = [ctypes.c_size_t] + [ctypes.c_void_p, ctypes.c_size_t] * 4
    impressions.restype = ctypes.c_int32
    strokes.argtypes = impressions.argtypes
    strokes.restype = ctypes.c_int32
    return lib


def configure():
    global _raster
    _raster = load(Path(__file__).parent)


def available():
    return _raster is not None


def regions(mask, gray, letters):
    if (_raster is None or mask.ndim != 2 or gray.shape != mask.shape
            or mask.dtype != np.uint8 or gray.dtype != np.uint8
            or not mask.flags.c_contiguous or not gray.flags.c_contiguous
            or not 0 < letters <= 0xFFFFFFFF):
        return None
    plan = np.array([letters], np.uint32)
    boxes = np.empty(_HEADER + _CELL * _MAX_CELLS, np.uint32)
    levels = np.empty(4, np.float64)
    count = _raster.carrot_editorial_regions(
        mask.shape[1],
        mask.ctypes.data, mask.size,
        gray.ctypes.data, gray.size,
        plan.ctypes.data, plan.size,
        boxes.ctypes.data, boxes.size,
        levels.ctypes.data, levels.size,
    )
    if not 0 <= count <= _MAX_CELLS or int(boxes[_HEADER - 1]) > count:
        return None
    patches = boxes[:_HEADER - 1].reshape(-1, 4).tolist()
    vertical = int(boxes[_HEADER - 1])
    cells = boxes[_HEADER:_HEADER + _CELL * count].reshape(-1, _CELL).tolist()
    return patches, (cells[:vertical], cells[vertical:]), levels


def impressions(mask, letters):
    if (_raster is None or mask.ndim != 2 or mask.dtype != np.uint8
            or not mask.flags.c_contiguous or not 0 < letters <= 180):
        return None
    plan = np.array([letters], np.uint32)
    boxes = np.empty((2, letters, 4), np.uint32)
    costs = np.empty(2, np.float64)
    flags = _raster.carrot_editorial_impressions(
        mask.shape[1],
        mask.ctypes.data, mask.size,
        plan.ctypes.data, plan.size,
        boxes.ctypes.data, boxes.size,
        costs.ctypes.data, costs.size,
    )
    if not 0 <= flags <= 3:
        return None
    return {
        vertical: (costs[i], boxes[i].tolist())
        for i, vertical in enumerate((True, False)) if flags & (1 << i)
    }


def stroke_features(tile, mask):
    if (_raster is None or mask.ndim != 2 or mask.dtype != np.uint8
            or tile.dtype != np.uint8 or mask.shape != tile.shape
            # Preserve NumPy reduction order for column-major inputs.
            or abs(tile.strides[0]) < abs(tile.strides[1])
            or not mask.flags.c_contiguous or tile.size > 8192 or max(tile.shape) > 256):
        return None
    image = np.ascontiguousarray(tile)
    padded = cv2.copyMakeBorder(mask, 2, 2, 2, 2, cv2.BORDER_CONSTANT)
    distance = cv2.distanceTransform(padded, cv2.DIST_L2, 5)
    features = np.empty(20, np.float64)
    count = _raster.carrot_editorial_strokes(
        image.shape[1],
        image.ctypes.data, image.size,
        mask.ctypes.data, mask.size,
        distance.ctypes.data, distance.size,
        features.ctypes.data, features.size,
    )
    if count == 0:
        return []
    return features.tolist() if count == features.size else None
