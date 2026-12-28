import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const runnerPath = resolve("src/main/runtime/hayai-bboxes.py");
const runner = readFileSync(runnerPath, "utf8");
const supernova = readFileSync(
  resolve("src/main/runtime/ocr/hayai_supernova.py"),
  "utf8",
);
const prepass = readFileSync(
  resolve("src/main/textDetection/hayaiRegionPrepass.ts"),
  "utf8",
);

describe("HayaiOCR managed runner contract", () => {
  it("registers isolated Windows DLL directories before importing PyTorch", () => {
    expect(runner).toMatch(
      /^configure_windows_dll_search_path\(\)\r?\n\r?\nimport torch$/m,
    );
    expect(runner).toContain("MANGA_TRANSLATOR_OCR_DLL_DIRS");
    expect(runner).toContain("os.add_dll_directory");
  });

  it("rejects mismatched CUDA and ROCm PyTorch packages before model loading", () => {
    expect(runner).toContain("MANGA_TRANSLATOR_OCR_GPU_BACKEND");
    expect(runner).toContain('getattr(torch.version, "hip", None)');
    expect(runner).toContain('getattr(torch.version, "cuda", None)');
    expect(runner).toContain("requested the AMD ROCm runtime");
    expect(runner).toContain("requested the NVIDIA CUDA runtime");
    expect(
      runner.indexOf("configure_requested_device(args.device)"),
    ).toBeLessThan(runner.indexOf("verified_snapshot_download(selected)"));
  });

  it("runs the same pinned model on an explicitly selected CPU", () => {
    expect(runner).toContain('return torch.device("cpu"), "CPU"');
    expect(runner).toContain('print("[hayai-ocr] using CPU"');
    expect(runner).not.toContain("Select Legacy (Paddle OCR)");
  });

  it("preserves the pinned v2 F32 path and only reduces batch size on OOM", () => {
    expect(runner).toContain("with torch.inference_mode()");
    expect(runner).toContain("recognize_batch_resilient");
    expect(runner).toContain("is_gpu_out_of_memory");
    expect(runner).toContain("release_gpu_memory()");
    expect(runner).not.toContain("torch.autocast");
    expect(runner).not.toContain("float16");
    expect(runner).not.toContain(".half()");
  });

  it("loads Supernova as data and uses reduced precision only on NVIDIA CUDA", () => {
    expect(supernova).toContain(
      'safe_open(path, framework="pt", device="cpu")',
    );
    expect(supernova).toContain(
      'Tokenizer.from_file(str(root / "tokenizer.json"))',
    );
    expect(supernova).not.toMatch(
      /trust_remote_code|torch\.load\(|torch\.compile\(/,
    );
    expect(supernova).toContain(
      'torch.float16 if device.type == "cuda" and torch.version.cuda else torch.float32',
    );
    expect(supernova).toContain("@torch.inference_mode()");
  });

  it("does not expose the detector project's brand as the OCR pipeline name", () => {
    expect(runner).not.toMatch(/koharu/i);
    expect(prepass).not.toMatch(/koharu/i);
    expect(prepass).toContain("detectPageTextRegions");
    expect(runner).toContain('OUTPUT_SCHEMA = "hayai-ocr-regions-v1"');
  });

  it("recognizes logical dialogue fragments separately and joins them deterministically", () => {
    expect(runner).toContain(
      'boxes = list(region.get("recognitionBboxes") or [region["bbox"]])',
    );
    expect(runner).toContain('"segmentIndex": segment_index');
    expect(runner).toContain(
      "text for _index, text in sorted(parts, key=lambda value: value[0])",
    );
    expect(runner).toContain(
      'raise RuntimeError("Invalid HayaiOCR dialogue recognition segments.")',
    );
    expect(runner).toContain(
      '"HayaiOCR dialogue recognition segment escapes its logical bbox."',
    );
    expect(runner).toContain('hint["recognitionSegments"]');
    expect(runner).toContain('"ocrText": text_by_index.get(index, "")');
  });
});
