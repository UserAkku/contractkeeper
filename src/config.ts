/**
 * One place that reads the environment. Nothing else in the codebase touches
 * process.env, so a missing key produces one precise message instead of a
 * confusing failure three layers down.
 */
import { resolve } from "node:path";
import { ConfigError } from "./errors.js";

export interface ModelConfig {
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl?: string;
}

export interface GithubConfig {
  readonly token: string;
  readonly repository: string;
  readonly baseBranch: string;
  /** Override the API base (the crash test points the crew at a local stub). */
  readonly apiBase?: string;
}

export interface SonarConfig {
  readonly host: string;
  readonly token: string;
  readonly projectKey: string;
  readonly gateTimeoutSeconds: number;
  /** Scanner command used to produce the analysis for the repaired commit before the gate is read. */
  readonly scannerCmd: string | null;
  /** Sonar branch to scan and read. Empty means the project's default branch. */
  readonly branch: string | null;
}

export interface Config {
  readonly model: ModelConfig | null;
  readonly modelFallback: ModelConfig | null;
  readonly tirionBin: string;
  readonly tirionTimeoutSeconds: number;
  readonly github: GithubConfig | null;
  readonly sonar: SonarConfig | null;
  readonly dbPath: string;
  readonly logDir: string;
  readonly workDir: string;
  readonly faultAfterPrCreate: boolean;
  /**
   * A task id (or "1" for any task) whose failed coding-worker invocation a
   * human has explicitly accepted. Empty means none: a non-zero Tirion exit
   * blocks publication.
   */
  readonly acceptFailedTirion: string | null;
}

function optional(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  return value !== undefined && value.trim() !== "" ? value.trim() : undefined;
}

function vendorKey(env: NodeJS.ProcessEnv, model: string): string | undefined {
  const vendor = model.split(":")[0]?.toLowerCase() ?? "";
  const byVendor: Record<string, string[]> = {
    openai: ["OPENAI_API_KEY"],
    mistral: ["MISTRAL_API_KEY"],
    openrouter: ["OPENROUTER_API_KEY"],
    anthropic: ["ANTHROPIC_API_KEY"],
    groq: ["GROQ_API_KEY"],
    deepseek: ["DEEPSEEK_API_KEY"],
    google: ["GOOGLE_API_KEY", "GEMINI_API_KEY"]
  };
  for (const key of byVendor[vendor] ?? []) {
    const value = optional(env, key);
    if (value) return value;
  }
  return undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const modelName = optional(env, "CK_MODEL");
  const modelKey = optional(env, "CK_MODEL_API_KEY") ?? (modelName ? vendorKey(env, modelName) : undefined);
  const model: ModelConfig | null =
    modelName && modelKey
      ? { model: modelName, apiKey: modelKey, baseUrl: optional(env, "CK_MODEL_BASE_URL") }
      : null;

  const githubToken = optional(env, "GITHUB_TOKEN");
  const repository = optional(env, "GITHUB_REPOSITORY");
  const github: GithubConfig | null =
    githubToken && repository
      ? {
          token: githubToken,
          repository,
          baseBranch: optional(env, "GITHUB_BASE_BRANCH") ?? "main",
          apiBase: optional(env, "CK_GITHUB_API_BASE")
        }
      : null;

  const sonarToken = optional(env, "SONAR_TOKEN");
  const sonarProject = optional(env, "SONAR_PROJECT_KEY");
  const sonar: SonarConfig | null =
    sonarToken && sonarProject
      ? {
          host: (optional(env, "SONAR_HOST_URL") ?? "https://sonarcloud.io").replace(/\/+$/, ""),
          token: sonarToken,
          projectKey: sonarProject,
          gateTimeoutSeconds: Number(optional(env, "SONAR_GATE_TIMEOUT_SECONDS") ?? "600"),
          scannerCmd: optional(env, "SONAR_SCANNER_CMD") ?? null,
          branch: optional(env, "SONAR_BRANCH") ?? null
        }
      : null;

  const fallbackName = optional(env, "CK_MODEL_FALLBACK");
  const fallbackKey =
    optional(env, "CK_MODEL_FALLBACK_API_KEY") ?? (fallbackName ? vendorKey(env, fallbackName) : undefined);
  const modelFallback: ModelConfig | null =
    fallbackName && fallbackKey && fallbackName !== modelName
      ? { model: fallbackName, apiKey: fallbackKey, baseUrl: optional(env, "CK_MODEL_FALLBACK_BASE_URL") }
      : null;

  return {
    model,
    modelFallback,
    tirionBin: optional(env, "TIRION_BIN") ?? "tirion",
    tirionTimeoutSeconds: Number(optional(env, "TIRION_TIMEOUT_SECONDS") ?? "420"),
    github,
    sonar,
    dbPath: resolve(optional(env, "CK_DB") ?? "./contractkeeper.db"),
    logDir: resolve(optional(env, "CK_LOG_DIR") ?? "./runs"),
    workDir: resolve(optional(env, "CK_WORK_DIR") ?? "./.ck-work"),
    faultAfterPrCreate: optional(env, "CK_FAULT_AFTER_PR_CREATE") === "1",
    acceptFailedTirion: optional(env, "CK_ACCEPT_FAILED_TIRION") ?? null
  };
}

export function requireModel(config: Config): ModelConfig {
  if (!config.model) {
    throw new ConfigError(
      "No model configured. Set CK_MODEL (for example mistral:mistral-small-latest or openai:gpt-4o-mini) and a key in CK_MODEL_API_KEY or the vendor's own variable (MISTRAL_API_KEY, OPENAI_API_KEY, ...). The same key serves Omega and Tirion."
    );
  }
  return config.model;
}

export function requireGithub(config: Config): GithubConfig {
  if (!config.github) {
    throw new ConfigError(
      "GitHub is not configured. Set GITHUB_TOKEN (contents:write and pull-requests:write on one repository) and GITHUB_REPOSITORY (owner/name). Without it the crew can verify a repair but cannot publish it."
    );
  }
  return config.github;
}

export function requireSonar(config: Config): SonarConfig {
  if (!config.sonar) {
    throw new ConfigError(
      "SonarQube is not configured. Set SONAR_TOKEN and SONAR_PROJECT_KEY (and SONAR_HOST_URL if not SonarCloud). ContractKeeper fails closed without a gate result for the repaired commit."
    );
  }
  return config.sonar;
}
