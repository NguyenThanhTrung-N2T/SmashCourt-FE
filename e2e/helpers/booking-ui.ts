// Thao tác giao diện dùng lại giữa các kịch bản: khách đặt sân qua bốn bước của FE (UC-BOOKING-01), mở trang kết quả,
// chặn chuyển sang VNPay thật. Ô thời gian của FE chọn bằng kéo chuột trên "thanh" của từng sân (InteractiveTimeGrid: 06:00–22:00, khối 30 phút).
import { expect, type Locator, type Page, type Response } from "@playwright/test";
import type { OnlineBookingResult } from "./api";
import { goTo } from "./nav";
import { toMinutes } from "./slots";

const GRID_START_MINUTES = 6 * 60;
const GRID_BLOCKS = 32;

export interface UiSlot {
  branchName: string;
  courtTypeName: string;
  /** Sân đầu tiên được kéo chọn giờ, các sân sau bấm thêm vào cùng khung giờ */
  courtNames: string[];
  date: string;
  start: string;
  end: string;
}

/** Kết quả gửi đơn: HTTP status và envelope của BE (`data` có khi 201) */
export interface SubmitResult {
  status: number;
  code: string | null;
  message: string | null;
  data: OnlineBookingResult | null;
}

async function readEnvelope(response: Response): Promise<SubmitResult> {
  const body = (await response.json().catch(() => ({}))) as { code?: string; message?: string; data?: OnlineBookingResult };
  return { status: response.status(), code: body.code ?? null, message: body.message ?? null, data: body.data ?? null };
}

// Bấm "Tiếp tục" nếu bước hiện tại chưa tự chuyển sang bước có tiêu đề `nextHeading`
async function advanceTo(page: Page, nextHeading: string): Promise<void> {
  const heading = page.getByRole("heading", { name: nextHeading });
  if (await heading.isVisible().catch(() => false)) return;
  const next = page.getByRole("button", { name: "Tiếp tục" });
  if (await next.isEnabled().catch(() => false)) await next.click();
  await expect(heading).toBeVisible();
}

/** Thanh thời gian (32 khối 30 phút, 06:00–22:00) của một sân trên lưới giờ */
export function courtTrack(page: Page, courtName: string): Locator {
  return page
    .locator("div.flex.items-center.gap-4")
    .filter({ has: page.getByText(courtName, { exact: true }) })
    .locator("div.cursor-crosshair");
}

// Đưa vùng khối [from; to] vào khung nhìn của thanh cuộn ngang rồi trả tọa độ x giữa hai khối đầu / cuối
async function blockCenters(track: Locator, fromIdx: number, toIdx: number): Promise<{ x1: number; x2: number; y: number }> {
  await track.scrollIntoViewIfNeeded();
  await track.evaluate(
    (el, ratio) => {
      const scroller = el.closest(".overflow-x-auto");
      if (!scroller) return;
      const trackBox = el.getBoundingClientRect();
      const scrollerBox = scroller.getBoundingClientRect();
      const targetX = trackBox.left + trackBox.width * ratio;
      scroller.scrollLeft += targetX - (scrollerBox.left + scrollerBox.width / 2);
    },
    (fromIdx + toIdx + 1) / 2 / GRID_BLOCKS,
  );
  const box = await track.boundingBox();
  if (!box) throw new Error("E2E: không thấy thanh thời gian của sân");
  const blockWidth = box.width / GRID_BLOCKS;
  return { x1: box.x + blockWidth * (fromIdx + 0.5), x2: box.x + blockWidth * (toIdx + 0.5), y: box.y + box.height / 2 };
}

/** Kéo chọn khung giờ trên sân đầu, bấm thêm các sân còn lại vào cùng khung giờ */
export async function selectSlot(page: Page, courtNames: string[], start: string, end: string): Promise<void> {
  const fromIdx = (toMinutes(start) - GRID_START_MINUTES) / 30;
  const toIdx = (toMinutes(end) - GRID_START_MINUTES) / 30 - 1;
  const first = courtTrack(page, courtNames[0]);
  await expect(first).toBeVisible();
  const { x1, x2, y } = await blockCenters(first, fromIdx, toIdx);
  await page.mouse.move(x1, y);
  await page.mouse.down();
  await page.mouse.move(x2, y, { steps: Math.max(4, (toIdx - fromIdx) * 3) });
  await page.mouse.up();
  for (const name of courtNames.slice(1)) {
    const track = courtTrack(page, name);
    const { x1: x, y: ty } = await blockCenters(track, fromIdx, toIdx);
    await page.mouse.click(x, ty);
  }
}

