import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.eval.ts"],
    testTimeout: 1_800_000,
    hookTimeout: 120_000,
    // Sequential: bounded Worker quota, one in-flight model call at a time.
    fileParallelism: false,
    maxConcurrency: 1,
  },
});
