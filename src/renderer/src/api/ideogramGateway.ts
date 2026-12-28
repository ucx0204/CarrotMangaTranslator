import { createMangaDomainGateway } from "./mangaGateway";

export const ideogramGateway = createMangaDomainGateway("Ideogram", [
  "previewIdeogramLettering",
  "approveIdeogramLettering",
  "cancelIdeogramLettering",
  "onIdeogramLetteringProgress",
] as const);
