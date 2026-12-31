export function caption(across = true, lightInk = false) {
  const width = 48,
    height = 44;
  const bounds = { x: 4, y: 6, w: 36, h: 32 };
  const mask = { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
  const core = {
    bounds: { x: 14, y: 14, w: 12, h: 14 },
    data: new Uint8Array(168).fill(1),
  };
  const source = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < bounds.h; y++)
    for (let x = 0; x < bounds.w; x++) {
      const at = 4 * ((bounds.y + y) * width + bounds.x + x),
        level = lightInk
          ? 160 - (across ? x : y) * 2
          : 100 + (across ? x : y) * 2;
      source.fill(level, at, at + 3);
    }
  const clean = Buffer.from(source);
  for (let y = 15; y < 26; y++)
    for (let x = 16; x < 19; x++) {
      const at = (y * width + x) * 4;
      source.fill(lightInk ? 250 : 15, at, at + 3);
    }
  const generated = Buffer.alloc(width * height * 4, 42);
  for (let i = 3; i < generated.length; i += 4) generated[i] = 255;
  return {
    input: {
      source,
      generated,
      width,
      crop: { x: 0, y: 0, w: width, h: height },
    },
    mask,
    core,
    clean,
  };
}

export function fixture(value = 255) {
  const width = 60,
    height = 60;
  const source = Buffer.alloc(width * height * 4, value);
  const generated = Buffer.alloc(source.length, 120);
  const constraint = {
    bounds: { x: 20, y: 20, w: 20, h: 20 },
    data: new Uint8Array(400).fill(1),
  };
  for (let i = 0; i < width * height; i++) source[i * 4 + 3] = 77;
  for (let y = 24; y < 36; y++)
    for (let x = 24; x < 36; x++) {
      for (let channel = 0; channel < 3; channel++)
        source[(y * width + x) * 4 + channel] = 255 - value;
    }
  return {
    source,
    generated,
    constraint,
    width,
    height,
    crop: { x: 0, y: 0, w: width, h: height },
  };
}

export function outlinedBubble(color = [255, 255, 255]) {
  const f = fixture();
  for (let i = 0; i < f.width * f.height; i++)
    for (let c = 0; c < 3; c++) f.source[i * 4 + c] = color[c];
  // The erasure boundary abuts an inked frame; its outside ring is not paper.
  for (let y = 19; y <= 40; y++)
    for (const x of [19, 40])
      f.source.fill(0, (y * f.width + x) * 4, (y * f.width + x) * 4 + 3);
  const core = {
    bounds: { x: 27, y: 27, w: 6, h: 6 },
    data: new Uint8Array(36).fill(1),
  };
  for (let y = 27; y < 33; y++)
    for (let x = 27; x < 33; x++)
      f.source.fill(128, (y * f.width + x) * 4, (y * f.width + x) * 4 + 3);
  return { ...f, speechBubble: true, core };
}
