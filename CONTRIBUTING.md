# Contributing

Thank you for helping improve Carrot Manga Translator. Focused bug reports,
tests, documentation updates, and pull requests are welcome.

## Before you start

- Search the existing [issues](https://github.com/ucx0204/CarrotMangaTranslator/issues)
  and
  [pull requests](https://github.com/ucx0204/CarrotMangaTranslator/pulls)
  before opening a duplicate.
- For a large feature or architecture change, open an issue first so the scope
  and platform impact can be discussed.
- Report security vulnerabilities privately as described in
  [SECURITY.md](SECURITY.md), not in a public issue.

## Protect private and copyrighted material

- Do not include API keys, access tokens, authorization headers, private
  images, unredacted logs, or personal file-system paths in an issue or pull
  request.
- Use images you created, images you have permission to share, or the
  repository's CC BY-SA 3.0 `Haruko` sample when a visual fixture is needed.
- Do not commit local application data, downloaded models or runtimes, build
  artifacts, caches, or raw diagnostic logs.

## Development setup

The primary development flow uses Node.js 26.14.0 (`.node-version`), npm 12.2.3
(`packageManager`), Git, and Windows. Native runner builds use Rust/Cargo 1.100.1
(`rust-toolchain.toml`). Use the latest official stable releases, including
non-LTS and major upgrades, after updating these pins and validating compatibility.
CI installs the same Node.js and npm versions.
Platform-specific macOS changes also need validation through the public macOS
workflow or an appropriate Apple Silicon environment.

```powershell
npm install
npm run dev
```

Read [docs/architecture.md](docs/architecture.md) before changing process
boundaries, shared contracts, IPC, runtime adapters, error handling, or test
structure.

The compiler and type checks use TypeScript 7 through the `typescript-native-compiler`
npm alias. The `typescript` dependency aliases `@typescript/typescript6` so
ESLint and repository AST tools retain the supported TypeScript API. Use the
npm scripts for builds and checks; importing `typescript` is for AST tooling.
See the [TypeScript 7 migration guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).

Vitest 5 requires Node.js 22.12 or newer. Coverage manifest schema 3 retains
the historical Vitest 4 baseline hashes under `provenance` and keeps the exact
coverage floors unchanged. `toolchain` pins the current measurement versions
and validated Node/V8 families. A tool upgrade must pass those existing floors.
Zod 4 schemas use `partialRecord` where stored settings and receipts intentionally
contain only some enum keys; keep those sparse persisted contracts compatible.

ONNX Node and Web are pinned to 1.30.0. Sealed model contracts retain their
original 1.27.0 provenance; the loader explicitly accepts that contract version
on 1.30.0 while rejecting other unvalidated version pairs. The 2026-10-04
fixed-input encoder/ranker comparison produced identical WASM outputs and a
maximum CPU absolute difference of 4.77e-7. This is runtime compatibility evidence,
not a new model quality evaluation. Update packaging paths and benchmark runtime
hashes together with the npm pins, and keep model artifacts unchanged.

## Making a change

1. Keep the change focused and avoid unrelated formatting or generated-file
   churn.
2. Add or update behavior tests for fixes and user-visible changes.
3. Update the relevant README, privacy notice, release documentation, or
   third-party notice when behavior or dependencies change.
4. Run the complete repository check:

   ```powershell
   npm run check
   ```

5. Explain the user impact, implementation boundary, and validation in the pull
   request.

Changes proposed by accounts that are not listed as project authors or
committers require maintainer review before merge. Release and signing controls
are described in [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).

## License

By contributing, you agree that your contribution is distributed under the
repository's [GPL-3.0-only license](LICENSE). Do not add code, models, fonts,
images, or other assets whose license is incompatible or cannot be documented.
