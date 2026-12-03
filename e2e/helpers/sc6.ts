// K-SC6 sau mỗi nhóm (đặc tả E2E Mục 3.6, plan F17 Mục 4): chạy bộ kiểm bất biến booking của BE (`Category=Staging`) trên DB của
// bản deploy cho khoảng [t_start; t_end] của nhóm. Schema `tadss` của bản deploy ở database khác nên báo cáo có `orphanCheckError`
// (đúng như đặc tả), các điều SC6 vẫn được kiểm. Bí mật đưa qua biến môi trường của tiến trình con, không in.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { env, RESULTS_DIR } from "../setup/env";

export interface Sc6Report {
  status: "PASS" | "FAIL" | "INCONCLUSIVE";
  checkedBookings: number;
  checkedDecisions: number;
  violationsByRule: Record<string, number>;
  violations: { rule: string; bookingCode?: string; detail: string }[];
  orphanCheckError: string | null;
  abortReason: string | null;
}

/** Mốc bắt đầu / kết thúc của một nhóm kịch bản */
export class Sc6Window {
  to: Date | null = null;

  constructor(readonly from: Date = new Date()) {}

  close(): void {
    this.to = new Date();
  }
}

/** Chạy K-SC6 cho `window` đã đóng; ghi `results/sc6-<nhóm>.json`. `dotnet test` build BE lần đầu nên có thể mất vài phút */
export function runSc6(group: string, window: Sc6Window): Sc6Report {
  // SC6_TO_UTC phải trước lúc chạy kiểm để tập dữ liệu cố định
  const end = window.to ?? new Date();
  const to = new Date(Math.min(end.getTime(), Date.now() - 1_000));
  mkdirSync(RESULTS_DIR, { recursive: true });
  const output = path.join(RESULTS_DIR, `sc6-${group}.json`);
  const result = spawnSync(
    "dotnet",
    ["test", "SmashCourt-BE.Tests", "-c", "Release", "--filter", "Category=Staging", "--nologo", "-v", "q"],
    {
      cwd: env.beRepoDir,
      encoding: "utf8",
      timeout: 15 * 60_000,
      env: {
        ...process.env,
        SC6_CONNECTION_STRING: env.sc6ConnectionString(),
        SC6_FROM_UTC: window.from.toISOString(),
        SC6_TO_UTC: to.toISOString(),
        TADSS_BASE_URL: env.tadssUrl,
        TADSS_API_KEY: env.tadssApiKey(),
        SC6_OUTPUT: output,
      },
    },
  );
  if (!existsSync(output)) {
    throw new Error(`E2E: K-SC6 không ghi báo cáo (dotnet test thoát ${result.status}): ${(result.stdout ?? "").slice(-600)}`);
  }
  return JSON.parse(readFileSync(output, "utf8")) as Sc6Report;
}
