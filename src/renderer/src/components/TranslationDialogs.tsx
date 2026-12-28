import React from "react";
import { RegionTranslationModal } from "./RegionTranslationModal";
import { TranslationOptionsModal } from "./TranslationOptionsModal";
import { SoundEffectTextReviewDialog } from "./SoundEffectTextReviewDialog";
import { IdeogramLetteringModal } from "./IdeogramLetteringModal";
export function TranslationDialogs({
  lettering,
  region,
  whole,
}: {
  lettering?: React.ComponentProps<typeof IdeogramLetteringModal> | null;
  region?: React.ComponentProps<typeof RegionTranslationModal> | null;
  whole: React.ComponentProps<typeof TranslationOptionsModal> | null;
}) {
  return (
    <>
      <SoundEffectTextReviewDialog />
      {lettering && <IdeogramLetteringModal {...lettering} />}
      {region ? <RegionTranslationModal {...region} /> : null}
      {whole ? <TranslationOptionsModal {...whole} /> : null}
    </>
  );
}
