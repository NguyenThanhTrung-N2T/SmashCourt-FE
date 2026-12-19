// Thao tác của nhân viên trên màn "Đặt sân" (FE `BookingManagementBase`): ngăn chi tiết đơn (check-in, thêm dịch vụ, check-out, hủy,
// xác nhận hoàn), hàng chờ hoàn tiền mở từ thẻ "Chờ hoàn tiền", bảng tóm tắt, đặt tại quầy. Dùng ở nhóm C (E2E-09, 15, 16, 19, 21, 22, 25).
// Mọi thao tác đổi trạng thái của FE đi qua hộp xác nhận chung (`ConfirmationDialog`, role="alertdialog", tên = tiêu đề hộp).
import { expect, type Locator, type Page, type Response } from "@playwright/test";
import { selectSlot } from "./booking-ui";
import { fullLoad } from "./nav";
import { envelope, waitForPost, type BookingDetail, type Slot } from "./scenario";
import { vnInstant } from "./slots";

export const STAFF_BOOKINGS = "/staff/bookings";

/** Ngăn "Chi tiết đơn" đang mở */
export function bookingDrawer(page: Page): Locator {
  return page.locator("div.fixed.right-0", { has: page.getByText("Chi tiết đơn", { exact: true }) });
}

/** Mở chi tiết đơn bằng đường dẫn `?bookingId=` (FE mở ngăn chi tiết khi tải trang); Quản lý dùng cùng màn ở `/manager/bookings` */
export async function openStaffBooking(page: Page, bookingId: string, bookingCode: string, basePath = STAFF_BOOKINGS): Promise<Locator> {
  await fullLoad(page, `${basePath}?bookingId=${bookingId}`);
  const drawer = bookingDrawer(page);
  await expect(drawer.getByRole("heading", { name: bookingCode })).toBeVisible({ timeout: 30_000 });
  return drawer;
}

/** Bấm nút xác nhận của hộp xác nhận chung có tiêu đề `title` */
export async function confirmDialog(page: Page, title: string): Promise<Locator> {
  const dialog = page.getByRole("alertdialog", { name: title });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Xác nhận", exact: true }).click();
  return dialog;
}

/** Bấm một nút của ngăn chi tiết, xác nhận ở hộp `title`, trả response của BE cho `POST /api/bookings/{id}/{action}` */
async function drawerAction(page: Page, bookingId: string, button: string, title: string, action: string): Promise<Response> {
  const response = waitForPost(page, `/api/bookings/${bookingId}/${action}`);
  await bookingDrawer(page).getByRole("button", { name: button }).click();
  await confirmDialog(page, title);
  const result = await response;
  expect(result.ok(), `${action}: HTTP ${result.status()} ${(await envelope<unknown>(result)).message ?? ""}`).toBe(true);
  return result;
}

export async function checkIn(page: Page, bookingId: string): Promise<void> {
  // Ngăn mở sẵn trước giờ: FE tính lại cửa sổ check-in mỗi 30 giây (`useNow`, P6-77) ⇒ nút hiện chậm nhất 30 giây sau mốc mở
  await expect(bookingDrawer(page).getByRole("button", { name: "Xác nhận đến" })).toBeVisible({ timeout: 45_000 });
  await drawerAction(page, bookingId, "Xác nhận đến", "Xác nhận khách đến - Check in", "check-in");
  await expect(bookingDrawer(page).getByRole("button", { name: "Rời sân" })).toBeVisible({ timeout: 15_000 });
}

export async function checkOut(page: Page, bookingId: string): Promise<void> {
  await drawerAction(page, bookingId, "Rời sân", "Xác nhận rời - Check out", "checkout");
}

export async function cancelByStaff(page: Page, bookingId: string): Promise<void> {
  await drawerAction(page, bookingId, "Hủy đơn", "Hủy đơn đặt", "cancel");
}

