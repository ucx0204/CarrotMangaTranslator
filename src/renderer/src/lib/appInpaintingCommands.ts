import type { TFunction } from "i18next";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import type { AppCommandMap } from "./appCommandTypes";
export function buildInpaintingCommands({
  currentChapter,
  generateIdeogramLettering,
  selectSampledTool,
  componentText,
  runCurrentPageInpainting,
  t,
}: {
  currentChapter: ChapterSnapshot | null;
  generateIdeogramLettering?: () => void;
  selectSampledTool?: (tool: "clone" | "heal") => void;
  runCurrentPageInpainting: () => void;
  t: TFunction<"renderer">;
  componentText: TFunction<"components">;
}): Pick<
  AppCommandMap,
  | "run-current-page-inpainting"
  | "retouch-tool-clone"
  | "retouch-tool-heal"
  | "generate-ideogram-lettering"
> {
  return {
    "generate-ideogram-lettering": {
      id: "generate-ideogram-lettering",
      label: componentText("ideogram.title"),
      keywords: componentText("ideogram.keywords"),
      paletteVisible: Boolean(currentChapter && generateIdeogramLettering),
      run: () => generateIdeogramLettering?.(),
    },
    "retouch-tool-clone": {
      id: "retouch-tool-clone",
      label: componentText("stageToolbar.tools.clone.label"),
      paletteVisible: Boolean(currentChapter),
      run: () => selectSampledTool?.("clone"),
    },
    "retouch-tool-heal": {
      id: "retouch-tool-heal",
      label: componentText("stageToolbar.tools.heal.label"),
      paletteVisible: Boolean(currentChapter),
      run: () => selectSampledTool?.("heal"),
    },
    "run-current-page-inpainting": {
      id: "run-current-page-inpainting",
      label: t("commands.autoInpainting.label"),
      keywords: t("commands.autoInpainting.keywords"),
      paletteVisible: Boolean(currentChapter),
      run: runCurrentPageInpainting,
    },
  };
}
