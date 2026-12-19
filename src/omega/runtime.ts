/**
 * Wiring: one Omega app, one runner, one durable checkpoint hook.
 *
 * The model provider is OpenAI-compatible chat completions, which covers every
 * vendor Tirion and Omega both support for this job (Mistral, OpenAI,
 * OpenRouter, Groq, DeepSeek, Together, Fireworks, Cerebras, xAI). One key
 * serves both tools.
 */
import { AgentWorkflowRunner, chatCompletionsModel, createOmega, type AgentWorkflowRunOutput } from "@future-agi/omega-core";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, ModelConfig } from "../config.js";
import { requireModel } from "../config.js";
import type { Store } from "../state/store.js";
import type { ShiftLog } from "../log/jsonl.js";
import { defineCrew } from "./agents.js";
import { createCrewTools, type CrewContext } from "./crew-tools.js";
import { buildWorkflow } from "./workflow.js";
import { GithubClient } from "../tools/github.js";
import { SonarClient } from "../tools/sonar.js";

const BASE_URLS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  mistral: "https://api.mistral.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
  deepseek: "https://api.deepseek.com/v1",
  together: "https://api.together.xyz/v1",
  fireworks: "https://api.fireworks.ai/inference/v1",
  cerebras: "https://api.cerebras.ai/v1",
  xai: "https://api.x.ai/v1",
  // Gemini through its OpenAI-compatible surface, which is what the crew's
  // client speaks.
  google: "https://generativelanguage.googleapis.com/v1beta/openai"
};

export function resolveBaseUrl(model: ModelConfig): string {
  if (model.baseUrl) return model.baseUrl;
  const vendor = model.model.split(":")[0]?.toLowerCase() ?? "";
  const base = BASE_URLS[vendor];
  if (!base) {
    throw new Error(
      `No default API base URL for vendor "${vendor}". Set CK_MODEL_BASE_URL to an OpenAI-compatible endpoint.`
    );
  }
  return base;
}

export interface CrewRuntimeOptions {
  /** Use this model instead of the configured one (the fallback path). */
  readonly modelOverride?: ModelConfig | null;
  readonly config: Config;
  readonly store: Store;
  readonly log: ShiftLog;
  readonly repoRoot: string;
  readonly contractDir: string;
  readonly workRoot: string;
}

export interface CrewRuntime {
  readonly runner: AgentWorkflowRunner;
  readonly ctx: CrewContext;
  readonly workflow: ReturnType<typeof buildWorkflow>;
  readonly modelLabel: string;
}

export function createCrewRuntime(options: CrewRuntimeOptions): CrewRuntime {
  const { config, store, log } = options;

  const github = config.github
    ? new GithubClient({ token: config.github.token, repository: config.github.repository, apiBase: config.github.apiBase })
    : null;
  const sonar = config.sonar
    ? new SonarClient({
        host: config.sonar.host,
        token: config.sonar.token,
        projectKey: config.sonar.projectKey,
        branch: config.sonar.branch
      })
    : null;

  const ctx: CrewContext = {
    config,
    store,
    log,
    repoRoot: options.repoRoot,
    contractDir: options.contractDir,
    workRoot: options.workRoot,
    github,
    sonar
  };

  const tools = createCrewTools(ctx);
  const toolList = Object.values(tools);

  let modelLabel = "echo";
  let providers: ReturnType<typeof chatCompletionsModel>[] = [];
  const chosen = options.modelOverride ?? config.model;
  if (chosen) {
    const model = chosen;
    const vendor = model.model.split(":")[0] ?? "openai";
    const name = model.model.split(":").slice(1).join(":") || model.model;
    const provider = chatCompletionsModel({
      id: `${vendor}:${name}`,
      baseUrl: resolveBaseUrl(model),
      apiKey: model.apiKey,
      model: name
    });
    providers = [provider];
    modelLabel = `${vendor}:${name}`;
  }

  const crew = defineCrew(modelLabel);
  const app = createOmega({
    providers,
    agents: [crew.scout, crew.engineer, crew.auditor],
    tools: toolList
  });

  const workflow = buildWorkflow();
  const runner = new AgentWorkflowRunner({
    runtime: app.runtime,
    agents: [crew.scout.spec, crew.engineer.spec, crew.auditor.spec],
    maxSupersteps: 60,
    onCheckpoint: (checkpoint, context) => {
      // Checkpoints belong to one task, not to the workflow in general: a second
      // task must never resume from the first task's progress.
      const state = (checkpoint as unknown as { state?: { input?: { taskId?: string } } }).state;
      const taskId = state?.input?.taskId ?? "unknown";
      store.saveCheckpoint(`ck-${context.workflowId}:${taskId}`, checkpoint as unknown as { id: string; superstep: number; phase: string });
      log.write({
        event: "workflow.checkpointed",
        workflowId: context.workflowId,
        checkpointId: checkpoint.id,
        superstep: checkpoint.superstep,
        phase: checkpoint.phase,
        completedNodes: checkpoint.completedNodeIds,
        nextNodes: checkpoint.nextNodeIds
      });
    },
    onEvent: (event) => {
      if (event.kind === "workflow.step.started") {
        log.write({ event: "workflow.step.started", nodeId: event.nodeId, nodeKind: event.nodeKind, superstep: event.superstep, attempt: event.attempt });
      } else if (event.kind === "workflow.step.finished") {
        log.write({
          event: "workflow.step.finished",
          nodeId: event.nodeId,
          nodeKind: event.nodeKind,
          superstep: event.superstep,
          attempt: event.attempt,
          status: event.step?.status,
          durationMs: event.step ? Date.parse(event.step.endedAt) - Date.parse(event.step.startedAt) : undefined,
          attempts: event.step?.attempts
        });
      } else if (event.kind === "workflow.step.failed") {
        log.write({ event: "workflow.step.failed", nodeId: event.nodeId, error: event.error, superstep: event.superstep });
      } else if (event.kind === "workflow.started") {
        log.write({ event: "workflow.started", workflowId: event.workflowId, workflowRunId: event.workflowRunId });
      }
    }
  });

  return { runner, ctx, workflow, modelLabel };
}