/** Số tiền ở dòng "Còn phải thu khi check-out" của ngăn chi tiết (đơn đã cọc) */
export async function remainingInDrawer(page: Page): Promise<string> {
  return bookingDrawer(page).locator("div.flex.justify-between", { hasText: "Còn phải thu khi check-out" }).innerText();
}

/** Thêm `quantity` đơn vị một dịch vụ bằng hộp "Thêm dịch vụ" (mỗi lần bấm "+" FE gửi một request số lượng 1) */
export async function addService(page: Page, bookingId: string, serviceName: string, quantity: number): Promise<void> {
  const drawer = bookingDrawer(page);
  const modal = page.locator("div.fixed", { has: page.getByRole("heading", { name: "Thêm dịch vụ" }) });
  if (!(await modal.isVisible())) await drawer.getByRole("button", { name: "Thêm dịch vụ" }).click();
  await expect(modal).toBeVisible();
  const row = modal.locator("div.py-3", { hasText: serviceName });
  await expect(row).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < quantity; i++) {
    const added = page.waitForResponse((r) => r.url().includes(`/api/bookings/${bookingId}/services`) && r.request().method() === "POST");
    await expect(row.getByRole("button").last()).toBeEnabled();
    await row.getByRole("button").last().click();
    const response = await added;
    expect(response.ok(), `thêm ${serviceName}: HTTP ${response.status()}`).toBe(true);
  }
}

export async function closeAddService(page: Page): Promise<void> {
  const modal = page.locator("div.fixed", { has: page.getByRole("heading", { name: "Thêm dịch vụ" }) });
  await modal.getByRole("button", { name: "Xong" }).click();
  await expect(modal).toBeHidden();
}

// ===== Bảng tóm tắt và hàng chờ hoàn tiền =====

/** Thẻ của bảng tóm tắt theo nhãn ("Đơn đặt sân hôm nay", "Hoàn thành", "Doanh thu", "Chờ hoàn tiền"…) */
export function summaryCard(page: Page, label: string): Locator {
  return page.locator("div.relative.rounded-2xl", { has: page.getByText(label, { exact: true }).first() }).first();
}

export async function summaryValue(page: Page, label: string): Promise<string> {
  return (await summaryCard(page, label).locator("p.mt-3").innerText()).trim();
}

/** Mở ngăn "Chờ hoàn tiền" từ thẻ của bảng tóm tắt (trang nhân viên đang mở) */
export async function openRefundQueue(page: Page): Promise<Locator> {
  await summaryCard(page, "Chờ hoàn tiền").click();
  const queue = page.locator("div.fixed.right-0", { has: page.getByText("Chờ hoàn tiền", { exact: true }) });
  await expect(queue).toBeVisible();
  await expect(queue.locator("div.animate-pulse")).toHaveCount(0, { timeout: 15_000 });
  return queue;
}

export function refundRow(queue: Locator, bookingCode: string): Locator {
  return queue.locator("div.bg-surface-1.rounded-lg", { hasText: bookingCode });
}

