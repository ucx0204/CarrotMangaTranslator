import React from "react";

/** Skip unused controls, but keep their drafts when the user hides them. */
export function DeferredEditorControls({
  visible,
  children,
}: {
  visible: boolean;
  children: React.ReactNode;
}): React.ReactNode {
  const [visited, setVisited] = React.useState(visible);
  React.useEffect(() => {
    if (visible && !visited) setVisited(true);
  }, [visible, visited]);
  return visible || visited ? children : null;
}
