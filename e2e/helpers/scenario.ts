// Phần dùng chung giữa các nhóm kịch bản: dựng slot trên chi nhánh thử, đọc response của BE, kiểm K-DEC, tìm dòng hàng chờ / thẻ lịch sử.
import { spawnSync } from "node:child_process";
import { expect, type Page, type Response } from "@playwright/test";
import { cancelAsCustomer, createOnlineBooking, type BeApi, type CourtSlot, type OnlineBookingResult } from "./api";
import type { SubmitResult, UiSlot } from "./booking-ui";
import { getBooking, getPrimaryDecisions, query, type BookingRow, type DecisionRow } from "./db";
import { goTo } from "./nav";
import { loadRun } from "../setup/env";

export const QUEUE_URL = { manager: "/manager/booking-approvals", owner: "/owner/booking-approvals" } as const;

// ===== Slot =====

export interface Slot {
  ui: UiSlot;
  api: CourtSlot[];
  date: string;
  start: string;
  end: string;
}

/**
 * Slot trên chi nhánh thử `branch`: sân thường `index` 0…4 ("E2E Sân 1…5") hoặc sân VIP 0…1 ("E2E VIP 1…2").
 * Truyền nhiều chỉ số thì đặt cùng khung giờ trên nhiều sân.
 */
export function slotOn(branch: "A" | "B", kind: "standard" | "vip", indexes: number[], start: string, end: string, date: string): Slot {
  const data = loadRun().branches[branch];
  const ids = kind === "standard" ? data.standardCourtIds : data.vipCourtIds;
  const names = indexes.map((i) => (kind === "standard" ? `E2E Sân ${i + 1}` : `E2E VIP ${i + 1}`));
  return {
    ui: { branchName: data.name, courtTypeName: kind === "standard" ? "Tiêu chuẩn" : "VIP", courtNames: names, date, start, end },
    api: indexes.map((i) => ({ courtId: ids[i], start, end })),
    date,
    start,
    end,
  };
}

// ===== Response của BE =====

export function created(result: SubmitResult): OnlineBookingResult {
  if (result.status !== 201 || !result.data) {
    throw new Error(`E2E: đặt sân không thành công: HTTP ${result.status} ${result.code ?? ""} ${result.message ?? ""}`.trim());
  }
  return result.data;
}

export interface Envelope<T> {
  code?: string;
  message?: string;
  data?: T | null;
}

export async function envelope<T>(response: Response): Promise<Envelope<T>> {
  return (await response.json().catch(() => ({}))) as Envelope<T>;
}

/** Response của lệnh POST đầu tiên tới `pathPart` mà không phải 401: trang mở lâu (chờ cửa sổ check-in) thì access token hết hạn,
 *  FE nhận 401 rồi tự đổi token (`/api/auth/refresh`) và gửi lại lệnh — kết quả thật là response của lần gửi lại */
export function waitForPost(page: Page, pathPart: string): Promise<Response> {
  return page.waitForResponse((r) => r.url().includes(pathPart) && r.request().method() === "POST" && r.status() !== 401);
}

/** Chi tiết đơn (`BookingDto`) — chỉ các trường kịch bản đối chiếu */
export interface BookingDetail {
  status: string;
  source: string;
  finalTotal: number;
  depositRate: number | null;
  depositAmount: number | null;
  remainingAmount: number | null;
  depositSource: string | null;
  approvalExpiresAt: string | null;
  approvalReasonCode: string | null;
  depositExplanation: string | null;
  cancelSource: string | null;
  cancelReason: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
}

/** Kết quả duyệt / từ chối (`POST /api/bookings/{id}/approve|reject`) */
export interface ApprovalResponse {
  approvalResult: string;
  status: string;
  depositSource: string | null;
  depositRate: number | null;
  depositAmount: number | null;
  remainingAmount: number | null;
  expiresAt: string | null;
}

export const num = (value: string | null): number | null => (value === null ? null : Number(value));

export function secondsBetween(a: Date, b: Date): number {
  return Math.abs(a.getTime() - b.getTime()) / 1000;
}

// ===== Kiểm dùng lại =====

/** K-DEC (đặc tả E2E Mục 4.3): đúng một dòng PRIMARY của booking, khớp decision của BE, idempotency = bookingId */
export async function kDec(booking: BookingRow): Promise<DecisionRow> {
  const rows = await getPrimaryDecisions(booking.id);
  expect(rows, "K-DEC: đúng một quyết định PRIMARY cho booking").toHaveLength(1);
  const decision = rows[0];
  expect(decision.decision_id).toBe(booking.tadss_decision_id);
  expect(decision.idempotency_key).toBe(booking.id);
  expect(decision.correlation_id).not.toBeNull();
  return decision;
}

