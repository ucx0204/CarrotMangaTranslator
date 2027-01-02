import type {
  StartInpaintingRequest,
  InpaintingMaskStroke,
} from "../../shared/inpaintingTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type { InpaintingJobContext } from "./inpaintingJobTypes";
import type { TranslationCompletionWorkflow } from "../../shared/libraryTypes";
import type { PageJobTargetSnapshot } from "../../shared/pageRevision";
import type {
  BubbleLayoutPostprocessConfig,
  BubbleLayoutRunner,
} from "../inpainting/bubbleLayoutRunner";
import type { InpaintingBlockLayoutState } from "../inpainting/inpaintingLayoutState";
import type { InpaintingJobRuntime } from "./inpaintingJobRuntime";

type InpaintingPageResult = Awaited<
  ReturnType<InpaintingJobRuntime["inpaintPatternPage"]>
>;
type OpenedChapter = Awaited<ReturnType<InpaintingJobRuntime["openChapter"]>>;
type InpaintingEngineLease = Awaited<
  ReturnType<InpaintingJobRuntime["acquireEngine"]>
>;

export type InpaintingJobState = {
  chapter: OpenedChapter | null;
  chapters: Map<string, OpenedChapter>;
  historyTransactionId: string | null;
  inpaintingEngineLease: InpaintingEngineLease | null;
  bubbleLayoutRunner: BubbleLayoutRunner | null;
  bubbleLayoutPostprocess: BubbleLayoutPostprocessConfig | null;
  pagesChanged: number;
  pagesIncomplete: number;
  blocksErased: number;
  blocksIncomplete: number;
  targetPageIds: Map<string, Set<string>>;
  targetSnapshots: PageJobTargetSnapshot[];
  requestedCompletionWorkflow?: TranslationCompletionWorkflow;
};

export type InpaintingTarget = {
  blockId?: string;
  blockIds?: readonly string[];
  drawnPatternMode: boolean;
  layoutOnly: boolean;
  drawnStrokes: InpaintingMaskStroke[];
  drawnFeatherPx?: number;
  targetType: "drawn" | "source";
};

export type ProcessedInpaintingPageResult = InpaintingPageResult & {
  beforeLayout?: InpaintingBlockLayoutState[];
  afterLayout?: InpaintingBlockLayoutState[];
  bubbleLayoutPostprocessed?: boolean;
  workflowReceiptChanged?: boolean;
};

export type InpaintingJobPage = {
  chapterId: string;
  page: OpenedChapter["pages"][number];
};

export type ProcessInpaintingPagesOptions = {
  abortController: AbortController;
  context: InpaintingJobContext;
  emit: (event: JobEvent) => void;
  id: string;
  request: StartInpaintingRequest;
  targets: InpaintingJobPage[];
  state: InpaintingJobState;
  target: InpaintingTarget;
  totalTargetBlocks: number;
  runtime: InpaintingJobRuntime;
};
