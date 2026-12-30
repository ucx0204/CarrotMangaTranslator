import { strict as assert } from "node:assert";
import { afterEach, expect, it, vi } from "vitest";
import {
  completeWorkflowReceipt,
  workflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import { resolveDefaultAppSettings } from "../src/main/settings/appSettingsDefaults";
import { createWorkflowImages } from "../src/main/pageWorkflow/pageWorkflowImages";
import type { PageWorkflowRuntimeContext } from "../src/main/pageWorkflow/pageWorkflowRuntimeTypes";
import {
  initialDialogueRun,
  automaticDialogueSelection,
} from "../src/main/inpainting/qwenAutomaticDialogue";
import * as pattern from "../src/main/inpainting/patternPage";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { makePage } from "./koharuTypographyMask.fixture";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
afterEach(() => {
  vi.restoreAllMocks();
});

function fixture() {
  const page = makePage();
  const plan = createPageWorkflowPlan([
    "detect",
    "ocr",
    "translate",
    "typography",
    "erase",
    "layout",
    "review",
  ]);
  const context: Pick<PageWorkflowRuntimeContext, "plan" | "runId"> &
    Partial<PageWorkflowRuntimeContext> = {
    plan,
    runId: "initial",
    initialErasurePages: new Map([[page.id, page.imagePath]]),
    settings: resolveDefaultAppSettings(),
    paths: { dataRoot: "unread" } as PageWorkflowRuntimeContext["paths"],
    signal: new AbortController().signal,
    emit: vi.fn(),
  };
  const b = page.blocks[0];
  b.workflowOrigin = {
    geometryKey: workflowRegionKey(page, b),
    initialFontSize: 20,
  };
  b.textRole = "ordinary";
  page.analysisStatus = "completed";
  const read = { ...page, blocks: [{ ...b, translatedText: "" }] };
  const detected = {
    ...page,
    blocks: [{ ...b, sourceText: "", translatedText: "" }],
  };
  const chain = [{ ...page, blocks: [] }, detected, read, page, page];
  for (const [i, stage] of plan.stages.slice(0, 4).entries()) {
    page.pageWorkflow = completeWorkflowReceipt(
      workflowReceipt(context, page),
      chain[i],
      chain[i + 1],
      stage,
    ).pageWorkflow;
  }
  const receipt = page.pageWorkflow;
  assert(receipt);
  const { detect, ocr, translate, typography } = receipt.steps;
  assert(detect && ocr && translate && typography);
  const ids = [b.id];
  const initial = () =>
    initialDialogueRun(page, workflowReceipt(context, page), ids);
  return {
    page,
    b,
    receipt,
    ids,
    context,
    initial,
    detect,
    ocr,
    translate,
    typography,
  };
}

type Sample = ReturnType<typeof fixture>;
function rejected(edits: ((f: Sample) => void)[]) {
  for (const edit of edits) {
    const f = fixture();
    assert.equal(f.initial(), "initial");
    edit(f);
    assert.equal(f.initial(), undefined, edit.toString());
  }
}

it("requires the selected plan, original detection and completed translation before layout", () => {
  rejected([
    (f) => {
      f.context.runId = "different";
    },
    (f) => {
      f.receipt.planKey = "different";
    },
    (f) => {
      f.receipt.runId = f.context.runId = "";
    },
    (f) => {
      delete f.page.pageWorkflow;
    },
    (f) => {
      delete f.receipt.stages;
    },
    (f) => {
      f.receipt.stages = ["erase"];
    },
    (f) => {
      f.receipt.stages?.pop();
    },
    (f) => {
      delete f.receipt.steps.translate;
    },
    (f) => {
      f.receipt.steps.erase = f.ocr;
    },
    (f) => {
      f.typography.status = "failed";
    },
    (f) => {
      f.detect.inputKey = "not-empty";
    },
    (f) => {
      delete f.detect.resumeKey;
    },
    (f) => {
      delete f.ocr.resumeKey;
    },
    (f) => {
      f.ocr.outputKey = "stale";
    },
    (f) => {
      f.translate.inputKey = f.translate.outputKey;
    },
    (f) => {
      f.translate.resumeKey = "wrong";
    },
    (f) => {
      f.typography.outputKey = "other";
    },
    (f) => {
      f.typography.resumeKey = "other";
    },
  ]);
});

it("rejects partial, excluded, duplicate, edited or already processed readings", () => {
  rejected([
    (f) => {
      f.ids.length = 0;
    },
    (f) => {
      f.ids[0] = "unselected";
    },
    (f) => {
      f.page.blocks.push(f.b);
      f.ids.push(f.b.id);
    },
    (f) => {
      f.page.erasedWorkflowRegions = {};
    },
    (f) => {
      f.page.inpaintedImagePath = "previous.png";
    },
    (f) => {
      f.page.inpaintMaskPath = "old.png";
    },
    (f) => {
      f.page.maskProvenance = "retouch-updated";
    },
    (f) => {
      f.b.textRole = "sound";
    },
    (f) => {
      f.b.fontSizeIntent = "manual";
    },
    (f) => {
      f.b.inpaintExcluded = true;
    },
    (f) => {
      f.b.renderBbox = f.b.bbox;
    },
    (f) => {
      f.b.renderBboxSpace = "normalized_1000";
    },
    (f) => {
      f.b.bbox.x++;
    },
    (f) => {
      f.b.bold = !f.b.bold;
    },
    (f) => {
      f.b.sourceText += ".";
    },
    (f) => {
      f.b.translatedText += ".";
    },
    (f) => {
      Reflect.deleteProperty(f.b, "sourceText");
    },
    (f) => {
      Reflect.deleteProperty(f.b, "translatedText");
    },
  ]);
});

it("does not infer a workflow from all ids, a stale marker or missing ids", () => {
  const { page, receipt, ids, initial } = fixture();
  const auto = (workflowDialogueRunId?: string) =>
    automaticDialogueSelection(page, { blockIds: ids, workflowDialogueRunId });
  assert(auto(initial()));
  assert(!auto());
  assert(!auto("stale"));
  assert(!auto(""));
  receipt.steps.erase = receipt.steps.detect;
  assert(!auto("initial"));
  delete page.pageWorkflow;
  assert(!auto());
  assert(!auto("initial"));
});

it.each(["qwen-image-2.1", "ideogram-4.6-q4", "flux-klein"] as const)(
  "passes explicit ids and the internal marker together only on first %s erasure",
  async (model) => {
    const { context, ids, page } = fixture();
    const inpaint = vi
      .spyOn(pattern, "inpaintPatternPage")
      .mockImplementation(async (page) => ({
        page,
        blocksErased: 1,
        erasedBlockIds: ids,
      }));
    const release = vi.fn(async () => {});
    const images = createWorkflowImages(context as PageWorkflowRuntimeContext, {
      acquireInpaintingEngine: async () => ({
        release,
        engine: {
          model,
          backend: "test",
          runtimePath: "test",
          runRootDir: "test",
          inpaint: vi.fn(),
          dispose: vi.fn(),
        },
      }),
      acquireCodexInpaintingEngine: async () => {
        throw Error("unexpected Codex request");
      },
      createProductionBubbleLayoutRunner: () => ({
        runPage: async () => ({
          patches: [],
          typographySegmentation: {
            imageWidth: page.width,
            imageHeight: page.height,
            detections: [],
          },
        }),
      }),
    });
    const erase = async (expected?: string) => {
      await images.erase(page);
      const options = inpaint.mock.lastCall?.[1];
      expect(options?.blockIds).toEqual(ids);
      expect(options?.preserveExistingInpainting).toBe(true);
      expect(options?.workflowDialogueRunId).toBe(expected);
      if (model === "flux-klein")
        expect(options?.workflowDialogueSides).toBeUndefined();
    };
    await erase(context.runId);
    context.plan.overwrite = ["erase"];
    await erase();
    context.plan.overwrite = [];
    context.initialErasurePages = new Map([[page.id, "other.png"]]);
    await erase();
    delete context.initialErasurePages;
    await erase();
    expect(release).toHaveBeenCalledTimes(4);
    await images.dispose();
  },
);

it.each([
  ["local", "erase", undefined, true],
  ["local", "erase", "qwen-image-2.1", true],
  ["local", "erase", "ideogram-4.6-q4", true],
  ["local", "erase", "ideogram-4.6-q8", true],
  ["local", "erase", "flux-klein", false],
  ["codex", "erase", "qwen-image-2.1", false],
  ["local", "layout", "qwen-image-2.1", false],
] as const)(
  "limits contextual crop preparation to local typography erasure (%s, %s, %s)",
  async (engine, stage, model, expected) => {
    const { context } = fixture();
    context.plan = createPageWorkflowPlan([stage]);
    context.plan.erasureEngine = engine;
    context.settings = {
      ...resolveDefaultAppSettings(),
      inpainting: { model },
    };
    const images = createWorkflowImages(context as PageWorkflowRuntimeContext, {
      acquireInpaintingEngine: vi.fn(),
      acquireCodexInpaintingEngine: vi.fn(),
      createProductionBubbleLayoutRunner: (options) => {
        expect(options.prepareQwenContext === true).toBe(expected);
        return { runPage: vi.fn() };
      },
    });
    await images.dispose();
  },
);
