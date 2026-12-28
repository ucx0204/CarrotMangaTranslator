import { join } from "node:path";
import type { AppPaths } from "../appPaths";
import type { AppSettings } from "../../shared/settingsTypes";
import { buildBaseTranslationOptions } from "../settings/translationOptions";
import { ModelFileIndex } from "./modelFiles";
import { addFontModels } from "./fontInventory";
import { addHfModels } from "./hfInventory";
import { addInpaintingModels } from "./inpaintingInventory";
import { addOcrModels } from "./ocrInventory";
import { buildTavilyAnalysisSettings } from "../workContextResearchGemma";

export async function inspectDownloadedModels(
  paths: AppPaths,
  settings: AppSettings,
) {
  const request = {
    paths,
    jobId: "model-inventory",
    runDir: paths.dataRoot,
  };
  const options = buildBaseTranslationOptions({ ...request, settings });
  const research =
    settings.internetResearch.tavilyApiKey?.trim() &&
    settings.internetResearch.tavilyAnalysisProvider !== "api"
      ? buildBaseTranslationOptions({
          ...request,
          settings: buildTavilyAnalysisSettings(settings),
        })
      : undefined;
  // buildTavilyAnalysisOptions starts Gemma in text-only mode, so a research
  // preset has no vision projector even when its translation preset has one.
  if (research) research.textOnlyModel = true;
  const index = new ModelFileIndex([
    options.localModelPath,
    options.localMmprojPath,
  ]);
  const models = join(paths.dataRoot, "models");
  await addHfModels(index, paths, options, research);
  await addInpaintingModels(index, models, settings);
  await addOcrModels(index, paths, options);
  await addFontModels(index, paths.dataRoot);
  await index.unknownWeights(models);
  return index;
}
