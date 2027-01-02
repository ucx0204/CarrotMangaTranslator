import React from "react";
import { ShortcutBindingsContext } from "./lib/shortcuts/shortcutBindingsContext";
import { useAppSessionModel } from "./app/useAppSessionModel";
import { AppSessionView } from "./app/session/AppSessionView";
import { ModelTaskQueueContext } from "./hooks/modelTaskQueue";
import {
  useModelTaskQueue,
  type QueueOptions,
} from "./hooks/useModelTaskQueue";
import "./styles.css";

export function AppSession(): React.JSX.Element {
  const { queueOptions, ...viewProps } = useAppSessionModel();
  return (
    <ShortcutBindingsContext.Provider
      value={viewProps.shortcutHelpProps.overrides}
    >
      <TaskQueueProvider options={queueOptions}>
        <AppSessionView {...viewProps} />
      </TaskQueueProvider>
    </ShortcutBindingsContext.Provider>
  );
}

function TaskQueueProvider({
  options,
  children,
}: React.PropsWithChildren<{ options: QueueOptions }>) {
  const value = useModelTaskQueue(options);
  return (
    <ModelTaskQueueContext.Provider value={value}>
      {children}
    </ModelTaskQueueContext.Provider>
  );
}
