import React from "react";
import { useTranslation } from "react-i18next";
import { withIdeogramLettering } from "../../../shared/ideogramLettering";
import type { TranslationBlock } from "../../../shared/textTypes";
import type {
  LetteringEditor,
  useIdeogramLettering,
} from "../hooks/useIdeogramLettering";
import { resolveEditableBlockBbox } from "../lib/blockFormatGeometry";
import { useFonts } from "../fonts/useFonts";
import { PageArtwork } from "./PageArtwork";
import { useContainedPageSize } from "./useContainedPageSize";
import { SegmentedControl } from "./ui/SegmentedControl";
import styles from "./IdeogramLettering.module.css";

type Review = ReturnType<typeof useIdeogramLettering>["review"];
type View = "original" | "current" | "guide" | "generated";
type ArtworkProps = {
  editor: LetteringEditor;
  block: TranslationBlock;
  review: Review;
  view: View;
  setView: (view: View) => void;
};

function reviewImages(review: Review) {
  const images = new Map<string, string>();
  for (const [id, held] of review.held)
    images.set(id, held.patch.generatedLettering.dataUrl);
  for (const item of review.preview?.items ?? []) {
    const choice = review.choices.get(item.blockId);
    if (choice && item[choice]) images.set(item.blockId, item[choice]);
  }
  return images;
}

function reviewPage({
  editor,
  block,
  review,
  view,
}: Omit<ArtworkProps, "setView">) {
  if (view === "original") return { ...editor.page, blocks: [] };
  const images = reviewImages(review);
  const item =
    review.held.get(block.id)?.item ??
    review.preview?.items.find((i) => i.blockId === block.id);
  const candidate = view !== "current" && item?.[view];
  if (candidate) images.set(block.id, candidate);
  else images.delete(block.id);
  const blocks = editor.page.blocks.map((current) => {
    const image = images.get(current.id);
    return image ? withIdeogramLettering(current, image) : current;
  });
  return { ...editor.page, blocks };
}

function useArtworkSize(
  { editor, block, view }: ArtworkProps,
  detail: boolean,
) {
  const viewport = React.useRef<HTMLDivElement>(null);
  const page = editor.page;
  const source = view === "original";
  const { bbox } = resolveEditableBlockBbox(
    source ? { ...block, renderBbox: undefined } : block,
    page,
    source ? "" : block.translatedText,
  );
  const width = Math.max(1, page.width);
  const height = Math.max(1, page.height);
  const fit = useContainedPageSize(
    viewport,
    detail
      ? {
          width: width * Math.max(0.08, bbox.w / 1000) * 1.5,
          height: height * Math.max(0.08, bbox.h / 1000) * 1.5,
        }
      : page,
  );
  const scale = detail
    ? Math.min(6, fit.width / (width * Math.max(0.08, bbox.w / 1000) * 1.5))
    : fit.width / width;
  const size = {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
  const x = (bbox.x + bbox.w / 2) / 1000;
  const y = (bbox.y + bbox.h / 2) / 1000;
  React.useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    element.scrollLeft = size.width * x - element.clientWidth / 2;
    element.scrollTop = size.height * y - element.clientHeight / 2;
  }, [size.width, size.height, x, y, block.id]);
  return { viewport, size };
}

export function IdeogramArtwork(props: ArtworkProps) {
  const { t } = useTranslation("components");
  const { catalog } = useFonts();
  const { editor, block, review, view, setView } = props;
  const [detail, setDetail] = React.useState(true);
  const { viewport, size } = useArtworkSize(props, detail);
  const page = React.useMemo(
    () => reviewPage({ editor, block, review, view }),
    [editor, block, review, view],
  );
  const item =
    review.held.get(block.id)?.item ??
    review.preview?.items.find((i) => i.blockId === block.id);
  const source = view === "original";
  const image = source ? editor.original : editor.image;
  const views: View[] = ["original", "current"];
  if (item?.guide) views.push("guide");
  if (item?.generated) views.push("generated");
  return (
    <div className={styles.canvas}>
      <div className={styles.toolbar}>
        <SegmentedControl<View>
          className={styles.layers}
          singleRow
          ariaLabel={t("ideogram.compare")}
          value={view}
          options={views.map((id) => ({
            id,
            label: t(`ideogram.views.${id}`),
          }))}
          onChange={setView}
        />
        <SegmentedControl
          singleRow
          ariaLabel={t("ideogram.zoom")}
          options={[
            { id: "page", label: t("ideogram.page") },
            { id: "block", label: t("ideogram.block") },
          ]}
          value={detail ? "block" : "page"}
          onChange={(value) => setDetail(value === "block")}
        />
      </div>
      <div
        className={styles.viewport}
        ref={viewport}
        tabIndex={0}
        role="region"
        aria-label={t(`ideogram.views.${view}`)}
      >
        {image ? (
          <div
            className={styles.stage}
            style={{ width: size.width, height: size.height }}
          >
            <PageArtwork
              imageSrc={image}
              page={page}
              fontCatalog={catalog}
              visualSize={size}
            />
          </div>
        ) : (
          <span role="status">{t("ideogram.imagePending")}</span>
        )}
      </div>
    </div>
  );
}
