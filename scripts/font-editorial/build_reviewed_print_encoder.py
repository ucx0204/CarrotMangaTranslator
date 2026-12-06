"""Extract the reviewed font profile's print encoder from the pinned official PP-OCRv6 ONNX model."""

import argparse
import hashlib
import os
from pathlib import Path

import onnx
from onnx import helper

from reviewed_print import ENCODER_HASH, OUTPUTS
from reviewed_print_reference import staged_file
from series_style import file_digest


SOURCE_HASH = "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634"


def build(source, target):
    if file_digest(source) != SOURCE_HASH:
        raise ValueError("Expected the pinned PP-OCRv6 small recognition model.")
    original = onnx.load(source)
    needed = set(OUTPUTS)
    nodes = []
    for node in reversed(original.graph.node):
        if needed.intersection(node.output):
            needed.update(node.input)
            nodes.append(node)
    graph = helper.make_graph(
        nodes[::-1], "printed_stroke_measurement", list(original.graph.input),
        [helper.make_tensor_value_info(name, onnx.TensorProto.FLOAT, [None] * 4) for name in OUTPUTS],
        [value for value in original.graph.initializer if value.name in needed],
    )
    model = helper.make_model(graph, opset_imports=original.opset_import, ir_version=original.ir_version)
    onnx.checker.check_model(model)
    encoded = model.SerializeToString()
    if hashlib.sha256(encoded).hexdigest() != ENCODER_HASH:
        raise ValueError("The derived encoder differs from the runtime's expected graph.")
    target.parent.mkdir(parents=True, exist_ok=True)
    with staged_file(target.parent) as stage:
        stage.write_bytes(encoded)
        try:
            os.link(stage, target)
        except FileExistsError:
            if file_digest(target) != ENCODER_HASH:
                raise ValueError("The destination already contains a different file.") from None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.source, args.output)
