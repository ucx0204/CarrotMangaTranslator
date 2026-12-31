// Dedicated child for the pinned stable-diffusion.cpp C API. The parent
// watches this PID and can release the device even during a blocking C call.
const fs = require("node:fs");
const { dirname } = require("node:path");
const { on } = require("node:events");
const { createInterface } = require("node:readline");
const koffi = require(process.env.CARROT_QWEN_KOFFI || "koffi");
const { PNG } = require(process.env.CARROT_QWEN_PNG || "pngjs");
/** @type {typeof import("../runtimeSupport/nativeModelPng") | undefined} */
const modelPng = process.env.CARROT_QWEN_RASTER
  ? require(process.env.CARROT_QWEN_RASTER)
  : undefined;
/** @typedef {Record<string, string | boolean | number>} Options */
/** @typedef {{width:number, height:number}} Size */
/** @typedef {{path:string, multiplier:number, is_high_noise:boolean}} Lora */
/** @typedef {ReturnType<typeof bindLibrary>} Api */
/** @param {string} path */
function bindLibrary(path) {
  process.chdir(dirname(path));
  const lib = koffi.load(path);
  koffi.struct("sd_lora_t", {
    is_high_noise: "bool",
    multiplier: "float",
    path: "str",
  });
  return Object.fromEntries(
    [
      "void *sd_ctx_opt_create()",
      "void *sd_img_gen_opt_create()",
      "void sd_opt_free(void *)",
      "const char *sd_get_last_error()",
      "int sd_opt_set_bool(void *, const char *, bool)",
      "int sd_opt_set_string(void *, const char *, const char *)",
      "int sd_opt_set_int(void *, const char *, int64_t)",
      "int sd_opt_set_float(void *, const char *, double)",
      "int sd_opt_set_tensors(void *, const char *, void **, size_t)",
      "int sd_opt_set_loras(void *, const char *, sd_lora_t *, size_t)",
      "int sd_ctx_create(void *, _Out_ void **)",
      "void sd_ctx_free(void *)",
      "void *sd_tensor_create(int, size_t, int64_t *, void *, size_t)",
      "void sd_tensor_free(void *)",
      "int64_t sd_tensor_dim(void *, size_t)",
      "size_t sd_tensor_byte_size(void *)",
      "void *sd_tensor_data(void *)",
      "int sd_generate_image(void *, void *, _Out_ void **)",
      "void *sd_result_get_image(void *, size_t)",
      "void sd_result_free(void *)",
    ].map((signature) => {
      const name = signature.slice(
        signature.indexOf("sd_") + 3,
        signature.indexOf("("),
      );
      return [name, lib.func(signature)];
    }),
  );
}

/** @param {Api} api @param {number} status */
function check(api, status) {
  if (status !== 0) {
    const detail = api.get_last_error();
    throw new Error(
      status === 6
        ? `Out of memory: ${detail}`
        : detail || `sd status ${status}`,
    );
  }
}

/** @template T
 * @param {Api} api
 * @param {() => unknown} create
 * @param {Options} fields
 * @param {(options: unknown) => T} operation
 */
function withOptions(api, create, fields, operation) {
  const options = create();
  if (!options) throw new Error("Could not allocate Qwen options");
  try {
    for (const [key, value] of Object.entries(fields)) {
      const set =
        typeof value === "string"
          ? api.opt_set_string
          : typeof value === "boolean"
            ? api.opt_set_bool
            : key === "sample.guidance.txt_cfg"
              ? api.opt_set_float
              : api.opt_set_int;
      check(api, set(options, key, value));
    }
    return operation(options);
  } finally {
    api.opt_free(options);
  }
}

/** @param {Api} api @param {Options} fields */
function loadModel(api, fields) {
  return withOptions(api, api.ctx_opt_create, fields, (options) => {
    const result = [null];
    check(api, api.ctx_create(options, result));
    return result[0];
  });
}

/** @param {Buffer} bytes */
function portableReference(bytes) {
  const { width, height, data } = PNG.sync.read(bytes);
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let p = 0, i = 0; i < rgb.length; p += 4, i += 3) {
    rgb[i] = data[p];
    rgb[i + 1] = data[p + 1];
    rgb[i + 2] = data[p + 2];
  }
  return { width, height, rgb };
}

/** @param {Buffer} rgb @param {Size} size */
function exactFrame(rgb, { width, height }) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 1024 ** 2 ||
    rgb.length !== width * height * 3
  )
    throw new Error("Invalid local RGB frame dimensions");
  return { width, height, rgb };
}

/** @param {string|Buffer} ref @param {Size|undefined} frame */
function referenceBytes(ref, frame) {
  if (Buffer.isBuffer(ref) && frame) return exactFrame(ref, frame);
  if (typeof ref !== "string" || frame)
    throw new Error("Unexpected image input");
  const bytes = fs.readFileSync(ref);
  return modelPng?.readReference(bytes) ?? portableReference(bytes);
}

