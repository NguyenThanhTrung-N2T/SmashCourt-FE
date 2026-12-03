// Playwright E2E-01…E2E-25 trên FE Vercel production + bản deploy của nhóm (plan F17, P6-70, P6-72, P6-73).
// Lệnh: npm run test:e2e (dựng dữ liệu → đăng nhập → kịch bản → dọn). Chỉ dựng: -- --project=seed --no-deps; chỉ dọn: -- --project=cleanup --no-deps.
// 1 worker, không thử lại: BE giới hạn đăng nhập / refresh theo IP và các kịch bản dùng chung chi nhánh thử.
import { defineConfig } from "@playwright/test";
import { env } from "./setup/env";

export default defineConfig({
  testDir: ".",
  outputDir: "results/test-output",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 5 * 60_000,
  expect: { timeout: 15_000 },
  // json trước html-report: reporter báo cáo đọc results.json để nạp bảng "Kiểm thử" của TADSS
  reporter: [["list"], ["json", { outputFile: "results/results.json" }], ["./reporters/html-report.ts", { outputDir: "results" }]],
  use: {
    baseURL: env.baseUrl,
    locale: "vi-VN",
    timezoneId: "Asia/Ho_Chi_Minh",
    viewport: { width: 1366, height: 768 },
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
  },
  projects: [
    { name: "seed", testMatch: /setup[\\/]seed\.setup\.ts$/, teardown: "cleanup" },
    { name: "cleanup", testMatch: /setup[\\/]cleanup\.setup\.ts$/ },
    { name: "auth", testMatch: /setup[\\/]auth\.setup\.ts$/, dependencies: ["seed"] },
    { name: "e2e", testMatch: /specs[\\/].*\.spec\.ts$/, dependencies: ["auth"] },
  ],
});
