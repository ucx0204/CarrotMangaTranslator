//! Fixed 1×512×512 LaMa graph, for the verified Qwen artwork substrate.
//!
//! PyTorch's inverse Fourier export lowers each matrix product to 40 nodes
//! that rediscover the same shapes on every branch. Keep the original
//! products, order of reductions and scale factors. Importantly, the last
//! pair can read the last dimension directly as rows of a transposed GEMM
//! operand. No 64×192×64 array has to be physically transposed there.
//!
//! The loader first verifies the full single-crop file, and verifies the
//! rewritten prefix before installing it. Only that prefix crosses the FFI.
//! All trained tensors, I/O descriptors and the opset stay byte-for-byte
//! in the loader's original buffer. Never try this on a user-provided graph.

use std::collections::HashMap;

const FILE_SIZE: usize = 207_482_607;
const NODE_END: usize = 3_489_071;
const GRAPH: usize = 23;
const NODE_COUNT: usize = 17_472;
const UNITS: usize = 36;
const OPSET_SIZE: usize = 4;

// These are the only new initializers. Int64 reshape targets of the original
// Einsums, in original order (64 bins, 192 planes, 33 unique frequencies).
const FREQ_IN: &str = "carrot.freq.in";
const FREQ_OUT: &str = "carrot.freq.out";
const ROW_IN: &str = "carrot.row.in";
const ROW_OUT: &str = "carrot.row.out";

// Field 5, AttributeProto { name: "transB", i: 1, type: INT }.
const TRANS_B: &[u8] = b"\x2a\x0d\x0a\x06transB\x18\x01\xa0\x01\x02";
const UNIT: &str = "/convg2g/fu/";

// This is deliberately a reader only for the wire layout of this export.
// Each NodeProto fits in 417 bytes. Lengths and strings are checked before
// deriving slices, including in the absence of the host digest check.
fn field<'a>(src: &mut &'a [u8], tag: u8) -> Option<&'a [u8]> {
    let rest = src.strip_prefix(&[tag])?;
    let (&low, rest) = rest.split_first()?;
    let (count, rest) = if low < 128 {
        (usize::from(low), rest)
    } else {
        let (&high, tail) = rest.split_first()?;
        if high == 0 || high > 3 {
            return None;
        }
        (usize::from(low & 127) + (usize::from(high) << 7), tail)
    };
    let (bytes, tail) = rest.split_at_checked(count)?;
    *src = tail;
    Some(bytes)
}

fn text<'a>(src: &mut &'a [u8], tag: u8) -> Option<&'a str> {
    std::str::from_utf8(field(src, tag)?).ok()
}

fn integer(bytes: &mut Vec<u8>, mut value: usize) {
    while value >= 128 {
        bytes.push((value as u8) | 0x80);
        value >>= 7;
    }
    bytes.push(value as u8);
}

fn message(dst: &mut Vec<u8>, tag: u8, content: &[u8]) {
    dst.push(tag);
    integer(dst, content.len());
    dst.extend_from_slice(content);
}

fn initializer(dst: &mut Vec<u8>, name: &str, dims: &[usize]) {
    let mut tensor = vec![8, dims.len() as u8, 16, 7]; // dims: [rank], INT64
    for &dim in dims {
        tensor.push(7 << 3);
        integer(&mut tensor, dim);
    }
    message(&mut tensor, 66, name.as_bytes());
    message(dst, 42, &tensor);
}

#[derive(Clone, Copy)]
struct Node<'a> {
    args: [&'a str; 5],
    count: usize,
    name: &'a str,
    output: &'a str,
    op: &'a str,
    attributes: &'a [u8],
}

impl<'a> Node<'a> {
    fn read(src: &mut &'a [u8]) -> Option<Self> {
        let mut body = field(src, 10)?;
        let mut args = [""; 5];
        let mut count = 0;
        while body.first() == Some(&10) {
            *args.get_mut(count)? = text(&mut body, 10)?;
            count += 1;
        }
        let output = text(&mut body, 18)?;
        let name = text(&mut body, 26)?;
        let op = text(&mut body, 34)?;
        let attributes = body;
        while !body.is_empty() {
            field(&mut body, 42)?;
        }
        if name.is_empty() || output.is_empty() || op.is_empty() {
            return None;
        }
        Some(Self {
            args,
            count,
            name,
            output,
            op,
            attributes,
        })
    }

