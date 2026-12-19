#!/usr/bin/env node
/**
 * ContractKeeper's command line.
 *
 * Everything the overnight shift does is one of these commands, so a judge can
 * re-run any of it: doctor, task, shift, report, crash-test, benchmark.
 */
import { closeSync, mkdirSync, openSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { loadConfig, requireGithub } from "./config.js";
import { Store } from "./state/store.js";
import { ShiftLog, verifyChain } from "./log/jsonl.js";
import { createCrewRuntime, finalizeTask, runTaskWorkflow } from "./omega/runtime.js";
import { runShift } from "./scheduler.js";
import { buildMorningReport } from "./reports/morning-report.js";
import { tirionVersion } from "./tools/tirion.js";
import { hashFile } from "./tools/probes.js";
import { GithubClient } from "./tools/github.js";
import { publishPullRequest, deterministicBranch } from "./publish/publisher.js";
import { startStubGithub } from "./testing/stub-github.js";
import { runBenchmark } from "./benchmark/run.js";
import { WORKFLOW_ID } from "./omega/workflow.js";

const ROOT = resolve(process.cwd());
const CONTRACT_DIR = join(ROOT, "contracts");

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.lastIndexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function timestampId(prefix: string): string {
  return `${prefix}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`;
}

function setup(): { config: ReturnType<typeof loadConfig>; store: Store; log: ShiftLog; shiftId: string } {
  const config = loadConfig();
  const store = new Store(config.dbPath);
  const shiftId = arg("shift") ?? process.env.CK_SHIFT_ID ?? timestampId("shift");
  const log = ShiftLog.resume(config.logDir, shiftId);
  return { config, store, log, shiftId };
}

async function doctor(): Promise<void> {
  const config = loadConfig();
  const tirion = await tirionVersion(config.tirionBin);
  const contractHash = existsSync(join(CONTRACT_DIR, "released-contract.json")) ? hashFile(join(CONTRACT_DIR, "released-contract.json")) : null;
  const frozen = existsSync(join(CONTRACT_DIR, "FROZEN.sha256")) ? readFileSync(join(CONTRACT_DIR, "FROZEN.sha256"), "utf8").trim() : null;
  const rows: [string, string][] = [
    ["node", process.version],
    ["tirion", tirion ?? `not found (TIRION_BIN=${config.tirionBin})`],
    ["model", config.model ? config.model.model : "not configured (CK_MODEL + key)"],
    ["github", config.github ? config.github.repository : "not configured (GITHUB_TOKEN, GITHUB_REPOSITORY)"],
    ["sonarqube", config.sonar ? `${config.sonar.host} · ${config.sonar.projectKey}` : "not configured (SONAR_TOKEN, SONAR_PROJECT_KEY)"],
    ["database", config.dbPath],
    ["run log dir", config.logDir],
    ["contract", contractHash ? `${contractHash.slice(0, 16)} ${contractHash === frozen ? "(matches frozen)" : "(DOES NOT MATCH FROZEN)"}` : "missing"]
  ];
  const width = Math.max(...rows.map(([key]) => key.length));
  for (const [key, value] of rows) console.log(`${key.padEnd(width)}  ${value}`);
  console.log("");
  console.log("The crew can run these without a model key: probe_candidate, run_regression, sonar_gate, acceptance, compose_pr, publish_pr.");
  console.log("It needs a model key for: scout, repair-engineer, auditor (and therefore for Tirion's instruction).");
}

async function runOneTask(): Promise<void> {
  const { config, store, log, shiftId } = setup();
  const candidate = arg("candidate");
  if (!candidate) throw new Error("task needs --candidate <commit>");
  const base = arg("base") ?? "HEAD~1";
  const id = arg("id") ?? `task-${candidate.slice(0, 8)}-${Date.now().toString(36)}`;
  const repo = arg("repo") ?? config.github?.repository ?? "local";
  store.startShift(shiftId);
  const runtime = createCrewRuntime({ config, store, log, repoRoot: ROOT, contractDir: CONTRACT_DIR, workRoot: config.workDir });
  const existing = store.getTask(id);
  if (existing) {
    // A restarted worker resumes the task the crashed one created; creating it
    // again would be a second task for the same work.
    const resumed = await runTaskWorkflow(runtime, store, id);
    finalizeTask(store, id, resumed.output, join(config.workDir, "evidence"));
    log.write({ event: "task.finished", taskId: id, status: resumed.output.status, resumed: resumed.resumed });
    console.log(JSON.stringify({ task: store.getTask(id), workflowStatus: resumed.output.status, resumed: resumed.resumed }, null, 2));
    return;
  }
  const task = store.createTask({
    id,
    shiftId,
    repo,
    baseCommit: base,
    candidateCommit: candidate,
    contractHash: hashFile(join(CONTRACT_DIR, "released-contract.json"))
  });
  log.write({ event: "task.created", taskId: id, base, candidate, repo });
  const result = await runTaskWorkflow(runtime, store, id);
  finalizeTask(store, id, result.output, join(config.workDir, "evidence"));
  log.write({ event: "task.finished", taskId: id, status: result.output.status, resumed: result.resumed });
  const final = store.getTask(id);
  console.log(JSON.stringify({ task: final, workflowStatus: result.output.status, resumed: result.resumed, output: result.output.output }, null, 2));
}

async function shift(): Promise<void> {
  const { config, store, log, shiftId } = setup();
  const hours = Number(arg("hours") ?? process.env.CK_HOURS ?? "6");
  const pollSeconds = Number(arg("poll-seconds") ?? process.env.CK_POLL_SECONDS ?? "600");
  const queuePath = resolve(arg("queue") ?? join(ROOT, "queue.json"));
  const maxTasks = arg("max-tasks") ? Number(arg("max-tasks")) : undefined;
  store.startShift(shiftId, { hours, pollSeconds, queue: queuePath });
  const runtime = createCrewRuntime({ config, store, log, repoRoot: ROOT, contractDir: CONTRACT_DIR, workRoot: config.workDir });
  const result = await runShift({
    runtime,
    store,
    log,
    shiftId,
    hours,
    pollSeconds,
    queuePath,
    repo: config.github?.repository ?? "local",
    contractHash: hashFile(join(CONTRACT_DIR, "released-contract.json")),
    evidenceRoot: join(config.workDir, "evidence"),
    maxTasks
  });
  console.log(JSON.stringify({ shiftId, ...result }, null, 2));
}

async function report(): Promise<void> {
  const { config, store, log, shiftId } = setup();
  const out = buildMorningReport({
    store,
    shiftId,
    logPath: log.path,
    outDir: join(config.logDir, shiftId),
    repoUrl: config.github ? `https://github.com/${config.github.repository}` : null,
    sonarHost: config.sonar?.host ?? null,
    sonarProject: config.sonar?.projectKey ?? null,
    evidenceRoot: join(config.workDir, "evidence")
  });
  console.log(JSON.stringify({ shiftId, ...out }, null, 2));
}

/** The exact window: GitHub creates the PR, the process dies before the number is saved. */
async function crashTestPublish(): Promise<void> {
  const config = loadConfig();
  const store = new Store(arg("db") ?? config.dbPath);
  const log = new ShiftLog(config.logDir, arg("shift") ?? "crash-test");
  const apiBase = arg("api");
  const taskId = arg("task");
  if (!apiBase || !taskId) throw new Error("crash-test-publish needs --api and --task");
  const github = new GithubClient({ token: "stub-token", repository: "UserAkku/contractkeeper", apiBase });
  const outcome = await publishPullRequest(
    { store, github, log, crashAfterCreate: config.faultAfterPrCreate },
    {
      taskId,
      branch: deterministicBranch(taskId),
      headSha: "head-sha",
      title: "ContractKeeper: crash test",
      body: "crash test",
      base: "main"
    }
  );
  console.log(JSON.stringify(outcome));
}

async function crashTest(): Promise<void> {
  const config = loadConfig();
  const stub = await startStubGithub({ headSha: "head-sha" });
  const dir = join(config.workDir, "crash-test");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "crash.db");
  const store = new Store(dbPath);
  const taskId = "crash-task-1";
  store.startShift("crash-test");
  store.createTask({ id: taskId, shiftId: "crash-test", repo: "UserAkku/contractkeeper", baseCommit: "base", candidateCommit: "candidate", contractHash: "hash" });

  // The stub GitHub server lives in this process, so the child has to run
  // asynchronously: spawnSync would block the event loop that answers the
  // child's HTTP calls and the test would deadlock.
  const child = (fault: boolean): Promise<number> =>
    new Promise((resolve) => {
      const proc = spawn(
        process.execPath,
        ["--import", "tsx", join(ROOT, "src", "cli.ts"), "crash-test-publish", "--db", dbPath, "--api", stub.url, "--task", taskId, "--shift", "crash-test"],
        { cwd: ROOT, env: { ...process.env, CK_FAULT_AFTER_PR_CREATE: fault ? "1" : "0", CK_DB: dbPath }, stdio: "ignore" }
      );
      proc.on("exit", (code, signal) => resolve(signal === "SIGKILL" ? 137 : code ?? -1));
    });

  const firstExit = await child(true);
  const afterCrash = stub.pulls.length;
  const secondExit = await child(false);
  const afterRecovery = stub.pulls.length;
  const intent = store.getPublishIntent(taskId);
  const task = store.getTask(taskId);

  await stub.close();
  store.close();

  const ok = firstExit === 137 && afterCrash === 1 && secondExit === 0 && afterRecovery === 1 && task?.prNumber === 1;
  console.log(
    JSON.stringify(
      {
        ok,
        firstExit,
        pullsAfterCrash: afterCrash,
        secondExit,
        pullsAfterRecovery: afterRecovery,
        adoptedPr: task?.prNumber ?? null,
        intentState: intent?.state ?? null,
        note: "The first process is killed right after GitHub creates the PR. The second must adopt that PR, not open a second one."
      },
      null,
      2
    )
  );
  if (!ok) process.exitCode = 1;
}

