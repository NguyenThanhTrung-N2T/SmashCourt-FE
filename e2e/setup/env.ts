// Biến môi trường và trạng thái lượt chạy của E2E (P6-70, P6-72). Không in giá trị bí mật ra log hay báo cáo.
// Trên máy deploy không cần đặt gì: thiếu biến nào thì đọc từ file bí mật của bản deploy (`smashcourt-deploy.env` ở gốc workspace,
// cùng quy tắc với `SmashCourt-BE/deploy/env-file.sh`).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const E2E_DIR = path.resolve(__dirname, "..");
export const AUTH_DIR = path.join(E2E_DIR, ".auth");
export const RESULTS_DIR = path.join(E2E_DIR, "results");
const RUN_FILE = path.join(AUTH_DIR, "secret.json");

export type StaffAlias = "OWNER-1" | "MGR-A1" | "MGR-B1" | "STAFF-A1";
/**
 * Khách thử. Mỗi kịch bản làm ĐỔI lịch sử khách (hủy muộn, không đến, đến chơi đủ) dùng khách riêng của nó, vì từ khi `RiskAdjusted` là
 * PRIMARY (Epic 6D-C, T16) lịch sử khách quyết định mức cọc: `CUS-REFUND` cho E2E-16 / E2E-25, `CUS-R6`, `CUS-R11`, `CUS-R12` cho nhóm R.
 * `CUS-P*` là chân dung P1…P9 của plan 6D-C Mục 6.1, lịch sử dựng sẵn ở `history.ts`.
 */
export type CustomerAlias =
  | "CUS-STD"
  | "CUS-RACE"
  | "CUS-SLV"
  | "CUS-REVIEW"
  | "CUS-EXPIRY"
  | "CUS-NOSHOW"
  | "CUS-REFUND"
  | "CUS-P1"
  | "CUS-P3"
  | "CUS-P5"
  | "CUS-P6"
  | "CUS-P7"
  | "CUS-P9"
  | "CUS-R6"
  | "CUS-R11"
  | "CUS-R12";
export type Alias = StaffAlias | CustomerAlias;

export const STAFF_ALIASES: readonly StaffAlias[] = ["OWNER-1", "MGR-A1", "MGR-B1", "STAFF-A1"];
export const CUSTOMER_ALIASES: readonly CustomerAlias[] = [
  "CUS-STD",
  "CUS-RACE",
  "CUS-SLV",
  "CUS-REVIEW",
  "CUS-EXPIRY",
  "CUS-NOSHOW",
  "CUS-REFUND",
  "CUS-P1",
  "CUS-P3",
  "CUS-P5",
  "CUS-P6",
  "CUS-P7",
  "CUS-P9",
  "CUS-R6",
  "CUS-R11",
  "CUS-R12",
];

export interface RunUser {
  id: string;
  email: string;
  fullName: string;
}

export interface RunBranch {
  id: string;
  name: string;
  /** Sân thường (loại "Tiêu chuẩn") rồi sân VIP, theo tên */
  standardCourtIds: string[];
  vipCourtIds: string[];
}

/** Trạng thái một lượt dựng dữ liệu: ghi ở `e2e/.auth/secret.json` (gitignore), chỉ đọc trong tiến trình test */
export interface RunState {
  runId: string;
  createdAt: string;
  password: string;
  users: Record<Alias, RunUser>;
  branches: { A: RunBranch; B: RunBranch };
  promotionId: string;
  serviceIds: string[];
}

let deployEnvCache: Record<string, string> | null = null;

function deployEnvFile(): string {
  if (process.env.SMASHCOURT_ENV_FILE) return process.env.SMASHCOURT_ENV_FILE;
  return path.resolve(E2E_DIR, "..", "..", "smashcourt-deploy.env");
}

// File .env đơn giản: KEY=VALUE mỗi dòng, bỏ dòng chú thích, bỏ nháy bao ngoài
function deployEnv(): Record<string, string> {
  if (deployEnvCache) return deployEnvCache;
  const file = deployEnvFile();
  const values: Record<string, string> = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  }
  deployEnvCache = values;
  return values;
}

