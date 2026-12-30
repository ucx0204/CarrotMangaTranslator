/** Protect the page rule and all ink beyond it. Keep vertical, then
 * horizontal clipping separate so the second pass sees prior edits even
 * when the caller reuses a buffer for the stroke and the matte. */
export function retainTerminalPanelRule(
  field: { tone: Uint8Array; width: number; height: number },
  core: Uint8Array,
  matte: Uint8Array,
  radius: number,
) {
  const { width, height } = field;
  let found = false;
  for (const vertical of [true, false]) {
    const counts = new Uint32Array(vertical ? width : height);
    const extent = vertical ? height : width;
    const { first, last } = panelRuleCounts(
      field.tone,
      core,
      width,
      vertical,
      counts,
    );
    for (const sign of [-1, 1]) {
      const endpoint = sign < 0 ? first : last;
      const rule = firstRuleBeyondInk(counts, extent, endpoint, sign, radius);
      if (rule === undefined) continue;
      found = true;
      clearRuleSide(matte, width, vertical, rule, sign);
    }
  }
  return found;
}

function panelRuleCounts(
  tone: Uint8Array,
  core: Uint8Array,
  width: number,
  vertical: boolean,
  counts: Uint32Array,
) {
  let first = counts.length,
    last = -1;
  for (let row = 0, y = 0; row < tone.length && width > 0; row += width, y++) {
    const end = Math.min(tone.length, row + width);
    for (let i = row; i < end; i++) {
      const pos = vertical ? i - row : y;
      if (tone[i] < 75) counts[pos]++;
      if (!core[i]) continue;
      first = Math.min(first, pos);
      last = Math.max(last, pos);
    }
  }
  return { first, last };
}

function clearRuleSide(
  matte: Uint8Array,
  width: number,
  vertical: boolean,
  rule: number,
  sign: number,
) {
  if (!vertical) {
    if (sign < 0) matte.fill(0, 0, (rule + 1) * width);
    else matte.fill(0, rule * width);
    return;
  }
  const start = sign < 0 ? 0 : rule;
  const end = sign < 0 ? rule + 1 : width;
  for (let offset = 0; offset < matte.length; offset += width) {
    matte.fill(0, offset + start, offset + end);
  }
}

function firstRuleBeyondInk(
  counts: Uint32Array,
  extent: number,
  endpoint: number,
  sign: number,
  radius: number,
) {
  for (let step = -2; step <= radius; step++) {
    const pos = endpoint + sign * step;
    if (counts[pos] >= 0.76 * extent && counts[pos + sign] >= 0.72 * extent)
      return pos;
  }
}
