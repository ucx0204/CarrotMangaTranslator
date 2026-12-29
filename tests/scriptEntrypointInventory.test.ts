import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

const {
  buildScriptEntrypointInventory,
} = require("../scripts/script-entrypoint-inventory.cjs");

it("retains direct and transitive script references while detecting genuinely orphaned roots", () => {
  const temp = mkdtempDisposableSync(join(tmpdir(), "mgt-entrypoints-"));
  function write(relative: string, text: string) {
    const path = join(temp.path, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  try {
    write(
      "package.json",
      JSON.stringify({ scripts: { start: "node scripts/start.cjs" } }),
    );
    write(
      "scripts/manual-entrypoints.json",
      JSON.stringify({ schemaVersion: 1, entries: [] }),
    );
    write("scripts/start.cjs", 'require("./helper.cjs")');
    write("scripts/helper.cjs", "run()");
    write("scripts/job.mjs", "run()");
    write("scripts/utility.cjs", "run()");
    write("scripts/probe.mjs", "run()");
    write("scripts/child.cjs", "run()");
    write("scripts/missing.mjs", 'require("./child.cjs")');
    write("tests/nested/demo.test.ts", 'require("../scripts/utility.cjs")');
    write("src/worker.py", 'execute("probe.mjs")');
    write("src/detail.tsx", 'const unused = "missing"');
    write(".github/workflows/release.yml", "run: node scripts/job.mjs");
    expect(buildScriptEntrypointInventory(temp.path)).toEqual({
      entries: [
        "scripts/helper.cjs",
        "scripts/job.mjs",
        "scripts/probe.mjs",
        "scripts/start.cjs",
        "scripts/utility.cjs",
      ],
      manualEntries: [],
      orphans: ["scripts/child.cjs", "scripts/missing.mjs"],
    });
  } finally {
    temp.remove();
  }
});
