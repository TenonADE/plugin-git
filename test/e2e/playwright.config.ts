// 用同级 desktop 的 Playwright 运行：pnpm e2e。
import { defineConfig } from "../../../../desktop/node_modules/@playwright/test/index.mjs";

export default defineConfig({
  testDir: ".",
  fullyParallel: true,
  workers: 4,
  reporter: "list",
  outputDir: "/tmp/tn-w2-git/results",
  timeout: 60_000,
  expect: { timeout: 10_000 },
});
