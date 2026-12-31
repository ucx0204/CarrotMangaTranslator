/** Optional contiguous payloads on the same pipe as a JSON header.
 * No Base64 expansion. A binary reply may contain LF, invalid UTF-8, or
 * entire JSON documents. Only the header is ever passed to StringDecoder. */
export type WorkerPlanes = {
  input: readonly Buffer[];
  outputBytes: number;
};

export function validateWorkerPlanes({ input, outputBytes }: WorkerPlanes) {
  if (
    !Number.isSafeInteger(outputBytes) ||
    outputBytes <= 0 ||
    outputBytes > 3 * 1024 ** 2 ||
    !input.length ||
    input.length > 3 ||
    input.some(
      (p) => !Buffer.isBuffer(p) || !p.length || p.length > 3 * 1024 ** 2,
    )
  )
    throw new RangeError("이미지 전송 크기가 올바르지 않습니다.");
}

type Incoming = {
  pixels: Buffer;
  offset: number;
  complete: (pixels: Buffer) => void;
};

export class WorkerPixelStream {
  private body?: Incoming;
  get incomplete() {
    return !!this.body;
  }

  /** Called synchronously by the header consumer after checking the request
   * ID and the exact expected size. A partial body never resolves a request. */
  begin(size: number, complete: Incoming["complete"]) {
    this.body = { pixels: Buffer.allocUnsafe(size), offset: 0, complete };
  }

  push(chunk: Buffer, line: (part: Buffer) => void) {
    let at = 0;
    while (at < chunk.length) {
      const body = this.body;
      if (!body) {
        const lf = chunk.indexOf(10, at);
        const end = lf < 0 ? chunk.length : lf + 1;
        line(chunk.subarray(at, end));
        at = end;
        continue;
      }
      const length = Math.min(
        chunk.length - at,
        body.pixels.length - body.offset,
      );
      chunk.copy(body.pixels, body.offset, at, at + length);
      at += length;
      body.offset += length;
      if (body.offset === body.pixels.length) {
        this.body = undefined;
        body.complete(body.pixels);
      }
    }
  }
}
