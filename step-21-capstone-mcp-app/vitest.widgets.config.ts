import { defineConfig } from "vitest/config";

// The widgets run in a browser, so their tests run in jsdom, in plain Node: no Workers runtime, no
// browser download and no account. The bundle tests read widgets/dist, which `npm run build:widgets` writes.
export default defineConfig({
  test: {
    maxWorkers:2,
    environment: "jsdom",
    include: ["widgets/test/**/*.test.{ts,tsx}"],
    setupFiles: ["./widgets/test/setup.ts"],
    testTimeout: 20_000,
  },
});
