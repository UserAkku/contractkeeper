/**
 * Configuration is where a missing key turns into a closed door rather than a
 * quiet guess, so the wiring is worth asserting.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const base = { CK_DB: "/tmp/ck-test.db", CK_LOG_DIR: "/tmp", CK_WORK_DIR: "/tmp/work" };

describe("sonar configuration", () => {
  it("carries the scanner command that produces the analysis for a repaired commit", () => {
    const config = loadConfig({
      ...base,
      SONAR_TOKEN: "t",
      SONAR_PROJECT_KEY: "UserAkku_contractkeeper",
      SONAR_SCANNER_CMD: "/usr/local/bin/sonar-scanner"
    });
    expect(config.sonar?.scannerCmd).toBe("/usr/local/bin/sonar-scanner");
    expect(config.sonar?.host).toBe("https://sonarcloud.io");
  });

  it("has no sonar block at all without a token and project key, so the gate fails closed", () => {
    const config = loadConfig({ ...base });
    expect(config.sonar).toBeNull();
  });
});

describe("model configuration", () => {
  it("takes the vendor key for the model's provider when no explicit key is set", () => {
    const config = loadConfig({ ...base, CK_MODEL: "google:gemini-2.5-flash", GOOGLE_API_KEY: "g-key" });
    expect(config.model?.apiKey).toBe("g-key");
  });

  it("falls back to the vendor key for the fallback model too", () => {
    const config = loadConfig({
      ...base,
      CK_MODEL: "google:gemini-2.5-flash",
      CK_MODEL_API_KEY: "g-key",
      CK_MODEL_FALLBACK: "groq:openai/gpt-oss-120b",
      GROQ_API_KEY: "q-key"
    });
    expect(config.modelFallback?.apiKey).toBe("q-key");
  });
});

describe("model base urls", () => {
  it("knows where each supported vendor's OpenAI-compatible endpoint lives", async () => {
    const { resolveBaseUrl } = await import("../src/omega/runtime.js");
    expect(resolveBaseUrl({ model: "google:gemini-2.5-flash", apiKey: "k" })).toContain("generativelanguage.googleapis.com");
    expect(resolveBaseUrl({ model: "groq:openai/gpt-oss-120b", apiKey: "k" })).toContain("api.groq.com");
    expect(() => resolveBaseUrl({ model: "unknown:x", apiKey: "k" })).toThrow(/No default API base URL/);
  });
});

describe("sonar branch", () => {
  it("reads SONAR_BRANCH so a test's analysis cannot land on the default branch", async () => {
    const { loadConfig } = await import("../src/config.js");
    const base = { SONAR_TOKEN: "t", SONAR_PROJECT_KEY: "p" };
    expect(loadConfig(base).sonar?.branch).toBeNull();
    const config = loadConfig({ ...base, SONAR_BRANCH: "crash-test" });
    expect(config.sonar?.branch).toBe("crash-test");
  });
});
