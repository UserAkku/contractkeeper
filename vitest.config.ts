import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only this repository's own tests. Worktrees under .ck-work contain a copy
    // of the suite at another commit and must never run here.
    include: ["tests/**/*.test.ts"],
    testTimeout: 60000,
    hookTimeout: 60000,
    // lcov is the format SonarQube reads (sonar.javascript.lcov.reportPaths).
    // Without it the scanner reports zero coverage and the gate fails on
    // new-code coverage that nobody actually measured.
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
      exclude: ["src/cli.ts", "src/**/*.d.ts"]
    }
  }
});