/** @param {Api} api @param {string | Buffer} ref @param {Size | undefined} frame */
function referenceTensor(api, ref, frame) {
  const { width, height, rgb } = referenceBytes(ref, frame);
  const tensor = api.tensor_create(1, 3, [3, width, height], rgb, rgb.length);
  if (!tensor)
    throw new Error(api.get_last_error() || "Invalid Qwen reference image");
  return tensor;
}

/** @param {Api} api @param {unknown} result @param {Size} size @param {boolean} direct */
function encodeResult(api, result, { width, height }, direct) {
  const tensor = api.result_get_image(result, 0);
  const channels = tensor ? Number(api.tensor_dim(tensor, 0)) : 0;
  if (
    (channels !== 3 && channels !== 4) ||
    Number(api.tensor_dim(tensor, 1)) !== width ||
    Number(api.tensor_dim(tensor, 2)) !== height ||
    Number(api.tensor_byte_size(tensor)) !== width * height * channels
  )
    throw new Error(
      `Invalid Qwen output dimensions: expected ${width}x${height} RGB, received ${tensor ? [0, 1, 2].map((axis) => api.tensor_dim(tensor, axis)).join("x") : "no image"}`,
    );
  const data = Buffer.from(
    koffi.decode(api.tensor_data(tensor), "uint8_t", width * height * channels),
  );
  return resultFrame(data, width, height, channels, direct);
}

/** @param {Buffer} data @param {number} width @param {number} height
 * @param {number} channels @param {boolean} direct */
function resultFrame(data, width, height, channels, direct) {
  if (direct) {
    const bytes =
      channels === 3 ? data : modelPng?.opaqueRgb(data, width, height);
    if (!bytes) throw new Error("Invalid transparent local image");
    return bytes;
  }
  return (
    modelPng?.writeResult(data, width, height, channels) ??
    PNG.sync.write(
      { width, height, data },
      {
        colorType: channels === 4 ? 6 : 2,
        inputColorType: channels === 4 ? 6 : 2,
        inputHasAlpha: channels === 4,
      },
    )
  );
}

/** @param {Api} api @param {unknown} context
 * @param {{generation:Options & Size, references:(string|Buffer)[], lora?:Lora, transport?:'rgb24'}} config
 */
function generate(api, context, { generation, references, lora, transport }) {
  const direct = transport === "rgb24";
  return withOptions(api, api.img_gen_opt_create, generation, (options) => {
    const inputs = [];
    try {
      for (const path of references)
        inputs.push(
          referenceTensor(api, path, direct ? generation : undefined),
        );
      check(
        api,
        api.opt_set_tensors(options, "ref_images", inputs, inputs.length),
      );
    } finally {
      for (const input of inputs) api.tensor_free(input);
    }
    if (lora) check(api, api.opt_set_loras(options, "loras", [lora], 1));
    const result = [null];
    check(api, api.generate_image(context, options, result));
    try {
      return encodeResult(api, result[0], generation, direct);
    } finally {
      api.result_free(result[0]);
    }
  });
}

/** @param {{frame?:object,config:string}} request */
function readJob(request) {
  const config =
    request.frame ?? JSON.parse(fs.readFileSync(request.config, "utf8"));
  if (
    !!request.frame !== (config.transport === "rgb24") ||
    (!request.frame && typeof config.output !== "string")
  )
    throw new Error("Inconsistent image frame format");
  return config;
}

/** @param {string | undefined} output @param {string} id @param {Buffer} data */
function deliver(output, id, data) {
  if (output === undefined) return { id, ok: true, pixels: data };
  fs.writeFileSync(output, data);
  return { id, ok: true };
}

/** @param {Api} api @param {AsyncIterable<unknown> | Iterable<string>} lines
 * @param {(response:{id:string, ok:boolean, error?:string,pixels?:Buffer})=>void} reply */
async function runNativeSession(api, lines, reply) {
  let context;
  try {
    for await (const line of lines) {
      const request = typeof line === "string" ? JSON.parse(line) : line;
      if (request.type === "shutdown") break;
      try {
        const config = readJob(request);
        context ??= loadModel(api, config.context);
        const data = generate(api, context, config);
        reply(
          deliver(request.frame ? undefined : config.output, request.id, data),
        );
      } catch (error) {
        reply({ id: request.id, ok: false, error: String(error) });
        break;
      }
    }
  } finally {
    if (context) api.ctx_free(context);
  }
}

// Reading one message at a time keeps inference and context teardown
// serialized even if a shutdown is queued while the native call blocks.
async function* frameMessages() {
  for await (const [message] of on(process, "message", {
    close: ["disconnect"],
  }))
    yield message;
}

module.exports = { runNativeSession };
if (require.main === module) {
  const library = process.env.CARROT_QWEN_NATIVE_LIBRARY;
  if (!library) throw new Error("Missing Qwen native runtime library");
  const lines = process.send
    ? frameMessages()
    : createInterface({ input: process.stdin, crlfDelay: Infinity });
  runNativeSession(bindLibrary(library), lines, (response) => {
    if (process.send) process.send(response);
    else process.stdout.write("\n" + JSON.stringify(response) + "\n");
  })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => {
      if (process.connected) process.disconnect?.();
    });
}
