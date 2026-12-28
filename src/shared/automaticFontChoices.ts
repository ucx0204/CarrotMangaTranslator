import { z } from "zod";
import { BUILT_IN_BLOCK_FONTS } from "./blockFontCatalog";
import { DEMOTED_BLOCK_FONTS } from "./demotedBlockFonts";

/** Preserve page anchor order when comparing a registration with a body face. */
export const editorialBodyFontIds: readonly string[] = [
  "nanum-gothic",
  "nanum-myeongjo",
  "nanum-barun-gothic",
  "seoul-namsan",
  "seoul-namsan-vertical",
  "seoul-hangang",
  "ridi-batang",
];

// Only real faces of the Korean editorial palette. Never measure synthetic bold.
const weights: Readonly<Record<string, readonly number[]>> = {
  "nanum-gothic": [300, 400, 700, 800],
  "nanum-myeongjo": [400, 700, 800],
  "nanum-barun-gothic": [200, 300, 400, 700],
  "seoul-namsan": [300, 400, 700, 800],
  "seoul-hangang": [300, 400, 700, 800],
  gaegu: [300, 400, 700],
  "shilla-culture": [500, 700],
};

export const editorialFontFaces = BUILT_IN_BLOCK_FONTS.filter(
  (font) => font.locale === "ko",
).flatMap((font) =>
  (weights[font.id] ?? [400]).map((weight) => ({ ...font, weight })),
);

export function canMatchRegisteredFont(id: string): boolean {
  return !DEMOTED_BLOCK_FONTS.some((font) => font.customId === id);
}

// At a perfect shape match the distance between a mask and 1.5 times that
// mask is 1/13. A bigger contrast change cannot enter the same weight slot.
export const MAX_REGISTERED_INK_DISTANCE = 1 / 13;

const measuredFace = z
  .object({
    reference: z.string().min(1).max(100),
    weight: z.number().int().min(100).max(900),
    distance: z.number().finite().min(0).max(MAX_REGISTERED_INK_DISTANCE),
  })
  .strict();

// Store the measured correspondence only. No raster or local path leaves the renderer.
export const automaticFontChoicesSchema = z
  .array(
    measuredFace
      .extend({
        id: z.string().uuid(),
        emphasisOnly: z.literal(true).optional(),
        emphasisAlternative: measuredFace.optional(),
      })
      .refine(
        ({ emphasisOnly, emphasisAlternative: other, distance }) =>
          !other ||
          (emphasisOnly &&
            other.distance >= distance &&
            editorialBodyFontIds.includes(other.reference) &&
            editorialFontFaces.some(
              ({ id, weight }) =>
                id === other.reference && weight === other.weight,
            )),
      ),
  )
  .max(200);

export type AutomaticFontChoice = Readonly<
  z.infer<typeof automaticFontChoicesSchema>[number]
>;
