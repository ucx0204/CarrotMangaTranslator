// PyPI 1.26.0 loads with Hayai's CUDA 12.6 DLLs. The 1.30.0 wheel needs CUDA 13.
// Keep the existing 1.30.0 CPython 3.13 filename and cache for Qwen installs.
type WheelPin = readonly [bytes: number, sha256: string, pypiPath: string];
const cuda12: Record<string, WheelPin> = {
  cp311: [
    226539455,
    "cc5329aad02d9745cc3ae9cdb185bfa1aad242a7bf89b8c471280002ec40f98a",
    "ef/26/a417b7a1cdbbf56a389bfcd399255be23f30e5721e3e519472fe8dde9c99",
  ],
  cp312: [
    226548963,
    "5f49c44689894650990e4c8a857d2edafc276fbd79bba57ceb224bd18d25d491",
    "a4/e4/9b378a5466ea0bed65e5beb8e09254973c580a6522810a38afbcc45e5105",
  ],
  cp313: [
    226548083,
    "6ab9f9c741d2e239b2e321ab0d389c04329d4ab7f11e3b92dd3aa7db1c59dee4",
    "67/3f/59f1777a394625ecc9a85636de57dc47c25dbb5f888da050f1463955a0ce",
  ],
  cp314: [
    229142768,
    "3e592439b0183d303c2374517b5b392599a3d50b2dc9de949b9b15731ac921c9",
    "41/e7/923298431e669567d7ccc2a4c898b6534a47641a051569fd97165fe6d9b8",
  ],
};
const cuda13: Record<string, WheelPin> = {
  cp311: [
    160469661,
    "fea66ebd743717de6f254955293b5f978825be7867c87a99c4a0ac1fe6f1d763",
    "3f/e2/626586334da2356be4a9f0fa9864a9fc6406c6b128887258de091ffbf1be",
  ],
  cp312: [
    160478594,
    "882da66f936e1f560b155118c5953dc45268cd92893abb8d31a940f4d1effb36",
    "19/ef/e15db03ea1fce9bc60349add2604df8c39abac10d28d4eef27b621845139",
  ],
  cp313: [
    160479611,
    "cf494da233f3fc02bbeb2a3178e3ace7361b6b4fef7031b19c1e5aed5e9328ce",
    "7e/d3/50fba71f4174f25f1e677ffe4b2ebc9f6c2a2aa8093c12e82c93792fd4e8",
  ],
  cp314: [
    161124661,
    "794fc118cdbf340ed02b44c7527e557ea51746002d48105d493ea41f0c9a60d0",
    "50/fe/ed63f743d546fd089f98cfd415790b231ae8d3dba2208df8d22811f788a5",
  ],
};

export function koharuCudaWheel(profile: string) {
  const match = /^(cp31[1-4])-cu(12|13)$/.exec(profile);
  if (!match)
    throw new Error(`Unsupported KoharuLayout CUDA runtime: ${profile}`);
  const [, abi, major] = match;
  const [bytes, expectedSha256, pypiPath] = (major === "12" ? cuda12 : cuda13)[
    abi
  ];
  const version = major === "12" ? "1.26.0" : "1.30.0";
  const fileName = `onnxruntime_gpu-${version}-${abi}-${abi}-win_amd64.whl`;
  return {
    version,
    fileName,
    expectedSha256,
    bytes,
    url: `https://files.pythonhosted.org/packages/${pypiPath}/${fileName}`,
  };
}