/** Khách đi bước 1–3 của trình đặt sân tới lưới giờ của ngày `slot.date` (chưa chọn giờ) */
export async function openTimeGrid(page: Page, slot: UiSlot): Promise<void> {
  // Kịch bản nhiều vai trò mở nhiều trang: trang ở nền bị trình duyệt hãm vẽ lại nên thao tác kéo dễ bị bỏ
  await page.bringToFront();
  await goTo(page, "/bookings/new");
  await expect(page.getByRole("heading", { name: "Chọn chi nhánh" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(slot.branchName) }).first().click();
  await advanceTo(page, "Chọn loại sân");
  await page.getByRole("button", { name: new RegExp(slot.courtTypeName) }).first().click();
  await advanceTo(page, "Chọn sân và thời gian");
  // Đổi ngày thì FE tải lại lưới giờ từng sân; kéo khi lưới đang tải thì lựa chọn bị bỏ (mạng chậm, lượt 03/12).
  // Ngày đang chọn sẵn đúng ngày cần (đơn hôm nay) thì không có lần tải lại nào để chờ
  const dateInput = page.locator('input[type="date"]');
  if ((await dateInput.inputValue()) !== slot.date) {
    const gridLoaded = page.waitForResponse((r) => r.url().includes("/time-grid?") && r.url().includes(`date=${slot.date}`));
    await dateInput.fill(slot.date);
    await gridLoaded;
  }
  await page.waitForLoadState("networkidle").catch(() => undefined);
}

/** Khách đi đủ bốn bước đặt sân trên giao diện tới màn "Xác nhận thông tin" (chưa gửi) */
export async function fillBookingWizard(page: Page, slot: UiSlot): Promise<void> {
  await openTimeGrid(page, slot);
  await selectOnGrid(page, slot);
}

/** Trên lưới giờ đang mở: chọn khung giờ của `slot` rồi sang màn "Xác nhận thông tin" */
export async function selectOnGrid(page: Page, slot: UiSlot): Promise<void> {
  // Giá xem trước tính bất đồng bộ: chờ tới khi thanh "Tạm tính" có số tiền khác 0 rồi mới sang bước xác nhận.
  // Thanh chưa hiện (lựa chọn chưa được nhận) thì kéo lại
  const summary = page.locator("div.rounded-2xl", { has: page.getByRole("heading", { name: "Tạm tính" }) }).last();
  await expect(async () => {
    if (!(await summary.isVisible())) await selectSlot(page, slot.courtNames, slot.start, slot.end);
    await expect(summary).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 45_000 });
  await expect(summary).toContainText(/[1-9][\d.]*\s*đ/);
  await advanceTo(page, "Xác nhận thông tin");
}

/** Bấm "Xác nhận đặt sân", trả response của POST /api/bookings/online */
export async function submitBooking(page: Page): Promise<SubmitResult> {
  const response = page.waitForResponse((r) => r.url().includes("/api/bookings/online") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Xác nhận đặt sân" }).click();
  return readEnvelope(await response);
}

/** Đặt sân trọn bốn bước; đơn tạo được thì chờ trang kết quả của FE */
export async function bookViaUi(page: Page, slot: UiSlot): Promise<SubmitResult> {
  await fillBookingWizard(page, slot);
  const result = await submitBooking(page);
  if (result.status === 201) await page.waitForURL(/\/bookings\/result/);
  return result;
}

/**
 * Chặn mọi chuyển trang sang VNPay thật (sandbox): trả trang giả và ghi lại URL thanh toán FE đã mở.
 * Gọi trước thao tác bấm "Thanh toán". Đọc URL cuối cùng bằng hàm trả về.
 */
export async function interceptVnPay(page: Page): Promise<() => string | null> {
  let captured: string | null = null;
  await page.route(/vnpayment\.vn/, async (route) => {
    captured = route.request().url();
    await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fakeVnPayPage(captured) });
  });
  return () => captured;
}

/** Trang VNPay giả: in các tham số chính của link FE đã mở (số tiền, mã giao dịch, nội dung, hạn) để ảnh trong báo cáo đọc được */
function fakeVnPayPage(paymentUrl: string): string {
  const params = new URL(paymentUrl).searchParams;
  const escape = (value: string) => value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
  // vnp_ExpireDate dạng yyyyMMddHHmmss theo giờ VN
  const expire = (params.get("vnp_ExpireDate") ?? "").replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, "$4:$5:$6 $3/$2/$1");
  const rows: Array<[string, string]> = [
    ["Số tiền", `${vnPayAmount(paymentUrl).toLocaleString("vi-VN")} đ`],
    ["Mã giao dịch", params.get("vnp_TxnRef") ?? ""],
    ["Nội dung", params.get("vnp_OrderInfo") ?? ""],
    ["Hạn thanh toán", expire],
  ];
  const table = rows.map(([label, value]) => `<tr><th>${label}</th><td>${escape(value)}</td></tr>`).join("");
  return `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui,sans-serif;margin:48px;color:#1f2937">
<h1 style="margin:0 0 4px">Cổng VNPay giả của bộ E2E</h1>
<p style="margin:0 0 24px;color:#6b7280">Bộ kiểm thử chặn chuyển sang VNPay thật; dưới đây là link thanh toán FE đã mở.</p>
<table style="border-collapse:collapse;font-size:18px">${table}</table>
<style>th{text-align:left;padding:8px 24px 8px 0;color:#6b7280;font-weight:500}td{padding:8px 0;font-weight:600}</style></body>`;
}

/** Số tiền (VND) của link VNPay: vnp_Amount / 100 */
export function vnPayAmount(paymentUrl: string): number {
  return Number(new URL(paymentUrl).searchParams.get("vnp_Amount")) / 100;
}