/**
 * Run one task, resuming from its last checkpoint when one exists.
 *
 * This is the resume path a judge can watch: the second process skips every
 * completed node and starts at the first one that did not finish.
 */
export async function runTaskWorkflow(
  runtime: CrewRuntime,
  store: Store,
  taskId: string
): Promise<{ output: AgentWorkflowRunOutput; resumed: boolean; checkpointId: string | null; usedFallback: boolean }> {
  const workflow = buildWorkflow();
  const runKey = `ck-${workflow.id}:${taskId}`;
  const input = { input: { taskId } };
  const start = async (runner: AgentWorkflowRunner): Promise<AgentWorkflowRunOutput> => {
    const latest = store.latestCheckpoint(runKey);
    if (latest) {
      const checkpoint = JSON.parse(latest.payload) as Parameters<AgentWorkflowRunner["resume"]>[2]["checkpoint"];
      return runner.resume(workflow, input, { checkpoint });
    }
    return runner.run(workflow, input);
  };

  const checkpointAtStart = store.latestCheckpoint(runKey);
  const resumedAtStart = checkpointAtStart !== null;
  if (resumedAtStart) {
    // One place reports a resume: here, where the checkpoint is actually read
    // and handed to the runner. A worker restart, a crash test and a second leg
    // all pass through this line, so the log cannot disagree with itself.
    runtime.ctx.log.write({
      event: "workflow.resumed",
      taskId,
      checkpointId: checkpointAtStart?.checkpointId ?? null,
      superstep: checkpointAtStart ? (JSON.parse(checkpointAtStart.payload) as { superstep?: number }).superstep ?? null : null,
      reason: "resumed from the stored checkpoint"
    });
  }
  try {
    const output = await start(runtime.runner);
    return { output, resumed: resumedAtStart, checkpointId: store.latestCheckpoint(runKey)?.checkpointId ?? null, usedFallback: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const fallback = runtime.ctx.config.modelFallback;
    const capacity = /429|rate.?limit|quota|too many requests|insufficient/i.test(message);
    if (!fallback || !capacity) throw error;
    runtime.ctx.log.write({ event: "model.fallback", taskId, from: runtime.modelLabel, to: fallback.model, reason: message.slice(0, 300) });
    const secondary = createCrewRuntime({
      config: runtime.ctx.config,
      store: runtime.ctx.store,
      log: runtime.ctx.log,
      repoRoot: runtime.ctx.repoRoot,
      contractDir: runtime.ctx.contractDir,
      workRoot: runtime.ctx.workRoot,
      modelOverride: fallback
    });
    const output = await start(secondary.runner);
    return { output, resumed: store.latestCheckpoint(runKey) !== null, checkpointId: store.latestCheckpoint(runKey)?.checkpointId ?? null, usedFallback: true };
  }
}

/**
 * Turn the graph's terminal node into a task status.
 *
 * The workflow says what happened; the task table is what the morning report
 * and the next restart read. They must not disagree.
 */
export function finalizeTask(store: Store, taskId: string, output: AgentWorkflowRunOutput, evidenceRoot?: string): void {
  const last = [...output.steps].reverse().find((step) => step.status === "succeeded");
  const terminal = last?.nodeId ?? null;
  const payload = (output.output ?? {}) as Record<string, unknown>;
  const readEvidence = (kind: string): Record<string, unknown> | null => {
    if (!evidenceRoot) return null;
    const path = join(evidenceRoot, taskId, `${kind}.json`);
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  if (terminal === "verified") {
    store.updateTask(taskId, { status: "verified" });
    return;
  }
  if (terminal === "blocked") {
    const acceptance = readEvidence("acceptance");
    const scout = readEvidence("scout");
    const classification = (payload.classification ?? scout?.classification ?? store.getTask(taskId)?.classification) as string | null;
    // A step that refused (publish, scope, gate) records the precise reason on
    // the task. That beats anything reconstructed here, which can only guess.
    const recorded = store.getTask(taskId)?.blockedReason;
    const reason =
      (recorded !== null && recorded !== undefined && recorded !== "" ? recorded : null) ||
      (typeof payload.blockedReason === "string" && payload.blockedReason) ||
      (typeof acceptance?.blockedReason === "string" && acceptance.blockedReason) ||
      (classification ? `classified ${classification}: ${String(scout?.rationale ?? "")}` : "the Scout produced no classification (no model key, or the model did not answer with JSON)");
    const noRegression = classification === "no-regression";
    store.updateTask(taskId, { status: noRegression ? "no_regression" : "blocked", blockedReason: String(reason) });
    return;
  }
  store.updateTask(taskId, { status: "failed", blockedReason: `workflow ended at ${terminal ?? "no node"} with status ${output.status}` });
}
