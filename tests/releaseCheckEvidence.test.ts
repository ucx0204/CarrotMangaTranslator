import { createHash } from "node:crypto";
import { mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AdmZip from "adm-zip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";

const {
  releaseSource,
  restoreReleaseCheck,
} = require("../scripts/restore-release-check.cjs");
const {
  shardIssuer,
  validateShardReceipts,
} = require("../scripts/check-test-shards.cjs");
const { createStages } = require("../scripts/check.cjs") as {
  createStages(options?: { phase: "build" | "merge" }): { id: string }[];
};
const fs = require("node:fs") as typeof import("node:fs");
const head = "a".repeat(40);
const repo = "example/project";
const checkPath = ".github/workflows/check.yml";
const env = {
  GITHUB_REPOSITORY: repo,
  GITHUB_REPOSITORY_ID: "73",
  GITHUB_SHA: head,
  GITHUB_REF: "refs/heads/master",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  MGT_RELEASE_DEFAULT_BRANCH: "master",
};
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const time = (n: number) => new Date(n * 1000).toISOString();
const indices = [1, 2, 3, 4];
const roots: ReturnType<typeof mkdtempDisposableSync>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) root.remove();
});

function pushFixture(mac = false) {
  const root = mkdtempDisposableSync(join(tmpdir(), "mgt-release-check-"));
  roots.push(root);
  const platform = mac ? "darwin" : "win32",
    arch = mac ? "arm64" : "x64",
    prefix = mac ? "macos-arm64" : "windows";
  const source = releaseSource(env, head, platform, arch);
  const workflow = { path: checkPath, id: 19, name: "Check" };
  const run = {
    id: 77,
    run_attempt: mac ? 2 : 1,
    run_number: 123,
    workflow_id: 19,
    path: checkPath,
    head_sha: head,
    head_branch: "master",
    repository: { id: 73 },
    head_repository: { id: 73 },
    event: "push",
    status: "completed",
    conclusion: "success",
  };
  const current = { ...run };
  const runs = [run];
  const attempt = (index: number) => (mac && index === 2 ? 2 : 1);
  const job = (name: string, id: number, run_attempt: number) => ({
    name,
    id,
    run_id: 77,
    run_attempt,
    head_sha: head,
    runner_id: 1000 + id,
    created_at: time(100 * run_attempt),
    started_at: time(100 * run_attempt + 5),
    completed_at: time(100 * run_attempt + 60),
    steps: [
      {
        name: "Upload successful test shard",
        status: "completed",
        conclusion: "success",
      },
    ],
    status: "completed",
    conclusion: "success",
  });
  const jobs = [
    job(prefix + "-check", 44, run.run_attempt),
    job(prefix + "-build", 11, run.run_attempt),
    ...indices.map((i) =>
      job(prefix + "-tests (" + i + ")", attempt(i) * 20 + i, attempt(i)),
    ),
  ];
  const inherited = jobs
    .filter((j) => j.run_attempt < run.run_attempt)
    .map((j) => ({
      ...j,
      id: 100 + j.id,
      created_at: time(200),
      run_attempt: 2,
    }));
  jobs.push(...inherited);
  if (mac)
    jobs.push({ ...job(prefix + "-tests (2)", 22, 1), conclusion: "failure" });
  const receipts = indices.map((index) => ({
    index,
    count: 4,
    commit: head,
    platform,
    arch,
    files: ["tests/" + index + ".test.ts"],
    issuer: shardIssuer({
      ...env,
      GITHUB_EVENT_NAME: "push",
      GITHUB_WORKFLOW_REF: repo + "/" + checkPath + "@refs/heads/master",
      GITHUB_WORKFLOW_SHA: head,
      GITHUB_RUN_ID: "77",
      GITHUB_JOB: prefix + "-tests",
      GITHUB_RUN_ATTEMPT: String(attempt(index)),
    }),
    blobSha256: hash(Buffer.from("test report " + index)),
  }));
  const archives = new Map<string, Buffer>();
  const artifacts = indices.map((index) => ({
    id: 100 + index,
    name: "test-shard-" + (mac ? "macOS" : "Windows") + "-" + index,
    expired: false,
    created_at: time(attempt(index) * 100 + 52),
    size_in_bytes: 0,
    digest: "",
    workflow_run: {
      id: 77,
      head_sha: head,
      head_branch: "master",
      repository_id: 73,
      head_repository_id: 73,
    },
  }));
  function pack(index: number, extra = false) {
    const zip = new AdmZip();
    zip.addFile(
      "receipts/" + index + ".json",
      Buffer.from(JSON.stringify(receipts[index - 1])),
    );
    zip.addFile(
      "blobs/" + index + ".json",
      Buffer.from("test report " + index),
    );
    if (extra) zip.addFile("unknown.txt", Buffer.from("unexpected"));
    const bytes = zip.toBuffer();
    const item = artifacts[index - 1];
    item.size_in_bytes = bytes.length;
    item.digest = "sha256:" + hash(bytes);
    archives.set("artifacts/" + item.id + "/zip", bytes);
  }
  for (const index of indices) pack(index);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
  function read(key: string) {
    if (key === "workflows/check.yml") return encode(workflow);
    if (
      key ===
      "workflows/19/runs?branch=master&event=push&head_sha=" +
        head +
        "&per_page=10"
    )
      return encode({ workflow_runs: runs });
    if (key === "runs/77") return encode(current);
    if (key === "runs/77/artifacts?per_page=100")
      return encode({ artifacts, total_count: artifacts.length });
    const match = /^runs\/77\/attempts\/(\d+)\/jobs\?per_page=100$/u.exec(key);
    if (match) {
      const rows = jobs.filter((j) => j.run_attempt === Number(match[1]));
      return encode({ jobs: rows, total_count: rows.length });
    }
    const archive = archives.get(key);
    if (!archive) throw new Error("Unexpected API path " + key);
    return archive;
  }
  return {
    root: root.path,
    workflow,
    run,
    current,
    runs,
    jobs,
    inherited,
    artifacts,
    receipts,
    pack,
    restore: () => restoreReleaseCheck(source, read, root.path),
  };
}