/** Bấm "Xác nhận" của dòng trong hàng chờ hoàn; trả hộp xác nhận (chưa bấm) để kịch bản đọc câu xác nhận */
export async function requestRefundConfirm(page: Page, queue: Locator, bookingCode: string): Promise<Locator> {
  await refundRow(queue, bookingCode).getByRole("button", { name: "Xác nhận" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Xác nhận hoàn tiền" });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function submitRefundConfirm(page: Page, dialog: Locator, bookingId: string): Promise<void> {
  const response = waitForPost(page, `/api/bookings/${bookingId}/confirm-refund`);
  await dialog.getByRole("button", { name: "Xác nhận", exact: true }).click();
  expect((await response).ok()).toBe(true);
}

// ===== Đặt tại quầy =====

export interface WalkInOptions {
  /** Khách có tài khoản: tên đầy đủ để tìm; không có thì khách vãng lai */
  customerName?: string;
  guestName?: string;
  guestPhone?: string;
  /** Mã khuyến mãi chọn ở khung ưu đãi (chỉ khách có tài khoản) */
  promotionCode?: string;
}

export interface WalkInForm {
  /** Toàn bộ chữ của cột "Thanh toán" lúc gửi (tạm tính, giảm hạng, khuyến mãi, tổng) */
  summary: string;
  submit: () => Promise<{ response: Response; data: (BookingDetail & { id: string; bookingCode: string }) | null }>;
}

/** Mở "Đặt tại quầy", điền khách, chọn slot, thu sau, (tùy chọn) khuyến mãi; chưa gửi */
export async function fillWalkIn(page: Page, slot: Slot, options: WalkInOptions): Promise<WalkInForm> {
  await page.getByRole("button", { name: "Đặt tại quầy" }).first().click();
  await expect(page.getByRole("heading", { name: "Lịch trình" })).toBeVisible();
  if (options.customerName) {
    await page.getByRole("tab", { name: "Khách có tài khoản" }).click();
    await page.getByLabel("Tìm khách hàng").fill(options.customerName);
    await page.getByRole("button", { name: new RegExp(options.customerName) }).first().click({ timeout: 15_000 });
  } else {
    await page.getByPlaceholder("Nguyễn Văn A").fill(options.guestName ?? "E2E Khách vãng lai");
    await page.getByPlaceholder("Ví dụ: 0901234567").fill(options.guestPhone ?? "0900000099");
  }
  const payNow = page.getByRole("checkbox", { name: /Thanh toán ngay/ });
  if (await payNow.isChecked()) await page.getByText("Thanh toán ngay", { exact: true }).click();
  await expect(payNow).not.toBeChecked();
  const dateInput = page.locator('input[type="date"][min]');
  if ((await dateInput.inputValue()) !== slot.date) {
    const gridLoaded = page.waitForResponse((r) => r.url().includes("/time-grid?") && r.url().includes(`date=${slot.date}`));
    await dateInput.fill(slot.date);
    await gridLoaded;
  }
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const submit = page.getByRole("button", { name: "Tạo đơn đặt tại quầy" });
  await expect(async () => {
    if (!(await submit.isEnabled())) await selectSlot(page, slot.ui.courtNames, slot.start, slot.end);
    await expect(submit).toBeEnabled({ timeout: 5_000 });
  }).toPass({ timeout: 45_000 });
  const aside = page.locator("aside", { has: page.getByRole("heading", { name: "Thanh toán" }) });
  await expect(aside.getByText("Đang tính...")).toHaveCount(0, { timeout: 15_000 });
  if (options.promotionCode) {
    await aside.getByRole("button", { name: new RegExp(options.promotionCode) }).click({ timeout: 15_000 });
    await expect(aside.getByText(/Tiết kiệm [\d.]+\s*đ/)).toBeVisible();
    // Chọn mã xong FE tính lại tổng: chờ hết "Đang tính..." và dòng "Tổng thanh toán" có số rồi mới chụp chữ
    // (FE chỉ hiện dòng này khi có giảm hạng hoặc khuyến mãi, nên chỉ chờ khi đã chọn mã)
    await expect(aside.getByText("Đang tính...")).toHaveCount(0, { timeout: 15_000 });
    await expect(aside).toContainText(/Tổng thanh toán[^\d]*[\d.]+\s*đ/, { timeout: 15_000 });
  }
  return {
    summary: await aside.innerText(),
    submit: async () => {
      const response = waitForPost(page, "/api/bookings/walk-in");
      await submit.click();
      const result = await response;
      return { response: result, data: (await envelope<BookingDetail & { id: string; bookingCode: string }>(result)).data ?? null };
    },
  };
}

// ===== Cửa sổ check-in =====

/** Chờ tới khi vào cửa sổ check-in (từ 15 phút trước giờ bắt đầu theo giờ VN), cộng 5 giây cho lệch đồng hồ máy chạy test / BE */
export async function waitForCheckInWindow(page: Page, date: string, start: string): Promise<void> {
  const opensAt = vnInstant(date, start).getTime() - 15 * 60_000 + 5_000;
  const wait = opensAt - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
}
