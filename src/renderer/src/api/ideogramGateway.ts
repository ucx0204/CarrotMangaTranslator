import { createMangaDomainGateway } from "./mangaGateway";

export const ideogramGateway = createMangaDomainGateway("Ideogram", [
  "previewIdeogramLettering",
  "approveIdeogramLettering",
  "commitIdeogramLettering",
  "cancelIdeogramLettering",
  "onIdeogramLetteringProgress",
] as const);
