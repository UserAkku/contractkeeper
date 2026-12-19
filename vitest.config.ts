import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only this repository's own tests. Worktrees under .ck-work contain a copy
    // of the suite at another commit and must never run here.
    include: ["tests/**/*.test.ts"],
    testTimeout: 60000,
    hookTimeout: 60000,
    // examples/ is measured too: it is the code a repair is allowed to touch,
    // so leaving it out of the report makes every repaired line look uncovered
    // and the new-code coverage gate can never pass.
    // lcov is the format SonarQube reads (sonar.javascript.lcov.reportPaths).
    // Without it the scanner reports zero coverage and the gate fails on
    // new-code coverage that nobody actually measured.
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts", "examples/**/*.ts"],
      exclude: ["src/**/*.d.ts"]
    }
  }
});
