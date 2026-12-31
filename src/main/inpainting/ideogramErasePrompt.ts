export type Retry = "guide" | "preserve";
export type Conditioning = Buffer | Retry | "caption";

export function erasePrompt(
  guide: boolean,
  mode: Conditioning | undefined,
  balloon: boolean,
) {
  const instruction =
    mode === "preserve"
      ? "Erase only the lettering and punctuation from the picture, including outlined letters. Keep all of the speech bubbles, shapes and their original gradient or pattern. Reconstruct the exact original background, outlines and screentones behind the text. No text."
      : balloon
        ? "Keep all the speech balloons in this monochrome manga panel. Make every speech balloon completely blank and empty with the same white interior, leaving their exact thin black outlines and all surrounding manga artwork intact. Erase the lettering and punctuation, including outlined lettering crossing the borders. Do not remove any speech bubble."
        : mode === "caption"
          ? "Restore the missing parts of the ink drawing in image 1. Image 2 shows the damaged areas in green. Reconnect interrupted lines, screentones and object contours. Preserve the original details and the positioning of all visible artwork. Do not draw any letters or green areas."
          : guide
            ? "Remove the lettering from image 1. Image 2 marks the lettering with bright green. Restore the original manga background across the marked sections, including the original lines and tone. Use the original colors and framing. The result has no letters or green marks."
            : "Remove all text and sound effects in image 1, including the punctuation, outlines, drop shadows and any lettering fragments. Continue the hidden artwork seamlessly across the lettering. Leave a clean background with no new letters or symbols.";
  return {
    instruction_caption: {
      high_level_instruction: instruction,
      content_change_instructions: [{ type: "text_remove", desc: instruction }],
      content_that_stay_the_same: [
        {
          type: "background_reference",
          desc:
            balloon || mode === "preserve"
              ? "Every speech bubble stays exactly the same shape, outline, background color and position. All of the original line art outside it remains the same."
              : "Continue the visible lines, textures and tones across the missing regions without changing their positions, widths, spacing or direction.",
        },
      ],
      style_change_instructions: [],
      style_that_stay_the_same: [
        {
          type: "style_reference",
          desc: "Match the original manga line quality and colors exactly.",
        },
      ],
    },
  };
}