    fn binary(&self, op: &'static str, a: &'a str, b: &'a str) -> Self {
        Self {
            args: [a, b, "", "", ""],
            count: 2,
            op,
            attributes: if op == "Gemm" { TRANS_B } else { &[] },
            ..*self
        }
    }

    fn emit(&self, dst: &mut Vec<u8>, scratch: &mut Vec<u8>) {
        scratch.clear();
        for arg in &self.args[..self.count] {
            message(scratch, 10, arg.as_bytes());
        }
        message(scratch, 18, self.output.as_bytes());
        message(scratch, 26, self.name.as_bytes());
        message(scratch, 34, self.op.as_bytes());
        scratch.extend_from_slice(self.attributes);
        message(dst, 10, scratch);
    }
}

#[derive(Eq, PartialEq, Hash)]
struct Expression<'a> {
    op: &'a str,
    args: Vec<&'a str>,
    attributes: &'a [u8],
}

#[derive(Default)]
struct Graph<'a> {
    expressions: HashMap<Expression<'a>, &'a str>,
    alias: HashMap<&'a str, &'a str>,
    scratch: Vec<u8>,
    bytes: Vec<u8>,
    count: usize,
}

impl<'a> Graph<'a> {
    fn append(&mut self, mut node: Node<'a>) {
        for arg in &mut node.args[..node.count] {
            if let Some(&source) = self.alias.get(arg) {
                *arg = source;
            }
        }
        if !matches!(
            node.op,
            "Conv" | "ConvTranspose" | "BatchNormalization" | "Relu"
        ) {
            use std::collections::hash_map::Entry;
            let mut key = Expression {
                op: node.op,
                args: node.args[..node.count].to_vec(),
                attributes: node.attributes,
            };
            // Only the fixed Fourier units have this property. Their weights
            // differ, but each position within a unit has the same shape in
            // all 36 of them. Share the shape, not the image-dependent value.
            if node.op == "Shape"
                && let Some((_, slot)) = node.name.split_once(UNIT)
            {
                key.op = "FourierShape";
                key.args = vec![slot];
            }
            match self.expressions.entry(key) {
                Entry::Occupied(entry) => {
                    self.alias.insert(node.output, *entry.get());
                    return;
                }
                Entry::Vacant(entry) => {
                    entry.insert(node.output);
                }
            }
        }
        node.emit(&mut self.bytes, &mut self.scratch);
        self.count += 1;
    }

