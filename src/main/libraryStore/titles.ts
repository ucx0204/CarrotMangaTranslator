export function sanitizeTitle(title: string, fallback: string): string {
  const trimmed = title.trim();
  return trimmed || fallback;
}

export function makeUniqueTitleInList(
  desired: string,
  used: Set<string>,
  maxLength = Infinity,
): string {
  if (!used.has(desired)) {
    used.add(desired);
    return desired;
  }

  let index = 1;
  let next: string;
  do {
    const suffix = ` (${index++})`;
    next = desired.slice(0, maxLength - suffix.length) + suffix;
  } while (used.has(next));
  used.add(next);
  return next;
}
