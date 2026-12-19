/**
 * The environment, read in one place.
 *
 * A missing key has to produce "no model", not a crash three layers down, and a
 * vendor's own variable is enough without CK_MODEL_API_KEY.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("configuration", () => {
  it("takes a vendor's own key variable when CK_MODEL_API_KEY is absent", () => {
    const config = loadConfig({ CK_MODEL: "groq:llama-3.3-70b", GROQ_API_KEY: "gk" });
    expect(config.model?.apiKey).toBe("gk");
    expect(config.model?.model).toBe("groq:llama-3.3-70b");
  });

  it("reads a fallback model with its own key, and ignores one equal to the primary", () => {
    const withFallback = loadConfig({
      CK_MODEL: "groq:primary",
      GROQ_API_KEY: "k1",
      CK_MODEL_FALLBACK: "google:backup",
      CK_MODEL_FALLBACK_API_KEY: "k2"
    });
    expect(withFallback.modelFallback?.model).toBe("google:backup");

    const same = loadConfig({
      CK_MODEL: "groq:primary",
      GROQ_API_KEY: "k1",
      CK_MODEL_FALLBACK: "groq:primary",
      CK_MODEL_FALLBACK_API_KEY: "k1"
    });
    expect(same.modelFallback).toBeNull();
  });

  it("has no model when the key is missing, and no GitHub when the repository is", () => {
    expect(loadConfig({ CK_MODEL: "groq:llama-3.3-70b" }).model).toBeNull();
    expect(loadConfig({ GITHUB_TOKEN: "t" }).github).toBeNull();
    expect(loadConfig({ GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }).github?.baseBranch).toBe("main");
  });
});
