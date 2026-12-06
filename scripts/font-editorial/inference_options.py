"""Configure CPU inference without keeping idle worker threads spinning."""

import os

import onnxruntime as ort


def session_options(*, parallel_encoder=False, threads=None):
    options = ort.SessionOptions()
    if parallel_encoder and threads is None:
        try:
            requested = int(os.environ.get("MGT_EDITORIAL_FONT_ENCODER_THREADS", "1"))
            threads = max(1, min(requested, os.cpu_count() or 1))
        except ValueError:
            pass
    options.intra_op_num_threads = threads or 1
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.add_session_config_entry("session.inter_op.allow_spinning", "0")
    return options