    fn multiply(&mut self, group: &[Node<'a>], input: &'a str, rows: bool) -> Option<()> {
        let factor = group[16].args[0];
        let product = group[37];
        let target = group[39];
        if group[0].op != "Transpose"
            || group[16].op != "Reshape"
            || product.op != "Einsum"
            || target.op != "Reshape"
            || !factor.contains(UNIT)
            || !(factor.contains("/Cos") || factor.contains("/Sin"))
        {
            return None;
        }
        let (op, shape) = if rows {
            ("Gemm", ROW_OUT)
        } else {
            ("MatMul", FREQ_OUT)
        };
        self.append(product.binary(op, factor, input));
        self.append(target.binary("Reshape", product.output, shape));
        Some(())
    }

    fn frequency(&mut self, nodes: &[Node<'a>]) -> Option<()> {
        let mut columns = [""; 2];
        for (pair, start) in [0, 40, 81, 121].into_iter().enumerate() {
            let group = &nodes[start..start + 40];
            // The real and imaginary products reuse the two source columns.
            if pair < 2 {
                let transpose = group[0];
                self.append(transpose);
                let view = group[8].binary("Reshape", transpose.output, FREQ_IN);
                self.append(view);
                columns[pair] = view.output;
            } else if group[0].args[0] != nodes[40 * (pair % 2)].args[0] {
                return None;
            }
            self.multiply(group, columns[pair % 2], false)?;
            if pair == 1 {
                if nodes[80].op != "Sub" {
                    return None;
                }
                self.append(nodes[80]);
            }
        }
        Some(())
    }

    fn rows(&mut self, nodes: &[Node<'a>]) -> Option<()> {
        for group in nodes.as_chunks::<40>().0 {
            let view = group[8].binary("Reshape", group[0].args[0], ROW_IN);
            self.append(view);
            self.multiply(group, view.output, true)?;
        }
        Some(())
    }
}

fn block<'a>(source: &mut &'a [u8], first: Node<'a>, count: usize) -> Option<Vec<Node<'a>>> {
    let mut nodes = Vec::with_capacity(count);
    nodes.push(first);
    for _ in 1..count {
        nodes.push(Node::read(source)?);
    }
    Some(nodes)
}

/// Output is the new ModelProto prefix length. The caller joins that slice
/// to the original GraphProto suffix without copying the weight data.
pub fn repack(size: usize, source: &[u8], output: &mut [u8]) -> Option<usize> {
    if size != FILE_SIZE
        || source.len() != NODE_END
        || output.len() != NODE_END
        || !source.starts_with(b"\x08\x08\x12\x07pytorch\x1a\x052.7.0\x3a\xd4\xdd\xf7\x62")
    {
        return None;
    }
    let mut rest = &source[GRAPH..];
    let mut graph = Graph::default();
    let mut count = 0;
    let mut units = 0;
    let mut in_unit = false;
    while !rest.is_empty() {
        let node = Node::read(&mut rest)?;
        let slot = node.name.split_once(UNIT).map(|(_, slot)| slot);
        count += match slot {
            Some("Transpose_2") if !in_unit => {
                graph.frequency(&block(&mut rest, node, 161)?)?;
                in_unit = true;
                161
            }
            Some("Transpose_8") if in_unit => {
                graph.rows(&block(&mut rest, node, 80)?)?;
                in_unit = false;
                units += 1;
                80
            }
            _ => {
                graph.append(node);
                1
            }
        };
        if count > NODE_COUNT {
            return None;
        }
    }
    if in_unit || units != UNITS || count != NODE_COUNT || graph.count != 3059 {
        return None;
    }
    for (name, dims) in [
        (FREQ_IN, &[64, 6336][..]),
        (FREQ_OUT, &[64, 1, 192, 33]),
        (ROW_IN, &[12288, 64]),
        (ROW_OUT, &[64, 1, 192, 64]),
    ] {
        initializer(&mut graph.bytes, name, dims);
    }
    let graph_len = graph.bytes.len() + (size - NODE_END - OPSET_SIZE);
    let mut header = source[..GRAPH - 4].to_vec();
    integer(&mut header, graph_len);
    let end = GRAPH + graph.bytes.len();
    if header.len() != GRAPH || end >= NODE_END {
        return None;
    }
    output[..GRAPH].copy_from_slice(&header);
    output[GRAPH..end].copy_from_slice(&graph.bytes);
    Some(end)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn operation<'a>(id: &'a str, op: &'a str, input: &'a str) -> Node<'a> {
        Node {
            args: [input, "", "", "", ""],
            count: 1,
            name: id,
            output: id,
            op,
            attributes: &[],
        }
    }

    #[test]
    fn equal_expressions_are_shared_but_activations_are_not() {
        let mut graph = Graph::default();
        for (group, x) in [("first", "a"), ("other", "b")] {
            let mut shape = operation(group, "Shape", x);
            shape.name = if x == "a" {
                "/a/convg2g/fu/Shape_3"
            } else {
                "/b/convg2g/fu/Shape_3"
            };
            graph.append(shape);
        }
        graph.append(operation("t1", "Cos", "first"));
        graph.append(operation("t2", "Cos", "other"));
        graph.append(operation("f1", "Relu", "a"));
        graph.append(operation("f2", "Relu", "b"));
        graph.append(operation("image", "Mul", "f2").binary("Mul", "f2", "t2"));
        assert_eq!(graph.count, 5);
        let mut read = &graph.bytes[..];
        for _ in 0..4 {
            Node::read(&mut read).unwrap();
        }
        let image = Node::read(&mut read).unwrap();
        assert_eq!(&image.args[..2], &["f2", "t1"]);
        assert!(read.is_empty());
    }

    #[test]
    fn transpose_flag_round_trips_and_invalid_records_are_rejected() {
        let mut bytes = Vec::new();
        operation("gemm", "Einsum", "x")
            .binary("Gemm", "cos", "image")
            .emit(&mut bytes, &mut Vec::new());
        let mut input = bytes.as_slice();
        assert_eq!(Node::read(&mut input).unwrap().attributes, TRANS_B);
        for n in 0..bytes.len() {
            assert!(Node::read(&mut &bytes[..n]).is_none());
        }
        let mut scratch = [22; 32];
        assert!(repack(FILE_SIZE, &bytes, &mut scratch).is_none());
        assert_eq!(scratch, [22; 32]);
    }
}