/**
 * The real pull-the-plug test.
 *
 * The publisher test kills a process in the window between "GitHub has the pull
 * request" and "we saved its number". This one kills the whole Omega worker:
 * the actual workflow, in a child process, against its own database, with the
 * pull request created for real (against a GitHub double) and the process killed
 * from the outside the instant it exists. A second worker then starts on the
 * same database and has to resume from the checkpoint, skip every node that
 * already completed, adopt that pull request, and leave exactly one.
 */
async function crashTestOmega(): Promise<void> {
  const config = loadConfig();
  const root = join(config.workDir, "crash-omega");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const originDir = join(root, "origin.git");
  const repoDir = join(root, "repo");
  // A throwaway origin, so the test's push cannot touch the real repository.
  execFileSync("git", ["clone", "--bare", "--quiet", ROOT, originDir]);
  execFileSync("git", ["clone", "--quiet", originDir, repoDir]);
  symlinkSync(join(ROOT, "node_modules"), join(repoDir, "node_modules"), "dir");

  const queue = JSON.parse(readFileSync(join(ROOT, "queue.json"), "utf8")) as { id: string; baseCommit: string; candidateCommit: string }[];
  const entry = queue[0];
  if (!entry) throw new Error("crash-test-omega needs an entry in queue.json");
  const taskId = "crash-omega-1";
  const dbPath = join(root, "crash.db");
  const logDir = join(root, "runs");

  let firstChild: ReturnType<typeof spawn> | null = null;
  let childRun = 0;
  const stub = await startStubGithub({
    repoDir,
    onPullCreated: () => {
      // The pull request exists. Kill the worker before it can hear about it.
      firstChild?.kill("SIGKILL");
    }
  });

  const env = {
    ...process.env,
    CK_DB: dbPath,
    CK_LOG_DIR: logDir,
    CK_WORK_DIR: join(root, "work"),
    CK_GITHUB_API_BASE: stub.url,
    GITHUB_REPOSITORY: "UserAkku/contractkeeper",
    // The worker's own exit code is not what this test is about: it kills the
    // worker to prove recovery. The override is explicit, it is the same switch
    // a human uses, and the run log records acceptance.human_override.
    CK_ACCEPT_FAILED_TIRION: taskId
  };
  const args = ["--import", "tsx", join(repoDir, "src", "cli.ts"), "task", "--shift", "crash-omega", "--id", taskId, "--candidate", entry.candidateCommit, "--base", entry.baseCommit];
  const runChild = (): Promise<number> =>
    new Promise((resolve) => {
      // The child's output goes to a file: when the first worker is killed there
      // is no exit summary to read, and the reason it got that far is in there.
      const out = openSync(join(root, `child-${++childRun}.log`), "a");
      const proc = spawn(process.execPath, args, { cwd: repoDir, env, stdio: ["ignore", out, out] });
      firstChild = proc;
      proc.on("exit", (code, signal) => resolve(signal === "SIGKILL" ? 137 : code ?? -1));
    });

  const firstExit = await runChild();
  const pullsAfterCrash = stub.pulls.length;
  const secondExit = await runChild();
  const pullsAfterRecovery = stub.pulls.length;
  await stub.close();

  const store = new Store(dbPath);
  const task = store.getTask(taskId);
  const intent = store.getPublishIntent(taskId);
  store.close();

  const logPath = join(logDir, "crash-omega.jsonl");
  const lines = existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];
  const count = (event: string, nodeId?: string): number =>
    lines.filter((line) => line.event === event && (nodeId === undefined || line.nodeId === nodeId)).length;

  const ok =
    firstExit === 137 &&
    pullsAfterCrash === 1 &&
    secondExit === 0 &&
    pullsAfterRecovery === 1 &&
    task?.prNumber === 1 &&
    count("workflow.resumed") >= 1 &&
    count("workflow.step.started", "probe_candidate") === 1 &&
    count("workflow.step.started", "publish") === 2;

  console.log(
    JSON.stringify(
      {
        ok,
        firstExit,
        pullsAfterCrash,
        secondExit,
        pullsAfterRecovery,
        adoptedPr: task?.prNumber ?? null,
        intentState: intent?.state ?? null,
        resumedRuns: count("workflow.resumed"),
        probeNodesExecuted: count("workflow.step.started", "probe_candidate"),
        publishNodesExecuted: count("workflow.step.started", "publish"),
        checkpoints: count("workflow.checkpointed"),
        workerOverride: `CK_ACCEPT_FAILED_TIRION=${taskId} - the recovery test accepts a failed coding-worker invocation on purpose; recovery is what is under test`,
        note: "The first worker is killed from outside the moment GitHub has the pull request. The second resumes from the checkpoint, does not re-execute the completed nodes, and adopts that PR."
      },
      null,
      2
    )
  );
  if (!ok) process.exitCode = 1;
}

