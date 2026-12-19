/**
 * What the crew hands a child process. The worker holds the GitHub, SonarQube
 * and model credentials; anything it executes can read its environment, so the
 * scrub is the boundary between "the crew has a token" and "the code it runs
 * has one".
 */
import { describe, expect, it } from "vitest";
import { childEnv, fixedPath, resolveCommand, tirionEnv } from "../src/omega/crew-tools.js";

describe("child environment", () => {
  it("removes every credential before running candidate code", () => {
    process.env.GITHUB_TOKEN = "ghs_secret";
    process.env.SONAR_TOKEN = "sonar_secret";
    process.env.CK_MODEL_API_KEY = "model_secret";
    const env = childEnv();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.SONAR_TOKEN).toBeUndefined();
    expect(env.CK_MODEL_API_KEY).toBeUndefined();
    expect(env.PATH).toBe(process.env.PATH);
    delete process.env.GITHUB_TOKEN;
    delete process.env.SONAR_TOKEN;
    delete process.env.CK_MODEL_API_KEY;
  });

  it("leaves Tirion its model key and nothing else it does not need", () => {
    process.env.GITHUB_TOKEN = "ghs_secret";
    process.env.CK_MODEL_API_KEY = "model_secret";
    const env = tirionEnv();
    expect(env.CK_MODEL_API_KEY).toBe("model_secret");
    expect(env.GITHUB_TOKEN).toBeUndefined();
    delete process.env.GITHUB_TOKEN;
    delete process.env.CK_MODEL_API_KEY;
  });

  it("looks a program up in fixed directories and gives the child that PATH", () => {
    const path = fixedPath();
    expect(path).toContain("/usr/bin");
    expect(resolveCommand("git")).toContain("/");
    expect(resolveCommand("/opt/tool/bin/thing")).toBe("/opt/tool/bin/thing");
    expect(childEnv().PATH === path).toBe(false);
  });
});