// Biến E2E_* đặt sẵn thắng; không có thì lấy khóa tương ứng của bản deploy; vẫn không có thì báo tên biến (không báo giá trị)
function required(name: string, deployKey?: string): string {
  const value = process.env[name] ?? (deployKey ? deployEnv()[deployKey] : undefined);
  if (!value) {
    const hint = deployKey ? ` hoặc khóa ${deployKey} trong ${deployEnvFile()}` : "";
    throw new Error(`E2E: thiếu biến ${name}${hint}`);
  }
  return value;
}

function databaseUrl(database: "smashcourt" | "tadss"): string {
  const override = database === "smashcourt" ? process.env.E2E_DB_URL : process.env.E2E_TADSS_DB_URL;
  if (override) return override;
  const user = encodeURIComponent(required("E2E_DB_USER", "POSTGRES_USER"));
  const password = encodeURIComponent(required("E2E_DB_PASSWORD", "POSTGRES_PASSWORD"));
  return `postgres://${user}:${password}@127.0.0.1:15432/${database}`;
}

export const env = {
  /** FE Vercel production (P6-70) */
  baseUrl: process.env.E2E_BASE_URL ?? "https://smashcourt-ai.vercel.app",
  /** BE của bản deploy gọi thẳng, không qua ngrok */
  apiUrl: process.env.E2E_API_URL ?? "http://127.0.0.1:8080",
  tadssUrl: process.env.E2E_TADSS_URL ?? "http://127.0.0.1:8081",
  /** Đường dẫn repo BE (chạy K-SC6, `deploy/tadss-flag.sh`) */
  beRepoDir: process.env.E2E_BE_DIR ?? path.resolve(E2E_DIR, "..", "..", "SmashCourt-BE"),
  /** Đường dẫn repo TADSS (nạp kết quả vào bảng "Kiểm thử" bằng `perf/board.py`) */
  tadssRepoDir: process.env.E2E_TADSS_DIR ?? path.resolve(E2E_DIR, "..", "..", "TADSS-Runtime"),
  dbUrl: () => databaseUrl("smashcourt"),
  /** Chuỗi kết nối Npgsql cho K-SC6 (`SC6_CONNECTION_STRING`), database `smashcourt` của bản deploy */
  sc6ConnectionString: () =>
    process.env.SC6_CONNECTION_STRING ??
    `Host=127.0.0.1;Port=15432;Database=smashcourt;Username=${required("E2E_DB_USER", "POSTGRES_USER")};Password=${required("E2E_DB_PASSWORD", "POSTGRES_PASSWORD")}`,
  tadssDbUrl: () => databaseUrl("tadss"),
  vnpayHashSecret: () => required("E2E_VNPAY_HASH_SECRET", "VNPAY_HASH_SECRET"),
  vnpayTmnCode: () => required("E2E_VNPAY_TMN_CODE", "VNPAY_TMN_CODE"),
  tadssApiKey: () => required("E2E_TADSS_API_KEY", "TADSS_API_KEY"),
  /** Đặt 1 để giữ dữ liệu sau lượt (gỡ lỗi); mặc định dọn ở globalTeardown */
  keepData: process.env.E2E_KEEP_DATA === "1",
};

export function saveRun(state: RunState): void {
  mkdirSync(AUTH_DIR, { recursive: true });
  writeFileSync(RUN_FILE, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
}

export function loadRun(): RunState {
  if (!existsSync(RUN_FILE)) throw new Error("E2E: chưa dựng dữ liệu (thiếu e2e/.auth/secret.json); chạy npm run test:e2e");
  return JSON.parse(readFileSync(RUN_FILE, "utf8")) as RunState;
}

export function hasRun(): boolean {
  return existsSync(RUN_FILE);
}

export function authFile(alias: Alias): string {
  return path.join(AUTH_DIR, `${alias.toLowerCase()}.json`);
}