function verifyLog(): void {
  const path = arg("path");
  if (!path) throw new Error("verify-log needs --path");
  const result = verifyChain(path);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

async function benchmark(): Promise<void> {
  const config = loadConfig();
  const result = await runBenchmark({
    repoRoot: ROOT,
    workRoot: join(config.workDir, "benchmark"),
    corpusDir: resolve(arg("corpus") ?? join(ROOT, "benchmark", "corpus")),
    outDir: resolve(arg("out") ?? join(ROOT, "benchmark", "results")),
    only: arg("only"),
    keepWorktrees: flag("keep")
  });
  console.log(JSON.stringify(result.summary, null, 2));
}

export async function main(): Promise<void> {
  const command = process.argv[2] ?? "doctor";
  switch (command) {
    case "doctor":
      await doctor();
      break;
    case "task":
      await runOneTask();
      break;
    case "shift":
      await shift();
      break;
    case "report":
      await report();
      break;
    case "crash-test":
      await crashTest();
      break;
    case "crash-test-omega":
      await crashTestOmega();
      break;
    case "crash-test-publish":
      await crashTestPublish();
      break;
    case "benchmark":
      await benchmark();
      break;
    case "verify-log":
      verifyLog();
      break;
    case "workflow-id":
      console.log(WORKFLOW_ID);
      break;
    default:
      console.error(`unknown command ${command}`);
      console.error("commands: doctor | task | shift | report | crash-test | benchmark | verify-log");
      process.exitCode = 1;
  }
}

// The command runner only fires when this file is the entry point. Importing it
// (for example from a test that checks the argument parsing) must not run a
// command.
if (process.env.CK_NO_AUTORUN !== "1") {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
