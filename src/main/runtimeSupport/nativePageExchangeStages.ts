export const pageExchangeStages = {
  controlColor: ["uint8_t", "uint32_t", "uint8_t"],
  previewGray: ["uint8_t", "uint8_t"],
  repairSeed: ["uint8_t", "uint8_t", "uint8_t", "uint8_t", "uint8_t", "double"],
  repairOpacity: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "double",
  ],
  backgroundWeights: ["uint8_t", "uint32_t", "double"],
  repairTone: ["uint8_t", "uint8_t", "uint8_t", "uint8_t", "uint32_t"],
  registrationReport: [
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint8_t",
    "double",
    "double",
  ],
} as const;