describe("trusted release test reports", () => {
  it.each([false, true])(
    "restores all reports for the correct platform, including mixed run attempts (macOS %s)",
    async (mac) => {
      const f = pushFixture(mac);
      await expect(f.restore()).resolves.toBe(77);
      const reports = join(f.root, "check-shards");
      expect(readdirSync(f.root)).toEqual(["check-shards"]);
      const receipts = indices.map((i) =>
        JSON.parse(
          readFileSync(join(reports, "receipts", i + ".json"), "utf8"),
        ),
      );
      expect(receipts).toEqual(f.receipts);
      for (const i of indices)
        expect(hash(readFileSync(join(reports, "blobs", i + ".json")))).toBe(
          receipts[i - 1].blobSha256,
        );
      expect(
        validateShardReceipts(
          receipts,
          indices.map((i) => "tests/" + i + ".test.ts"),
          {
            commit: head,
            platform: mac ? "darwin" : "win32",
            arch: mac ? "arm64" : "x64",
          },
        ),
      ).toBe(4);
      await expect(f.restore()).rejects.toThrow("clean release workspace");
    },
  );
  it.runIf(process.platform === "win32")(
    "publishes the verified directory intact after one Windows lock",
    async () => {
      const f = pushFixture();
      const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
        throw Object.assign(new Error("temporary directory lock"), {
          code: "EPERM",
        });
      });
      await expect(f.restore()).resolves.toBe(77);
      expect(rename.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(rename.mock.calls[1]).toEqual(rename.mock.calls[0]);
      expect(readdirSync(f.root)).toEqual(["check-shards"]);
      for (const index of indices)
        expect(
          hash(
            readFileSync(
              join(f.root, "check-shards", "blobs", index + ".json"),
            ),
          ),
        ).toBe(f.receipts[index - 1].blobSha256);
    },
  );
  it.runIf(process.platform === "win32")(
    "leaves a competing evidence directory untouched between rename attempts",
    async () => {
      const f = pushFixture();
      const target = join(f.root, "check-shards");
      const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
        fs.mkdirSync(target);
        fs.writeFileSync(join(target, "other"), "present");
        throw Object.assign(new Error("temporary directory lock"), {
          code: "EPERM",
        });
      });
      await expect(f.restore()).rejects.toThrow("clean release workspace");
      expect(rename).toHaveBeenCalledTimes(1);
      expect(readdirSync(target)).toEqual(["other"]);
      expect(readFileSync(join(target, "other"), "utf8")).toBe("present");
    },
  );
  it.each(["EPERM", "EACCES"])(
    "fails a permanent %s without accepting partial evidence",
    async (code) => {
      const f = pushFixture();
      const error = Object.assign(new Error("cannot publish"), { code });
      const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {
        throw error;
      });
      await expect(f.restore()).rejects.toBe(error);
      expect(rename).toHaveBeenCalledTimes(
        process.platform === "win32" && code === "EPERM" ? 3 : 1,
      );
      expect(readdirSync(f.root)).toEqual([]);
    },
  );
  it("never issues reusable pull request or manual evidence", () => {
    for (const event of [
      "pull_request",
      "workflow_dispatch",
      "pull_request_target",
    ])
      expect(shardIssuer({ ...env, GITHUB_EVENT_NAME: event })).toBeUndefined();
  });
  it("rejects a substituted checkout, release ref, event or target", () => {
    for (const invalid of [
      { GITHUB_REF: "refs/heads/next" },
      { GITHUB_EVENT_NAME: "push" },
      { GITHUB_REPOSITORY_ID: "" },
      { GITHUB_SHA: "b".repeat(40) },
    ]) {
      expect(() =>
        releaseSource({ ...env, ...invalid }, head, "darwin", "arm64"),
      ).toThrow();
    }
    expect(() => releaseSource(env, head, "darwin", "x64")).toThrow();
    expect(() => releaseSource(env, head, "win32", "arm64")).toThrow();
  });
  type Fixture = ReturnType<typeof pushFixture>;
  const incomplete: [string, (f: Fixture) => void][] = [
    [
      "a different workflow",
      (f) => {
        f.workflow.path = ".github/workflows/untrusted.yml";
      },
    ],
    [
      "a replaced workflow id",
      (f) => {
        f.run.workflow_id = 33;
      },
    ],
    [
      "a PR",
      (f) => {
        f.run.event = "pull_request";
      },
    ],
    [
      "a fork",
      (f) => {
        f.run.head_repository.id = 74;
      },
    ],
    [
      "another ref",
      (f) => {
        f.run.head_branch = "next";
      },
    ],
    [
      "another commit",
      (f) => {
        f.run.head_sha = "b".repeat(40);
      },
    ],
    [
      "a newer failure",
      (f) => {
        f.runs.push({ ...f.run, run_number: 124, conclusion: "failure" });
      },
    ],
    [
      "a newer cancelled push even when the previous Check passed",
      (f) => {
        f.runs.push({ ...f.run, run_number: 124, conclusion: "cancelled" });
      },
    ],
    [
      "a skipped platform gate after cancellation",
      (f) => {
        f.jobs[0].conclusion = "skipped";
      },
    ],
    [
      "a Check cancelled while the evidence was being restored",
      (f) => {
        f.current.conclusion = "cancelled";
      },
    ],
    [
      "an incomplete platform gate",
      (f) => {
        f.jobs[0].status = "in_progress";
      },
    ],
    [
      "a skipped build",
      (f) => {
        f.jobs[1].conclusion = "skipped";
      },
    ],
    [
      "a failed shard",
      (f) => {
        f.jobs[3].conclusion = "failure";
      },
    ],
    [
      "a missing job",
      (f) => {
        f.jobs.splice(5, 1);
      },
    ],
    [
      "two jobs claiming the same shard",
      (f) => {
        f.jobs.push({ ...f.jobs[5], id: 55, run_attempt: 2 });
      },
    ],
    [
      "a restarted shard",
      (f) => {
        f.inherited[0].started_at = time(210);
      },
    ],
    [
      "a changed runner",
      (f) => {
        f.inherited[0].runner_id++;
      },
    ],
    [
      "a failed inherited shard",
      (f) => {
        f.inherited[0].conclusion = "failure";
      },
    ],
    [
      "a forged copy time",
      (f) => {
        f.inherited[0].created_at = time(100);
      },
    ],
    [
      "a stale archive from an earlier attempt",
      (f) => {
        f.artifacts[1].created_at = time(150);
      },
    ],
    [
      "a skipped upload",
      (f) => {
        f.jobs[3].steps[0].conclusion = "skipped";
      },
    ],
    [
      "an expired archive",
      (f) => {
        f.artifacts[3].expired = true;
      },
    ],
    [
      "a foreign archive",
      (f) => {
        f.artifacts[3].workflow_run.repository_id = 901;
      },
    ],
    [
      "an archive without a digest",
      (f) => {
        f.artifacts[3].digest = "";
      },
    ],
    [
      "a missing archive",
      (f) => {
        f.artifacts.pop();
      },
    ],
    [
      "a duplicate archive",
      (f) => {
        f.artifacts.push(f.artifacts[2]);
      },
    ],
    [
      "a pre-issuer report",
      (f) => {
        f.receipts[3].issuer = undefined;
        f.pack(4);
      },
    ],
    [
      "a different Node version",
      (f) => {
        f.receipts[3].issuer.node = "v1.0.0";
        f.pack(4);
      },
    ],
    [
      "a concurrent rerun",
      (f) => {
        f.current.run_attempt++;
      },
    ],
  ];
  it.each(incomplete)(
    "requires the full check on %s, without partial reports",
    async (_label, mutate) => {
      const f = pushFixture(true);
      mutate(f);
      await expect(f.restore()).resolves.toBeUndefined();
      expect(readdirSync(f.root)).toEqual([]);
    },
  );
  const tampered: [string, (f: Fixture) => void, RegExp][] = [
    [
      "archive digest",
      (f) => {
        f.artifacts[3].digest = "sha256:" + "0".repeat(64);
      },
      /archive checksum/,
    ],
    [
      "unexpected archive content",
      (f) => {
        f.pack(4, true);
      },
      /inventory/,
    ],
    [
      "report digest",
      (f) => {
        f.receipts[3].blobSha256 = "0".repeat(64);
        f.pack(4);
      },
      /blob checksum/,
    ],
    [
      "receipt commit",
      (f) => {
        f.receipts[3].commit = "b".repeat(40);
        f.pack(4);
      },
      /commit/,
    ],
    [
      "receipt target",
      (f) => {
        f.receipts[3].arch = "x64";
        f.pack(4);
      },
      /architecture/,
    ],
    [
      "issuer workflow",
      (f) => {
        f.receipts[3].issuer.workflowRef =
          repo + "/" + checkPath + "@refs/heads/dev";
        f.pack(4);
      },
      /issuer mismatch/,
    ],
    [
      "issuer revision",
      (f) => {
        f.receipts[3].issuer.workflowSha = "b".repeat(40);
        f.pack(4);
      },
      /issuer mismatch/,
    ],
    [
      "issuer run",
      (f) => {
        f.receipts[3].issuer.runId = "88";
        f.pack(4);
      },
      /issuer mismatch/,
    ],
    [
      "issuer job",
      (f) => {
        f.receipts[3].issuer.job = "windows-tests";
        f.pack(4);
      },
      /issuer mismatch/,
    ],
    [
      "issuer attempt",
      (f) => {
        f.receipts[3].issuer.attempt = 3;
        f.pack(4);
      },
      /invalid run attempt/,
    ],
  ];
  it.each(tampered)(
    "stops on mismatched %s, clearing staged reports",
    async (_label, mutate, message) => {
      const f = pushFixture(true);
      mutate(f);
      await expect(f.restore()).rejects.toThrow(message);
      expect(readdirSync(f.root)).toEqual([]);
    },
  );
});

