import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only this repository's own tests. Worktrees under .ck-work contain a copy
    // of the suite at another commit and must never run here.
    include: ["tests/**/*.test.ts"],
    testTimeout: 60000,
    hookTimeout: 60000
  }
});