export function queueRow(page: Page, bookingCode: string) {
  return page.locator("tr", { hasText: bookingCode });
}

export function historyCard(page: Page, bookingCode: string) {
  return page.locator("div.rounded-xl.border-2", { hasText: bookingCode });
}

/** Khách mở hộp hủy của đơn trong Lịch sử; trả chữ của phần "Thông tin hoàn tiền" (chưa bấm hủy) */
export async function openCancelDialog(page: Page, bookingCode: string): Promise<string> {
  await goTo(page, "/bookings");
  await historyCard(page, bookingCode).getByRole("button", { name: "Xem chi tiết" }).click();
  const modal = page.getByRole("dialog", { name: "Chi tiết đặt sân" });
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await modal.getByRole("button", { name: "Hủy đặt sân" }).click();
  const confirm = page.getByRole("dialog", { name: "Xác nhận hủy đặt sân" });
  await expect(confirm.getByRole("heading", { name: "Thông tin hoàn tiền" })).toBeVisible({ timeout: 15_000 });
  await expect(confirm.getByText("Đang tải chính sách hoàn tiền...")).toHaveCount(0, { timeout: 15_000 });
  return confirm.locator("div.rounded-lg", { has: page.getByRole("heading", { name: "Thông tin hoàn tiền" }) }).innerText();
}

/** Khách bấm "Xác nhận hủy" ở hộp hủy đang mở */
export async function confirmCustomerCancel(page: Page, bookingId: string): Promise<void> {
  const response = waitForPost(page, `/api/me/bookings/${bookingId}/cancel`);
  await page.getByRole("dialog", { name: "Xác nhận hủy đặt sân" }).getByRole("button", { name: "Xác nhận hủy" }).click();
  expect((await response).ok()).toBe(true);
  await expect(page.getByRole("dialog", { name: "Xác nhận hủy đặt sân" })).toBeHidden({ timeout: 15_000 });
}

/** Booking mới nhất của khách trong DB (đơn bị từ chối không trả `data`) */
export async function latestBookingOf(customerId: string): Promise<BookingRow> {
  const rows = await query<{ id: string }>(`select id from bookings where customer_id = $1 order by created_at desc limit 1`, [customerId]);
  if (rows.length !== 1) throw new Error("E2E: khách chưa có booking nào");
  return getBooking(rows[0].id);
}

/** Khách khác đặt lại đúng slot (slot đã được nhả) rồi tự hủy để không để hết hạn (đặc tả E2E Mục 4.6) */
export async function rebookAndCancel(api: BeApi, slot: Slot): Promise<OnlineBookingResult> {
  const again = await createOnlineBooking(api, slot.date, slot.api);
  await cancelAsCustomer(api, again.bookingId);
  return again;
}

/**
 * Số request override tới TADSS cho `decisionId` từ mốc `since`, đếm trong log request của container TADSS trên máy deploy
 * (Serilog ghi một dòng hoàn tất cho mỗi request, có đường dẫn `/decisions/{id}/override`; E2E-12 bước 4).
 * Đọc phần cuối log kèm dấu thời gian (`-t --tail`) rồi tự lọc theo `since`: 05/12 trên máy deploy `docker logs --since` (và `--tail`
 * dài hơn ~5.000 dòng) trả rỗng không báo lỗi khi phải đọc lùi qua đoạn log cũ, làm kịch bản đếm được 0. Log rỗng ⇒ báo lỗi đọc,
 * không trả 0 (TADSS ghi health check mỗi 5 giây nên log không bao giờ rỗng).
 */
export function tadssOverrideRequests(decisionId: string, since: Date): number {
  const container = process.env.E2E_TADSS_CONTAINER ?? "tadss-runtime";
  const result = spawnSync("docker", ["logs", "-t", "--tail", "4000", container], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`E2E: không đọc được log của ${container}: ${(result.stderr ?? "").slice(0, 200)}`);
  const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) throw new Error(`E2E: log của ${container} đọc ra rỗng (docker logs không đọc được), không đếm được request override`);
  const oldest = Date.parse(lines[0].slice(0, lines[0].indexOf(" ")));
  if (!(oldest <= since.getTime())) throw new Error(`E2E: phần log đọc được của ${container} không phủ tới mốc ${since.toISOString()}`);
  return lines.filter((line) => Date.parse(line.slice(0, line.indexOf(" "))) >= since.getTime() && line.includes(`${decisionId}/override`)).length;
}
