import { useMemo } from "react";
import {
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";

// useSensor keys its activators by the options object. Replacing it on a
// selection change would notify every sortable item in the whole panel.
const keyboardOptions = { coordinateGetter: sortableKeyboardCoordinates };

export function useStandardDndSensors(
  distance = 6,
): ReturnType<typeof useSensors> {
  const pointerOptions = useMemo(
    () => ({ activationConstraint: { distance } }),
    [distance],
  );
  return useSensors(
    useSensor(PointerSensor, pointerOptions),
    useSensor(KeyboardSensor, keyboardOptions),
  );
}

export function moveItemById<T>(
  items: T[],
  activeId: string,
  overId: string,
  getId: (item: T) => string,
): T[] {
  const oldIndex = items.findIndex((item) => getId(item) === activeId);
  const newIndex = items.findIndex((item) => getId(item) === overId);
  if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) {
    return items;
  }
  const next = [...items];
  const [item] = next.splice(oldIndex, 1);
  next.splice(newIndex, 0, item);
  return next;
}

export function insertItemAt<T>(items: T[], item: T, index: number): T[] {
  const next = [...items];
  next.splice(Math.max(0, Math.min(index, next.length)), 0, item);
  return next;
}
