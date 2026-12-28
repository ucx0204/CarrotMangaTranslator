import React from "react";
import type { BlockFontOption } from "../lib/fonts";
import { prepareRegisteredPreview } from "../lib/registeredFontInk";

export function BlockFontSample({
  option,
  className,
  decorative,
}: {
  option: BlockFontOption;
  className: string;
  decorative?: boolean;
}): React.JSX.Element {
  React.useEffect(() => {
    void prepareRegisteredPreview(option.cssFamily, option.sample);
  }, [option]);
  return (
    <span
      aria-hidden={decorative}
      className={className}
      style={{ fontFamily: option.cssFamily }}
    >
      {option.sample}
    </span>
  );
}
