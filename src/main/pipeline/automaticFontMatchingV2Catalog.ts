import { createHash } from "node:crypto";
import type { AutomaticFontCandidate } from "../../shared/fontMatchingTypes";

const CATALOG_SCHEMA_VERSION = "built-in-render-bank-v2";
const RENDERER_CONTRACT_VERSION =
  "chromium-css-font-renderer-v2:font-face-manifest-v2";

export const FONT_MATCHING_V2_MODEL_VERSION = "semantic-bootstrap-v2";
export const FONT_MATCHING_V2_RENDERER_HASH = createHash("sha256")
  .update(RENDERER_CONTRACT_VERSION)
  .digest("hex");

const snapshotVersions = new WeakMap<
  readonly AutomaticFontCandidate[],
  string | undefined
>();

/** The same render bank is used for every block in a job. Only private,
 * deeply immutable snapshots may reuse a digest across those decisions. */
export function snapshotFontMatchingCandidates(
  candidates: readonly AutomaticFontCandidate[],
): readonly AutomaticFontCandidate[] {
  const snapshot = Object.freeze(
    candidates.map((candidate) =>
      Object.freeze({
        ...candidate,
        supportedLocales: Object.freeze([...candidate.supportedLocales]),
        unicodeRanges:
          Object.isFrozen(candidate.unicodeRanges) &&
          candidate.unicodeRanges.every(Object.isFrozen)
            ? candidate.unicodeRanges
            : Object.freeze(
                candidate.unicodeRanges.map(([start, end]) =>
                  Object.freeze([start, end] as const),
                ),
              ),
      }),
    ),
  );
  snapshotVersions.set(snapshot, undefined);
  return snapshot;
}

/**
 * Profiles are tied to the exact built-in render bank visible to this job.
 * Custom fonts and favorite/default ordering are excluded: custom lock
 * availability is checked per candidate, while preferences are not face
 * compatibility.
 */
export function resolveFontMatchingV2CatalogVersion(
  candidates: readonly AutomaticFontCandidate[],
): string {
  const version = snapshotVersions.get(candidates);
  if (version) return version;
  const manifest = [...candidates]
    .filter((candidate) => candidate.source === "built-in")
    .sort((left, right) => compareStrings(left.fontId, right.fontId))
    .map((candidate) => ({
      source: candidate.source,
      fontId: candidate.fontId,
      supportedLocales: [...candidate.supportedLocales].sort(compareStrings),
      unicodeRanges: [...candidate.unicodeRanges]
        .map(([start, end]) => [start, end] as const)
        .sort((left, right) => left[0] - right[0] || left[1] - right[1]),
      weight: candidate.weight,
      width: candidate.width,
      italic: candidate.italic,
      serif: candidate.serif ?? null,
    }));
  const digest = createHash("sha256")
    .update(JSON.stringify(manifest))
    .digest("hex")
    .slice(0, 20);
  const value = `${CATALOG_SCHEMA_VERSION}:${digest}`;
  if (snapshotVersions.has(candidates)) snapshotVersions.set(candidates, value);
  return value;
}

function compareStrings(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