describe("release gates", () => {
  const yaml = (path: string) =>
    parseYaml(readFileSync(join(process.cwd(), ".github", path), "utf8"));
  it("retains every check and only uses the token when restoring reports", () => {
    const steps = yaml("actions/release-check/action.yml").runs.steps;
    expect(steps[0]).toMatchObject({
      id: "evidence",
      env: { GH_TOKEN: "${{ github.token }}" },
      run: "node scripts/restore-release-check.cjs",
    });
    expect(steps.slice(1)).toEqual([
      expect.objectContaining({
        if: "steps.evidence.outputs.reuse != 'true'",
        run: "npm run check",
      }),
      expect.objectContaining({
        if: "steps.evidence.outputs.reuse == 'true'",
        run: "npm run check -- --phase=build",
      }),
      expect.objectContaining({
        if: "steps.evidence.outputs.reuse == 'true'",
        run: "npm run check -- --phase=merge",
      }),
    ]);
    expect(JSON.stringify(steps.slice(1))).not.toContain("token");
    expect(JSON.stringify(steps)).not.toContain("continue-on-error");
    const replay = [
      ...createStages({ phase: "build" }),
      ...createStages({ phase: "merge" }),
    ];
    expect([...new Set(replay.map((x) => x.id))].sort()).toEqual(
      createStages()
        .map((x) => x.id)
        .sort(),
    );
  });
  it.each([
    ["release.yml", "build"],
    ["mac-release.yml", "build_verify"],
  ])("keeps metadata and publish approval gates on %s", (file, key) => {
    const { jobs } = yaml("workflows/" + file);
    const build = jobs[key];
    expect(build.permissions).toEqual({ contents: "read", actions: "read" });
    const actions = build.steps.map(
      (s: { uses?: string; id?: string }) => s.uses ?? s.id,
    );
    expect(actions.indexOf("release_meta")).toBeGreaterThanOrEqual(0);
    const replay = actions.indexOf("./.github/actions/release-check");
    expect(replay).toBeGreaterThan(actions.indexOf("release_meta"));
    expect(jobs.publish.environment).toBe("release");
    expect(jobs.publish.if).toContain(
      "needs." + key + ".result == 'success' && !inputs.verify_only",
    );
    expect(jobs.publish.permissions).toEqual({ contents: "write" });
    if (key === "build_verify") {
      expect(build.steps[replay].if).toContain(
        "!inputs.use_v3100_verifier && !inputs.use_v3110_signing_limit",
      );
      expect(build.steps[replay + 1].if).toContain(
        "inputs.use_v3100_verifier || inputs.use_v3110_signing_limit",
      );
      expect(build.steps[replay + 1].run).toBe("npm run check");
    }
  });
});
