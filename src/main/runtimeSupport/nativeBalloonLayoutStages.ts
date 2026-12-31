export const balloonLayoutStages = {
  layoutMaskBytes: ["uint32_t"],
  packLayoutMask: ["uint32_t", "uint8_t"],
  unpackLayoutMask: ["uint8_t", "uint32_t"],
} as const;
