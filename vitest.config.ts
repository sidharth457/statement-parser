import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, "") } },
  test: { include: process.env.E2E ? ["tests/e2e.test.ts"] : ["tests/{core,pdf}.test.ts"], testTimeout: 60_000 },
});
