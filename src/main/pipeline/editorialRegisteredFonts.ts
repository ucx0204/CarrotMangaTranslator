import type { AutomaticFontChoice } from "../../shared/automaticFontChoices";
import type { CustomFont } from "../../shared/libraryTypes";
import { extname } from "node:path";
import type { AppPaths } from "../appPaths";
import { createCustomFontLibrary } from "../customFonts";
import { validateCustomFontLoad } from "../customFontLoadValidation";
import { inspectCustomFontBuffer } from "../customFontInspection";
import { assertFontFileLooksValid } from "../customFontFileValidation";
import { fontCandidateSupportsText } from "../fontCoverage";
import type { FontChapterC18Style } from "./fontChapterC18Types";
import { logPipelineWarning } from "./pipelineLogger";

/** Read only the opted-in faces corresponding to print actually recognized
 * in this chapter. The sealed model and its cache never receive custom IDs. */
export function attachRegisteredEditorialFonts(
  paths: Pick<AppPaths, "fontsDir">,
  styles?: Map<string, FontChapterC18Style>,
): void {
  if (!styles?.size || !paths.fontsDir) return;
  try {
    const library = createCustomFontLibrary({
      getFontsDirectory: () => paths.fontsDir,
      validateFontLoad: validateCustomFontLoad,
      readOnlyQueries: true,
      reportError: logPipelineWarning,
    });
    const selected = library.readAutomaticFontMatches();
    if (!selected) return;
    const groups = matchGroups(
      styles,
      library,
      selected.autoMatches,
      selected.customFonts,
    );
    for (const [key, style] of styles) {
      const registeredFontFor = groups.get(style.groupId);
      if (registeredFontFor && style.runtimeVersion === "editorial-reletter-v9")
        styles.set(key, { ...style, registeredFontFor });
    }
  } catch (error) {
    logPipelineWarning("Could not read the automatic font preferences", error);
  }
}

function matchGroups(
  styles: Map<string, FontChapterC18Style>,
  library: ReturnType<typeof createCustomFontLibrary>,
  matches: readonly AutomaticFontChoice[],
  customFonts: readonly CustomFont[],
) {
  const groups = new Map<string, AutomaticFontChoice[]>();
  for (const style of styles.values()) {
    if (style.runtimeVersion === "editorial-reletter-v9")
      groups.set(style.groupId, []);
  }
  for (const choice of orderedMatches(matches)) {
    groups.get(`${choice.reference}/${choice.weight}`)?.push(choice);
  }
  const resolved = new Map<
    string,
    NonNullable<FontChapterC18Style["registeredFontFor"]>
  >();
  // A block may be locked or the first choice may cover every line. Read
  // only the files reached by actual Korean dialogue, at most once per job.
  const faces = new Map<string, ReturnType<typeof inspectRegisteredChoice>>();
  for (const [group, options] of groups) {
    if (!options.length) continue;
    resolved.set(
      group,
      (text, emphasis) =>
        options.find(({ id, emphasisOnly }) => {
          if (emphasisOnly && !emphasis) return false;
          if (!faces.has(id)) {
            const path = library.resolveCustomFontFilePath(id, customFonts);
            faces.set(id, path ? inspectRegisteredChoice(path, id) : undefined);
          }
          const face = faces.get(id);
          return face && fontCandidateSupportsText(face, text);
        })?.id,
    );
  }
  return resolved;
}

function orderedMatches(matches: readonly AutomaticFontChoice[]) {
  const byDistance = (a: AutomaticFontChoice, b: AutomaticFontChoice) =>
    a.distance - b.distance;
  const alternatives = matches.flatMap(
    ({ id, emphasisOnly, emphasisAlternative }) =>
      emphasisOnly && emphasisAlternative
        ? [{ id, emphasisOnly, ...emphasisAlternative }]
        : [],
  );
  // A secondary emphasis slot never displaces a user's direct choice.
  return [...matches].sort(byDistance).concat(alternatives.sort(byDistance));
}

function inspectRegisteredChoice(path: string, id: string) {
  try {
    const bytes = assertFontFileLooksValid(path, extname(path));
    const face = inspectCustomFontBuffer(bytes);
    if (!face.supportedLocales.includes("ko")) return undefined;
    return face;
  } catch (error) {
    logPipelineWarning("Registered automatic font unavailable", { id, error });
    return undefined;
  }
}
