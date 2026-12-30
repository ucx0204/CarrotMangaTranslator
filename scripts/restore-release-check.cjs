// @ts-check
// A release reruns the coverage merge, static checks, build and smoke tests.
// An unavailable Check receipt means a full local check. Evidence that claims
// to be from this commit and fails integrity checks must stop the release.
const { execFileSync, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const {
  appendFileSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  writeFileSync,
} = fs;
const { join } = require("node:path");
const { buffer } = require("node:stream/consumers");
const { setTimeout: wait } = require("node:timers/promises");
const { fromBufferPromise } = require("yauzl");

const checkPath = ".github/workflows/check.yml";
const indexes = [1, 2, 3, 4];
const maxArchive = 256 * 1024 * 1024;

/**
 * @typedef {(path:string)=>Buffer} ReadApi
 * @typedef {{id:number;head_repository:{id:number};repository:{id:number};head_sha:string;head_branch:string;event:string;status:string;conclusion:string;workflow_id:number;run_attempt:number;run_number:number;path:string}} Run
 * @typedef {{name:string;status:string;conclusion:string}} Step
 * @typedef {Step & {id:number;run_id:number;run_attempt:number;head_sha:string;runner_id:number;started_at:string;completed_at:string;created_at:string;steps:Step[]}} Job
 * @typedef {{id:number;name:string;expired:boolean;digest:string;size_in_bytes:number;created_at:string;workflow_run:{id:number;head_sha:string;head_branch:string;repository_id:number;head_repository_id:number}}} Artifact
 * @typedef {ReturnType<typeof releaseSource>} Source
 */
class MissingEvidence extends Error {}

/** @param {NodeJS.ProcessEnv} env @param {string} head @param {string} platform @param {string} arch */
function releaseSource(env, head, platform, arch) {
  const branch = env.MGT_RELEASE_DEFAULT_BRANCH;
  const repo = env.GITHUB_REPOSITORY;
  const repositoryId = Number(env.GITHUB_REPOSITORY_ID);
  if (
    !repo ||
    !/^[\w.-]+\/[\w.-]+$/u.test(repo) ||
    !(repositoryId > 0) ||
    !Number.isSafeInteger(repositoryId)
  )
    throw new Error("Release repository identity is missing");
  if (
    !branch ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_REF !== "refs/heads/" + branch
  )
    throw new Error("Release must use the default branch");
  if (head !== env.GITHUB_SHA || !/^[a-f0-9]{40}$/u.test(head))
    throw new Error("Release checkout does not match the dispatch commit");
  const windows = platform === "win32" && arch === "x64";
  if (!windows && !(platform === "darwin" && arch === "arm64"))
    throw new Error("Unsupported release platform");
  return {
    repo,
    repositoryId,
    branch,
    head,
    platform,
    arch,
    os: windows ? "Windows" : "macOS",
    prefix: windows ? "windows" : "macos-arm64",
  };
}

/** @param {Source} s @param {Run} run @param {number} workflowId */
function trusted(s, run, workflowId) {
  const allowedPaths = [
    checkPath,
    checkPath + "@" + s.branch,
    checkPath + "@refs/heads/" + s.branch,
  ];
  return (
    allowedPaths.includes(run.path) &&
    run.workflow_id === workflowId &&
    run.event === "push" &&
    run.head_branch === s.branch &&
    run.head_sha === s.head &&
    run.repository?.id === s.repositoryId &&
    run.head_repository?.id === s.repositoryId &&
    run.status === "completed" &&
    run.conclusion === "success" &&
    Number.isSafeInteger(run.id) &&
    run.id > 0 &&
    Number.isSafeInteger(run.run_attempt) &&
    run.run_attempt > 0
  );
}

/** @param {Source} s @param {ReadApi} read */
function successfulCheck(s, read) {
  const workflow = JSON.parse(read("workflows/check.yml").toString());
  if (
    workflow.path !== checkPath ||
    workflow.name !== "Check" ||
    !Number.isSafeInteger(workflow.id) ||
    workflow.id < 1
  )
    throw new MissingEvidence("Check workflow unavailable");
  const query = new URLSearchParams({
    branch: s.branch,
    event: "push",
    head_sha: s.head,
    per_page: "10",
  });
  /** @type {Run[]} */
  const runs = JSON.parse(
    read("workflows/" + workflow.id + "/runs?" + query).toString(),
  ).workflow_runs;
  const latest = runs.sort((a, b) => b.run_number - a.run_number)[0];
  if (!latest || !trusted(s, latest, workflow.id))
    throw new MissingEvidence(
      "No successful push Check for the release commit",
    );
  return latest;
}

/** @param {ReadApi} read @param {Run} run @param {number} attempt */
function jobs(read, run, attempt) {
  const path = `runs/${run.id}/attempts/${attempt}/jobs?per_page=100`;
  /** @type {{total_count:number;jobs:Job[]}} */
  const list = JSON.parse(read(path).toString());
  if (!Array.isArray(list.jobs) || list.jobs.length !== list.total_count)
    throw new MissingEvidence("Incomplete Check job inventory");
  return list.jobs;
}

/** @param {Job[]} rows @param {Run} run @param {string} name @param {number} [attempt] */
function successfulJob(rows, run, name, attempt = run.run_attempt) {
  const matches = rows.filter((j) => j.name === name);
  const job = matches[0];
  if (
    matches.length !== 1 ||
    !Number.isSafeInteger(job.id) ||
    job.id < 1 ||
    job.run_attempt !== attempt ||
    job.run_id !== run.id ||
    job.head_sha !== run.head_sha ||
    job.conclusion !== "success" ||
    job.status !== "completed"
  )
    throw new MissingEvidence(
      "No successful " + name + " job in the source run",
    );
  return job;
}

// Re-running failed jobs gives a successful inherited matrix cell a new job
// ID. Its runner and original execution times remain the same. The copy is
// created only after the corresponding real job has already completed.
/** @param {Job} issued @param {Job} latest @param {Artifact} artifact */
function verifyProducerJob(issued, latest, artifact) {
  const start = Date.parse(issued.started_at);
  const finish = Date.parse(issued.completed_at);
  const uploaded = Date.parse(artifact.created_at);
  const uploadedByProducer =
    Array.isArray(issued.steps) &&
    issued.steps.some(
      (step) =>
        step.name === "Upload successful test shard" &&
        step.status === "completed" &&
        step.conclusion === "success",
    );
  if (
    !uploadedByProducer ||
    !(
      Date.parse(issued.created_at) <= start &&
      start <= uploaded &&
      uploaded <= finish
    )
  )
    throw new MissingEvidence("Check archive does not match the issuing job");
  if (issued.id === latest.id) return;
  if (!(
    latest.run_attempt > issued.run_attempt &&
    Number.isSafeInteger(issued.runner_id) &&
    issued.runner_id > 0 &&
    issued.runner_id === latest.runner_id &&
    issued.started_at === latest.started_at &&
    issued.completed_at === latest.completed_at &&
    Date.parse(latest.created_at) >= finish
  ))
    throw new MissingEvidence(
      "The latest Check shard is a different execution",
    );
}

/** @param {Source} s @param {Run} run @param {Artifact[]} items @param {number} index */
function selectArchive(s, run, items, index) {
  const hits = items.filter(
    (a) => a.name === "test-shard-" + s.os + "-" + index,
  );
  const a = hits[0];
  if (
    hits.length !== 1 ||
    a.expired !== false ||
    !Number.isSafeInteger(a.id) ||
    a.id < 1 ||
    !/^sha256:[a-f0-9]{64}$/u.test(a.digest)
  )
    throw new MissingEvidence("Missing or expired Check shard " + index);
  if (
    !Number.isSafeInteger(a.size_in_bytes) ||
    a.size_in_bytes < 1 ||
    a.size_in_bytes > maxArchive
  )
    throw new MissingEvidence("Check archive is not suitable for replay");
  const owner = a.workflow_run;
  if (
    !owner ||
    owner.id !== run.id ||
    owner.repository_id !== s.repositoryId ||
    owner.head_repository_id !== s.repositoryId ||
    owner.head_sha !== s.head ||
    owner.head_branch !== s.branch
  )
    throw new MissingEvidence("Check archive is not bound to this push");
  return a;
}

/** @param {Buffer} bytes */
function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** @param {Buffer} zip @param {Artifact} artifact @param {number} index */
async function unpack(zip, artifact, index) {
  if (
    zip.length !== artifact.size_in_bytes ||
    "sha256:" + digest(zip) !== artifact.digest
  )
    throw new Error("Check shard archive checksum mismatch");
  const archive = await fromBufferPromise(zip, {
    lazyEntries: true,
    strictFileNames: true,
    validateEntrySizes: true,
  });
  const name = index + ".json";
  /** @type {Map<string,Buffer>} */
  const files = new Map();
  try {
    for await (const item of archive.eachEntry()) {
      const key = item.fileName;
      if (key === "blobs/" || key === "receipts/") continue;
      if (
        (key !== "blobs/" + name && key !== "receipts/" + name) ||
        files.has(key)
      )
        throw new Error("Unexpected Check shard archive inventory");
      if (item.uncompressedSize > 2 * maxArchive)
        throw new MissingEvidence(
          "Check shard is too large to replay in memory",
        );
      files.set(key, await buffer(await archive.openReadStreamPromise(item)));
    }
  } finally {
    archive.close();
  }
  const blob = files.get("blobs/" + name),
    receipt = files.get("receipts/" + name);
  if (!blob || !receipt) throw new Error("Incomplete Check shard archive");
  const record = JSON.parse(receipt.toString());
  if (
    record.index !== index ||
    record.count !== 4 ||
    record.blobSha256 !== digest(blob)
  )
    throw new Error("Check shard receipt or blob checksum mismatch");
  return { name, record, receipt, blob };
}

/** @param {Source} s @param {Run} run @param {Awaited<ReturnType<typeof unpack>>["record"]} record */
function producer(s, run, record) {
  const from = record.issuer;
  if (!from || from.node !== process.version)
    throw new MissingEvidence("Check issuer or node version differs");
  if (
    record.platform !== s.platform ||
    record.arch !== s.arch ||
    record.commit !== s.head
  )
    throw new Error("Check receipt commit/platform/architecture mismatch");
  if (
    from.repositoryId !== String(s.repositoryId) ||
    from.workflowRef !== s.repo + "/" + checkPath + "@refs/heads/" + s.branch ||
    from.workflowSha !== s.head ||
    from.runId !== String(run.id) ||
    from.job !== s.prefix + "-tests"
  )
    throw new Error("Check receipt issuer mismatch");
  if (
    !Number.isSafeInteger(from.attempt) ||
    from.attempt < 1 ||
    from.attempt > run.run_attempt
  )
    throw new Error("Check receipt has an invalid run attempt");
  return Number(from.attempt);
}

/** @param {Source} s @param {ReadApi} read @param {string} dir */
async function collect(s, read, dir) {
  const run = successfulCheck(s, read);
  const latest = jobs(read, run, run.run_attempt);
  successfulJob(latest, run, s.prefix + "-build");
  successfulJob(latest, run, s.prefix + "-check");
  /** @type {{total_count:number;artifacts:Artifact[]}} */
  const list = JSON.parse(
    read("runs/" + run.id + "/artifacts?per_page=100").toString(),
  );
  if (
    !Array.isArray(list.artifacts) ||
    list.artifacts.length !== list.total_count
  )
    throw new MissingEvidence("Incomplete Check archive inventory");
  const archives = indexes.map((i) => selectArchive(s, run, list.artifacts, i));
  /** @type {Map<number,Job[]>} */
  const attempts = new Map([[run.run_attempt, latest]]);
  for (const index of indexes) {
    const artifact = archives[index - 1];
    const shard = await unpack(
      read("artifacts/" + artifact.id + "/zip"),
      artifact,
      index,
    );
    const attempt = producer(s, run, shard.record);
    // On a partial retry each successful shard may belong to a different
    // attempt. Its producer must still be the latest job for that matrix cell.
    const active = attempts.get(attempt) ?? jobs(read, run, attempt);
    attempts.set(attempt, active);
    const job = s.prefix + "-tests (" + index + ")";
    verifyProducerJob(
      successfulJob(active, run, job, attempt),
      successfulJob(latest, run, job),
      artifact,
    );
    writeFileSync(join(dir, "blobs", shard.name), shard.blob, { flag: "wx" });
    writeFileSync(join(dir, "receipts", shard.name), shard.receipt, {
      flag: "wx",
    });
  }
  const current = JSON.parse(read("runs/" + run.id).toString());
  if (
    current.id !== run.id ||
    current.run_attempt !== run.run_attempt ||
    !trusted(s, current, run.workflow_id)
  )
    throw new MissingEvidence("Check changed while reading evidence");
  return run.id;
}

/** @param {string} target */
function requireEmptyDestination(target) {
  if (lstatSync(target, { throwIfNoEntry: false }))
    throw new Error("Expected a clean release workspace");
}

// Windows can briefly lock the verified directory after its files close.
// Retry only this rename and never replace an existing evidence directory.
/** @param {string} dir @param {string} target */
async function publishReports(dir, target) {
  for (let attempt = 0; ; attempt++) {
    requireEmptyDestination(target);
    try {
      fs.renameSync(dir, target);
      return;
    } catch (error) {
      if (
        process.platform !== "win32" ||
        attempt >= 2 ||
        /** @type {NodeJS.ErrnoException} */ (error)?.code !== "EPERM"
      )
        throw error;
      await wait(15 * (attempt + 1));
    }
  }
}

/** @param {Source} source @param {ReadApi} read @param {string} work */
async function restoreReleaseCheck(source, read, work) {
  const target = join(work, "check-shards");
  requireEmptyDestination(target);
  mkdirSync(work, { recursive: true });
  const stage = mkdtempDisposableSync(join(work, "release-check-"));
  try {
    const dir = join(stage.path, "reports");
    mkdirSync(join(dir, "blobs"), { recursive: true });
    mkdirSync(join(dir, "receipts"));
    const id = await collect(source, read, dir);
    await publishReports(dir, target);
    return id;
  } catch (error) {
    if (!(error instanceof MissingEvidence)) throw error;
    console.log("[release] " + error.message + ". Running the full check.");
    return undefined;
  } finally {
    stage.remove();
  }
}

/** @param {string} repo @param {string} path */
function readGithub(repo, path) {
  const r = spawnSync("gh", ["api", "repos/" + repo + "/actions/" + path], {
    timeout: 120000,
    maxBuffer: maxArchive,
    windowsHide: true,
  });
  if (r.error || r.status !== 0)
    throw new MissingEvidence("Check evidence is unavailable");
  return r.stdout;
}

async function main() {
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error("Expected a release workflow");
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const source = releaseSource(
    process.env,
    head,
    process.platform,
    process.arch,
  );
  execFileSync("git", ["diff", "--quiet", "HEAD", "--"]);
  const id = await restoreReleaseCheck(
    source,
    (p) => readGithub(source.repo, p),
    join(__dirname, "..", ".tmp"),
  );
  if (id)
    console.log("[release] Using verified test evidence from Check run " + id);
  appendFileSync(output, "reuse=" + Boolean(id) + "\n");
}

module.exports = { releaseSource, restoreReleaseCheck };
if (require.main === module)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
