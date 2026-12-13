// Nhóm C — nghiệp vụ (plan F17 Mục 4; đặc tả E2E Mục 5): E2E-09 (thu phần còn lại), E2E-15 (trọn buổi chơi có giảm hạng, khuyến mãi,
// dịch vụ), E2E-16 (hủy theo mốc hoàn tiền), E2E-17 (hai khách tranh slot), E2E-18 (thanh toán hỏng rồi trả lại), E2E-19 (tiền về muộn sau
// khi đã hoàn), E2E-21 (bị từ chối online vẫn đặt tại quầy), E2E-22 (tại quầy cho khách thành viên), E2E-24 (giờ biên), E2E-25 (một ca làm);
// cuối nhóm kiểm dồn K-OUT (outcome COMPLETED chỉ có sau giờ kết thúc chơi) và K-SC6.
// Chạy BAN NGÀY trong giờ mở cửa của chi nhánh thử: các đơn chơi hôm nay đặt ở mốc 30 phút kế tiếp để check-in được (cửa sổ check-in
// từ 15 phút trước giờ bắt đầu), E2E-25 cần slot hôm nay cách lúc chạy ≥ 150 phút. Đơn thừa dọn bằng hủy (đặc tả Mục 4.6).
// Thứ tự của FE khác đặc tả ở một chỗ: FE và BE chỉ cho thêm dịch vụ khi khách đã check-in, nên E2E-09 / E2E-15 check-in trước rồi mới thêm dịch vụ.
import type { Locator, Page, Request } from "@playwright/test";
import { apiFor, BeApiError, cancelAsCustomer, cancelAsStaff, createOnlineBooking, rejectApproval, type BeApi, type OnlineBookingResult } from "../helpers/api";
import { expect, test } from "../helpers/actors";
import { courtTrack, fillBookingWizard, interceptVnPay, openTimeGrid, selectOnGrid, submitBooking, vnPayAmount } from "../helpers/booking-ui";
import { countDecisions, getBooking, getInvoice, getOutcomes, getPayments, getRefunds, query, shortenPaymentDeadline, type PaymentRow } from "../helpers/db";
import { closedSc6Window, expectOutcome, loadGroup } from "../helpers/group";
import { fullLoad, goTo } from "../helpers/nav";
import { runSc6 } from "../helpers/sc6";
import { created, historyCard, kDec, num, queueRow, slotOn, waitForPost, QUEUE_URL, type BookingDetail, type Slot } from "../helpers/scenario";
import {
  addService,
  bookingDrawer,
  cancelByStaff,
  checkIn,
  checkOut,
  closeAddService,
  confirmDialog,
  fillWalkIn,
  openRefundQueue,
  openStaffBooking,
  refundRow,
  remainingInDrawer,
  requestRefundConfirm,
  STAFF_BOOKINGS,
  submitRefundConfirm,
  summaryValue,
  waitForCheckInWindow,
} from "../helpers/staff";
import { expectedRate, moneyText, nextSlotStart, roundVnd, toHhmm, toMinutes, vnDate, vnd, vnInstant } from "../helpers/slots";
import { step } from "../helpers/step";
import { expectToast } from "../helpers/toasts";
import { payFake, sendIpn, signedResult } from "../helpers/vnpay";
import { loadRun } from "../setup/env";

const GROUP = "C";
/** Nhóm C đặt slot xa ở 22 ngày tới (nhóm A 20, nhóm B 21) để các nhóm không tranh sân */
const FAR_DAYS = 22;
const PROMO_CODE = "E2E-PCT";
const PROMO_CAP = 50_000;
const SILVER_DISCOUNT = 0.05;
const HIGH_VALUE_THRESHOLD = 2_000_000;
const SERVICE = { water: "Nước suối", shuttle: "Ống cầu lông" } as const;
/** Kịch bản có chờ cửa sổ check-in (tối đa 15 phút) */
const CHECK_IN_TIMEOUT = 30 * 60_000;
/** Giờ mở cửa của chi nhánh thử (seed: 06:00–22:00) */
const OPEN_MINUTES = 6 * 60;

/** Chi tiết đơn có thêm các trường tiền mà nhóm C đối chiếu */
interface MoneyDetail extends BookingDetail {
  paymentStatus: string;
  refundAmount: number | null;
  pendingRefundAmount: number | null;
}

interface Summary {
  todayBookings: number;
  activeBookings: number;
  completedBookings: number;
  cancelledBookings: number;
  todayRevenue: number;
  pendingRefunds: number;
}

function farA(index: number, start: string, end: string): Slot {
  return slotOn("A", "standard", [index], start, end, vnDate(FAR_DAYS));
}

/**
 * Slot hôm nay ở chi nhánh thử A, bắt đầu ở mốc 30 phút đầu tiên cách bây giờ ít nhất `lead` phút, dài `minutes` phút, kết thúc trước 22:00.
 * Quá muộn trong ngày thì báo lỗi rõ ràng (nhóm C phải chạy ban ngày).
 */
function todayA(kind: "standard" | "vip", indexes: number[], minutes: number, lead = 3): Slot {
  const start = todayStart(lead, toHhmm(22 * 60 - minutes));
  if (!start) throw new Error(`E2E: không còn slot ${minutes} phút hôm nay cách bây giờ ≥ ${lead} phút trước 22:00 — nhóm C phải chạy ban ngày`);
  return slotOn("A", kind, indexes, start, toHhmm(toMinutes(start) + minutes), vnDate(0));
}

/** Mốc bắt đầu hôm nay như `nextSlotStart` nhưng không sớm hơn giờ mở cửa của chi nhánh thử (06:00) */
function todayStart(lead: number, latestStart = "21:30"): string | null {
  const start = nextSlotStart(lead, latestStart);
  if (!start) return null;
  return toMinutes(start) < OPEN_MINUTES ? toHhmm(OPEN_MINUTES) : start;
}

/** Số tiền đầu tiên sau nhãn `label` trong khối chữ (dạng "1.234.000 đ", có thể có dấu trừ; bỏ qua phần ngoặc ngay sau nhãn như "(50%)").
 *  Không phân biệt hoa thường: `innerText` trả chữ đã qua CSS `uppercase` (nhãn "Tổng thanh toán" của đặt tại quầy đọc ra "TỔNG THANH TOÁN") */
function findAmount(text: string, label: string): number | null {
  const match = new RegExp(`${label}(?:\\s*\\([^)]*\\))?[^\\d-]*-?\\s*([\\d.]+)\\s*[đ₫]`, "i").exec(text);
  return match ? Number(match[1].replace(/\./g, "")) : null;
}

function amountAfter(text: string, label: string): number {
  const amount = findAmount(text, label);
  if (amount === null) throw new Error(`E2E: không thấy số tiền sau "${label}"`);
  return amount;
}

/** Chờ khối `box` hiện đúng số tiền `expected` sau nhãn `label` (modal chi tiết tải dữ liệu bất đồng bộ) */
async function expectAmount(box: Locator, label: string, expected: number): Promise<void> {
  await expect.poll(async () => findAmount(await box.innerText(), label), { message: label, timeout: 15_000 }).toBe(expected);
}

async function successTotal(bookingId: string): Promise<number> {
  return (await getPayments(bookingId)).filter((p) => p.status === "SUCCESS").reduce((sum, p) => sum + Number(p.amount), 0);
}

/** Tổng tiền dịch vụ của đơn trong DB (đơn giá × số lượng) */
async function serviceTotal(bookingId: string): Promise<number> {
  const rows = await query<{ total: string | null }>(`select sum(unit_price * quantity) as total from booking_services where booking_id = $1`, [bookingId]);
  return Number(rows[0].total ?? 0);
}

/** Đơn online của khách đã trả cọc (đặt qua API như E2E-01 bước 1–6, thanh toán giả) */
async function paidBooking(api: BeApi, slot: Slot): Promise<OnlineBookingResult> {
  const data = await createOnlineBooking(api, slot.date, slot.api);
  expect(data.status, `đơn ${slot.date} ${slot.start} được TADSS duyệt tự động`).toBe("PENDING");
  expect((await payFake(data.bookingId, "00")).rspCode).toBe("00");
  expect((await getBooking(data.bookingId)).status).toBe("PAID_ONLINE");
  return data;
}

async function staffSummary(api: BeApi): Promise<Summary> {
  return api.get<Summary>(`/api/bookings/dashboard-summary?branchId=${loadRun().branches.A.id}`);
}

/** Số trên badge của mục "Duyệt cọc" ở menu Quản lý (không có badge = 0) */
async function badgeCount(page: Page): Promise<number> {
  const text = (await page.locator(`a[href="${QUEUE_URL.manager}"]`).first().innerText()).trim();
  const match = /(\d+)\+?$/.exec(text);
  return match ? Number(match[1]) : 0;
}

/** Khách mở hộp hủy của đơn trong Lịch sử; trả chữ của phần "Thông tin hoàn tiền" (chưa bấm hủy) */
async function openCancelDialog(page: Page, bookingCode: string): Promise<string> {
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

async function confirmCustomerCancel(page: Page, bookingId: string): Promise<void> {
  const response = waitForPost(page, `/api/me/bookings/${bookingId}/cancel`);
  await page.getByRole("dialog", { name: "Xác nhận hủy đặt sân" }).getByRole("button", { name: "Xác nhận hủy" }).click();
  expect((await response).ok()).toBe(true);
  await expect(page.getByRole("dialog", { name: "Xác nhận hủy đặt sân" })).toBeHidden({ timeout: 15_000 });
}

// ===== E2E-09 =====

test("E2E-09 — Nhân viên thu phần còn lại: check-in, thêm dịch vụ, check-out thu đúng số, hóa đơn đã thanh toán", async ({ actor }) => {
  test.setTimeout(CHECK_IN_TIMEOUT);
  loadGroup(GROUP);
  const slot = todayA("standard", [0], 30);
  const rate = expectedRate("STANDARD", slot.date, slot.start);
  const customer = await actor("CUS-STD");
  const customerApi = apiFor(customer.context());
  const staff = await actor("STAFF-A1");
  const staffApi = apiFor(staff.context());

  const booking = await step(staff, `Chuẩn bị: khách đặt hôm nay ${slot.start}–${slot.end} ở sân thường và trả cọc (như E2E-01 bước 1–6)`, async () => {
    const data = await paidBooking(customerApi, slot);
    expect(data.depositRate).toBe(rate);
    expect(data.depositAmount).toBe(roundVnd(data.finalTotal * rate));
    return data;
  }, { screenshot: false });
  const deposit = booking.depositAmount ?? 0;

  await step(staff, "Bước 1: nhân viên mở chi tiết đơn ⇒ Đã cọc D, Còn phải thu khi check-out R = F − D; API: đã thanh toán một phần", async () => {
    const detail = await staffApi.get<MoneyDetail>(`/api/bookings/details/${booking.bookingId}`);
    expect(detail).toMatchObject({ depositAmount: deposit, remainingAmount: booking.finalTotal - deposit, paymentStatus: "PARTIALLY_PAID" });
    const drawer = await openStaffBooking(staff, booking.bookingId, booking.bookingCode);
    await expect(drawer.locator("div.flex.justify-between", { hasText: "Đã cọc" }).first()).toContainText(moneyText(deposit));
    expect(await remainingInDrawer(staff)).toMatch(moneyText(booking.finalTotal - deposit));
  });

  await step(staff, `Bước 3 (FE chỉ cho thêm dịch vụ khi khách đã đến, nên check-in trước): tới cửa sổ check-in (${slot.start} − 15 phút), bấm Xác nhận đến ⇒ đơn đang chơi`, async () => {
    await waitForCheckInWindow(staff, slot.date, slot.start);
    await checkIn(staff, booking.bookingId);
    const row = await getBooking(booking.bookingId);
    expect(row.status).toBe("IN_PROGRESS");
  });

  const total = await step(staff, "Bước 2: nhân viên thêm 2 Nước suối ⇒ phần còn lại = F + S − D (tính trên tổng mới), tiền cọc không đổi", async () => {
    await addService(staff, booking.bookingId, SERVICE.water, 2);
    await closeAddService(staff);
    const services = await serviceTotal(booking.bookingId);
    expect(services).toBeGreaterThan(0);
    const invoice = await getInvoice(booking.bookingId);
    const newTotal = Number(invoice.final_total);
    expect(newTotal).toBe(booking.finalTotal + services);
    expect(num(invoice.deposit_amount)).toBe(deposit);
    const detail = await staffApi.get<MoneyDetail>(`/api/bookings/details/${booking.bookingId}`);
    expect(detail.depositAmount).toBe(deposit);
    expect(detail.remainingAmount).toBe(newTotal - deposit);
    await expect.poll(() => remainingInDrawer(staff), { timeout: 15_000 }).toMatch(moneyText(newTotal - deposit));
    return newTotal;
  });

  await step(staff, "Bước 4: số cần thu ở ngăn chi tiết = phần còn lại hiện tại; bấm Rời sân, xác nhận ⇒ check-out thành công", async () => {
    expect(await remainingInDrawer(staff)).toMatch(moneyText(total - deposit));
    test.info().annotations.push({
      type: "ghi chú FE",
      description: "Hộp xác nhận check-out chỉ hỏi \"khách đã chơi xong?\", không hiện số cần thu; số cần thu đọc ở dòng \"Còn phải thu khi check-out\" của ngăn chi tiết ngay trước khi bấm",
    });
    await checkOut(staff, booking.bookingId);
  });

  await step(staff, "Bước 5: DB — đơn hoàn tất, hóa đơn đã thanh toán, đã thu (VNPay + tiền mặt) = tổng hiện tại, tiền mặt = phần còn lại", async () => {
    const row = await getBooking(booking.bookingId);
    expect(row.status).toBe("COMPLETED");
    expect((await getInvoice(booking.bookingId)).payment_status).toBe("PAID");
    const payments = await getPayments(booking.bookingId);
    expect(await successTotal(booking.bookingId)).toBe(total);
    expect(payments.filter((p) => p.method === "CASH" && p.status === "SUCCESS").map((p) => Number(p.amount))).toEqual([total - deposit]);
    expectOutcome(GROUP, { scenario: "E2E-09", bookingCode: booking.bookingCode, decisionId: row.tadss_decision_id ?? "", outcome: "COMPLETED" });
  });
});

// ===== E2E-15 =====

test("E2E-15 — Trọn một buổi chơi có giảm hạng, khuyến mãi và dịch vụ: mọi số tiền khớp nhau và khớp sổ của BE", async ({ actor }) => {
  test.setTimeout(CHECK_IN_TIMEOUT);
  loadGroup(GROUP);
  const slot = todayA("standard", [1, 2], 30);
  const rate = expectedRate("SILVER", slot.date, slot.start);
  const customer = await actor("CUS-SLV");
  await fullLoad(customer, "/");
  const customerApi = apiFor(customer.context());
  const pointsBefore = (await customerApi.get<{ totalPoints: number }>("/api/loyalty/me")).totalPoints;
  let lastPrice: { totalFee: number } | null = null;
  customer.on("response", async (r) => {
    if (r.url().includes("/api/prices/calculate") && r.status() === 200) {
      const body = (await r.json().catch(() => null)) as { data?: { totalFee: number } } | null;
      if (body?.data) lastPrice = body.data;
    }
  });

  const shown = await step(customer, `Bước 1: khách hạng Bạc chọn 2 sân hôm nay ${slot.start}–${slot.end}, chọn ${PROMO_CODE} ⇒ màn xác nhận có tiền sân, giảm hạng, khuyến mãi (≤ trần), tổng`, async () => {
    await fillBookingWizard(customer, slot.ui);
    await customer.getByRole("button", { name: new RegExp(PROMO_CODE) }).click({ timeout: 15_000 });
    await expect(customer.getByText(/Tiết kiệm [\d.]+\s*đ/)).toBeVisible();
    await expect(customer.getByText("Giảm giá khuyến mãi")).toBeVisible();
    const text = await customer.locator("main").innerText();
    const values = {
      court: amountAfter(text, "Tiền sân"),
      loyalty: amountAfter(text, "Giảm giá hạng thành viên"),
      promotion: amountAfter(text, "Giảm giá khuyến mãi"),
      total: amountAfter(text, "Tổng tiền đơn"),
    };
    expect(lastPrice, "FE đã gọi API tính giá").not.toBeNull();
    expect(values.court, "tiền sân = POST /api/prices/calculate").toBe(lastPrice?.totalFee);
    expect(values.loyalty, "giảm hạng Bạc 5 %").toBe(roundVnd(values.court * SILVER_DISCOUNT));
    expect(values.promotion).toBeGreaterThan(0);
    expect(values.promotion, "khuyến mãi không vượt trần").toBeLessThanOrEqual(PROMO_CAP);
    expect(values.total).toBe(values.court - values.loyalty - values.promotion);
    return values;
  });

  const booking = await step(customer, "Bước 2: gửi đặt sân ⇒ tổng của BE = tổng ở bước 1 (không lệch 1 đ), chờ thanh toán, cọc theo quyết định TADSS", async () => {
    const data = created(await submitBooking(customer));
    expect(data.finalTotal).toBe(shown.total);
    expect(data.status).toBe("PENDING");
    expect(data.depositRate).toBe(rate);
    expect(data.depositAmount).toBe(roundVnd(shown.total * rate));
    const invoice = await getInvoice(data.bookingId);
    expect([Number(invoice.court_fee), Number(invoice.loyalty_discount_amount), Number(invoice.promotion_discount_amount), Number(invoice.final_total)]).toEqual([
      shown.court,
      shown.loyalty,
      shown.promotion,
      shown.total,
    ]);
    await customer.waitForURL(/\/bookings\/result/);
    return data;
  });
  const deposit = booking.depositAmount ?? 0;

  await step(customer, "Bước 3: thanh toán giả thành công ⇒ đơn đã trả cọc, hóa đơn trả một phần; trang đơn hiện D và phần còn lại F − D", async () => {
    const paymentUrl = await interceptVnPay(customer);
    await customer.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    expect(vnPayAmount(paymentUrl() ?? "")).toBe(deposit);
    await payFake(booking.bookingId, "00", customer);
    await expect(customer.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    expect((await getBooking(booking.bookingId)).status).toBe("PAID_ONLINE");
    expect((await getInvoice(booking.bookingId)).payment_status).toBe("PARTIALLY_PAID");
    await fullLoad(customer, `/bookings/result?bookingId=${booking.bookingId}`);
    await expect(customer.getByText(`Tiền cọc (${Math.round(rate * 100)}%)`).first()).toBeVisible({ timeout: 30_000 });
    await expect(customer.getByText(moneyText(deposit)).first()).toBeVisible();
    await expect(customer.getByText(moneyText(booking.finalTotal - deposit)).first()).toBeVisible();
  });

  const staff = await actor("STAFF-A1");
  const staffApi = apiFor(staff.context());
  await step(staff, `Bước 6a (FE chỉ cho thêm dịch vụ khi khách đã đến): tới cửa sổ check-in, nhân viên bấm Xác nhận đến`, async () => {
    await openStaffBooking(staff, booking.bookingId, booking.bookingCode);
    await waitForCheckInWindow(staff, slot.date, slot.start);
    await checkIn(staff, booking.bookingId);
    expect((await getBooking(booking.bookingId)).status).toBe("IN_PROGRESS");
  });

  const total = await step(staff, "Bước 4: nhân viên thêm 2 Nước suối + 1 Ống cầu lông ⇒ phần còn lại = F + S1·q1 + S2·q2 − D, cọc không đổi", async () => {
    await addService(staff, booking.bookingId, SERVICE.water, 2);
    await addService(staff, booking.bookingId, SERVICE.shuttle, 1);
    await closeAddService(staff);
    const services = await serviceTotal(booking.bookingId);
    const newTotal = booking.finalTotal + services;
    expect(Number((await getInvoice(booking.bookingId)).final_total)).toBe(newTotal);
    const detail = await staffApi.get<MoneyDetail>(`/api/bookings/details/${booking.bookingId}`);
    expect(detail).toMatchObject({ depositAmount: deposit, remainingAmount: newTotal - deposit });
    await expect.poll(() => remainingInDrawer(staff), { timeout: 15_000 }).toMatch(moneyText(newTotal - deposit));
    return newTotal;
  });

  await step(customer, "Bước 5: khách mở chi tiết đơn ⇒ cùng tổng, cùng cọc, cùng phần còn lại như màn nhân viên", async () => {
    const detail = await customerApi.get<MoneyDetail>(`/api/me/bookings/${booking.bookingId}`);
    expect(detail).toMatchObject({ finalTotal: total, depositAmount: deposit, remainingAmount: total - deposit });
    await goTo(customer, "/bookings");
    await historyCard(customer, booking.bookingCode).getByRole("button", { name: "Xem chi tiết" }).click();
    const modal = customer.getByRole("dialog", { name: "Chi tiết đặt sân" });
    await expect(modal).toBeVisible({ timeout: 15_000 });
    await expectAmount(modal, "Tổng cộng", total);
    await expectAmount(modal, "Tiền cọc đã trả", deposit);
    await expectAmount(modal, "Còn lại thu tại quầy", total - deposit);
    await customer.keyboard.press("Escape");
  }, { pages: [customer, staff], labels: ["Khách", "Nhân viên"] });

  await step(staff, "Bước 6b: số cần thu = phần còn lại; nhân viên bấm Rời sân ⇒ đơn hoàn tất, hóa đơn đã thanh toán", async () => {
    await staff.bringToFront();
    expect(await remainingInDrawer(staff)).toMatch(moneyText(total - deposit));
    await checkOut(staff, booking.bookingId);
    expect((await getBooking(booking.bookingId)).status).toBe("COMPLETED");
    expect((await getInvoice(booking.bookingId)).payment_status).toBe("PAID");
  });

  await step(staff, "Bước 7: DB — tổng thu (VNPay + tiền mặt) = tổng hóa đơn cuối; không có khoản hoàn", async () => {
    expect(await successTotal(booking.bookingId)).toBe(total);
    expect(await getRefunds(booking.bookingId)).toEqual([]);
  }, { screenshot: false });

  await step(customer, "Bước 8: điểm thưởng của khách tăng đúng floor(tiền sân / 1000)", async () => {
    const after = (await customerApi.get<{ totalPoints: number }>("/api/loyalty/me")).totalPoints;
    expect(after - pointsBefore).toBe(Math.floor(shown.court / 1000));
    const row = await getBooking(booking.bookingId);
    expectOutcome(GROUP, { scenario: "E2E-15", bookingCode: booking.bookingCode, decisionId: row.tadss_decision_id ?? "", outcome: "COMPLETED" });
  }, { screenshot: false });
});

// ===== E2E-22 =====

test("E2E-22 — Đặt tại quầy cho khách thành viên, có khuyến mãi, trả sau: giá khớp BE, thu đủ khi check-out", async ({ actor }) => {
  test.setTimeout(CHECK_IN_TIMEOUT);
  loadGroup(GROUP);
  const run = loadRun();
  const slot = todayA("standard", [4], 30);
  const staff = await actor("STAFF-A1");
  await fullLoad(staff, STAFF_BOOKINGS);
  const customer = await actor("CUS-SLV");

  await step(staff, "Chuẩn bị: khách hạng Bạc đã từng đặt ở chi nhánh A (nhân viên chỉ tìm được khách đã có đơn ở chi nhánh của mình)", async () => {
    const rows = await query<{ n: string }>(`select count(*) n from bookings where customer_id = $1 and branch_id = $2`, [run.users["CUS-SLV"].id, run.branches.A.id]);
    if (Number(rows[0].n) > 0) return;
    const api = apiFor(customer.context());
    const history = farA(4, "20:00", "21:00");
    const data = await createOnlineBooking(api, history.date, history.api);
    await cancelAsCustomer(api, data.bookingId);
  }, { screenshot: false });

  const form = await step(staff, `Bước 1: nhân viên chọn khách hạng Bạc, sân 5 hôm nay ${slot.start}–${slot.end}, ${PROMO_CODE}, trả sau ⇒ giảm hạng, khuyến mãi, tổng thanh toán`, async () => {
    const walkIn = await fillWalkIn(staff, slot, { customerName: run.users["CUS-SLV"].fullName, promotionCode: PROMO_CODE });
    // Cột "Thanh toán": "Tạm tính / 1 slot · 1 sân đã chọn / 90.000 đ", khuyến mãi đọc ở "Tiết kiệm 8.550 đ" của khung chọn mã
    const values = {
      court: amountAfter(walkIn.summary, "sân đã chọn"),
      loyalty: amountAfter(walkIn.summary, "Ưu đãi hạng thành viên \\(5%\\)"),
      promotion: amountAfter(walkIn.summary, "Tiết kiệm"),
      total: amountAfter(walkIn.summary, "Tổng thanh toán"),
    };
    expect(values.loyalty).toBe(roundVnd(values.court * SILVER_DISCOUNT));
    expect(values.promotion).toBeLessThanOrEqual(PROMO_CAP);
    expect(values.total).toBe(values.court - values.loyalty - values.promotion);
    return { walkIn, values };
  });

  const booking = await step(staff, "Bước 2: tạo đơn ⇒ tổng của BE = tổng ở bước 1, đơn đã xác nhận, hóa đơn chưa thu; K-NODEC", async () => {
    const { response, data } = await form.walkIn.submit();
    expect(response.ok(), `HTTP ${response.status()}`).toBe(true);
    expect(data).toMatchObject({ status: "CONFIRMED", source: "WALK_IN", finalTotal: form.values.total, depositSource: null });
    await expectToast(staff, "Tạo đơn đặt sân tại quầy thành công");
    const id = data?.id ?? "";
    expect((await getInvoice(id)).payment_status).toBe("UNPAID");
    expect(await countDecisions(id), "K-NODEC").toBe(0);
    return { id, code: data?.bookingCode ?? "" };
  });

  await step(staff, "Bước 3: tới cửa sổ check-in: Xác nhận đến, rồi Rời sân ⇒ thu đúng tổng, hóa đơn đã thanh toán, đơn hoàn tất", async () => {
    await openStaffBooking(staff, booking.id, booking.code);
    await expect(bookingDrawer(staff).locator("div.flex.justify-between", { hasText: "Tổng tiền" }).last()).toContainText(moneyText(form.values.total));
    await waitForCheckInWindow(staff, slot.date, slot.start);
    await checkIn(staff, booking.id);
    await checkOut(staff, booking.id);
    expect((await getBooking(booking.id)).status).toBe("COMPLETED");
    expect((await getInvoice(booking.id)).payment_status).toBe("PAID");
    const payments = await getPayments(booking.id);
    expect(payments.filter((p) => p.status === "SUCCESS").map((p) => [p.method, Number(p.amount)])).toEqual([["CASH", form.values.total]]);
  });

  await step(customer, "Bước 4: khách mở Lịch sử ⇒ thấy đơn tại quầy, cùng tổng tiền", async () => {
    await fullLoad(customer, "/bookings");
    const card = historyCard(customer, booking.code);
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText(moneyText(form.values.total));
  });
});

// ===== E2E-16 =====

test("E2E-16 — Hủy theo từng mốc chính sách: số hoàn khách thấy trước, số BE ghi và số nhân viên xác nhận là một", async ({ actor }) => {
  test.setTimeout(15 * 60_000);
  loadGroup(GROUP);
  // Đơn "2–24 giờ" đặt hôm nay ở mốc cách lúc chạy ≥ 3 giờ (vẫn ≥ 2 giờ lúc hủy vài phút sau)
  const midStart = todayStart(180, "21:00");
  test.skip(!midStart, "Cần slot hôm nay cách lúc chạy ≥ 3 giờ: chạy trước khoảng 18:00");
  // Khách riêng: ba đơn đã trả cọc rồi hủy ở mốc 50 % và 0 % thành hai lần hủy muộn (BE đếm "đã trả, hoàn < 100 %"), làm khách bị
  // RiskAdjusted nâng cọc; dùng CUS-STD thì mọi kịch bản sau trong lượt tính cọc sai (plan 6D-C Mục 11.3, T16)
  const customer = await actor("CUS-REFUND");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const slots = [
    { label: "hơn 24 giờ", slot: farA(3, "18:00", "19:00"), percent: 100 },
    { label: "từ 2 tới 24 giờ", slot: slotOn("A", "standard", [3], midStart ?? "", toHhmm(toMinutes(midStart ?? "00:00") + 30), vnDate(0)), percent: 50 },
    { label: "dưới 2 giờ", slot: todayA("standard", [3], 30), percent: 0 },
  ];

  const bookings = await step(customer, "Chuẩn bị: khách có ba đơn đã trả cọc, giờ bắt đầu cách lúc hủy hơn 24 giờ, 2–24 giờ, dưới 2 giờ", async () => {
    const list = [];
    for (const item of slots) list.push({ ...item, booking: await paidBooking(api, item.slot) });
    return list;
  }, { screenshot: false });

  for (const [index, item] of bookings.entries()) {
    const deposit = item.booking.depositAmount ?? 0;
    const refund = roundVnd((deposit * item.percent) / 100);
    await step(customer, `Bước 1–2 (đơn ${index + 1}, ${item.label}): hộp hủy hiện hoàn ${item.percent} % = ${vnd(refund)} đ; xác nhận hủy ⇒ BE ghi đúng số đó`, async () => {
      const info = await openCancelDialog(customer, item.booking.bookingCode);
      if (refund > 0) {
        expect(info).toContain(`${item.percent}%`);
        expect(amountAfter(info, "Số tiền hoàn lại")).toBe(refund);
        expect(info).toContain("tiền mặt tại chi nhánh đặt sân");
      } else {
        expect(info).toContain("Không được hoàn tiền theo chính sách hủy");
      }
      await confirmCustomerCancel(customer, item.booking.bookingId);
      const row = await getBooking(item.booking.bookingId);
      const refunds = await getRefunds(item.booking.bookingId);
      if (refund > 0) {
        expect(row.status).toBe("CANCELLED_PENDING_REFUND");
        expect(refunds.map((r) => [Number(r.amount), r.status])).toEqual([[refund, "PENDING"]]);
      } else {
        expect(row.status).toBe("CANCELLED");
        expect(refunds.filter((r) => r.status === "PENDING" && Number(r.amount) > 0), "không vào hàng chờ hoàn").toEqual([]);
      }
      expect(num(row.cancel_refund_percent)).toBe(item.percent);
    });
  }

  const staff = await actor("STAFF-A1");
  await step(staff, "Bước 3: nhân viên mở Chờ hoàn tiền ⇒ chỉ có hai đơn đầu, Cần hoàn = số ở bước 1", async () => {
    await fullLoad(staff, STAFF_BOOKINGS);
    const queue = await openRefundQueue(staff);
    for (const item of bookings) {
      const refund = roundVnd(((item.booking.depositAmount ?? 0) * item.percent) / 100);
      if (refund > 0) await expect(refundRow(queue, item.booking.bookingCode)).toContainText(new RegExp(`Cần hoàn:\\s*${moneyText(refund).source}`));
      else await expect(refundRow(queue, item.booking.bookingCode)).toHaveCount(0);
    }
  });

  for (const item of bookings.filter((b) => b.percent > 0)) {
    const refund = roundVnd(((item.booking.depositAmount ?? 0) * item.percent) / 100);
    await step(staff, `Bước 4 (${item.label}): hộp xác nhận ghi đúng ${vnd(refund)} đ; xác nhận ⇒ đơn rời hàng chờ, đã hoàn; khách thấy Đã hoàn đúng số`, async () => {
      const queue = staff.locator("div.fixed.right-0", { has: staff.getByText("Chờ hoàn tiền", { exact: true }) });
      const dialog = await requestRefundConfirm(staff, queue, item.booking.bookingCode);
      await expect(dialog).toContainText(`Xác nhận đã hoàn ${vnd(refund)}`);
      await submitRefundConfirm(staff, dialog, item.booking.bookingId);
      await expect(refundRow(queue, item.booking.bookingCode)).toHaveCount(0, { timeout: 15_000 });
      expect((await getBooking(item.booking.bookingId)).status).toBe("CANCELLED_REFUNDED");
      const detail = await api.get<MoneyDetail>(`/api/me/bookings/${item.booking.bookingId}`);
      expect(detail.refundAmount).toBe(refund);
    });
  }

  await step(customer, "Bước 4: khách mở chi tiết đơn đã hoàn ⇒ dòng Đã hoàn đúng số", async () => {
    const first = bookings[0];
    await goTo(customer, "/bookings");
    await historyCard(customer, first.booking.bookingCode).getByRole("button", { name: "Xem chi tiết" }).click();
    const modal = customer.getByRole("dialog", { name: "Chi tiết đặt sân" });
    await expect(modal).toBeVisible({ timeout: 15_000 });
    await expectAmount(modal, "Đã hoàn", first.booking.depositAmount ?? 0);
    await customer.keyboard.press("Escape");
  });

  await step(customer, "Bước 5: tổng khoản hoàn = tổng số ở bước 1", async () => {
    let expected = 0;
    let actual = 0;
    for (const item of bookings) {
      expected += roundVnd(((item.booking.depositAmount ?? 0) * item.percent) / 100);
      actual += (await getRefunds(item.booking.bookingId)).reduce((sum, r) => sum + Number(r.amount), 0);
    }
    expect(actual).toBe(expected);
  }, { screenshot: false });
});

// ===== E2E-17 =====

test("E2E-17 — Hai khách tranh một khung giờ: chỉ một đơn giữ slot, chỗ hết hạn được nhả, lưới giờ cập nhật realtime", async ({ actor }) => {
  test.setTimeout(10 * 60_000);
  loadGroup(GROUP);
  const slot = farA(0, "18:00", "19:00");
  const std = await actor("CUS-STD");
  const stdApi = apiFor(std.context());
  const raceApi = apiFor((await actor("CUS-RACE")).context());
  await fullLoad(std, "/");
  // Ô bị giữ / đã đặt trên lưới giờ: khối phủ có `left` = vị trí khối 30 phút của 18:00 (FE `CourtTrack`)
  const startIdx = (toMinutes(slot.start) - 6 * 60) / 30;
  const blocked = courtTrack(std, slot.ui.courtNames[0]).locator(`div.pointer-events-none.absolute.inset-y-1[style*="left: ${(startIdx / 32) * 100}%"]`);
  let loads = 0;

  await step(std, "Chuẩn bị: khách thứ nhất mở lưới giờ sân 1, ngày đặt, khung 18:00 đang trống", async () => {
    await openTimeGrid(std, slot.ui);
    await expect(courtTrack(std, slot.ui.courtNames[0])).toBeVisible();
    await expect(blocked).toHaveCount(0);
    std.on("load", () => loads++);
  });

  const race = await step(std, "Bước 1: khách thứ hai đặt 18:00–19:00, không trả cọc ⇒ đơn chờ thanh toán; lưới của khách thứ nhất tự đổi sang đang giữ (không tải lại)", async () => {
    const data = await createOnlineBooking(raceApi, slot.date, slot.api);
    expect(data.status).toBe("PENDING");
    await expect(blocked).toHaveCount(1, { timeout: 30_000 });
    expect(loads, "trang không tải lại").toBe(0);
    return data;
  });

  await step(std, "Bước 2: khách thứ nhất gửi thẳng API đặt slot đó ⇒ bị chặn vì slot đã được giữ, không tạo đơn", async () => {
    const before = await query<{ n: string }>(`select count(*) n from bookings where customer_id = $1`, [loadRun().users["CUS-STD"].id]);
    const error = await createOnlineBooking(stdApi, slot.date, slot.api).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(BeApiError);
    expect(["SLOT_UNAVAILABLE", "SLOT_UNAVAILABLE_NOTIFY_REGISTERED"]).toContain((error as BeApiError).code);
    const after = await query<{ n: string }>(`select count(*) n from bookings where customer_id = $1`, [loadRun().users["CUS-STD"].id]);
    expect(after[0].n).toBe(before[0].n);
  }, { screenshot: false });

  await step(std, "Bước 3: rút hạn thanh toán đơn của khách thứ hai, chờ job ⇒ đơn hủy do hết hạn; lưới của khách thứ nhất tự trả 18:00 về trống", async () => {
    await shortenPaymentDeadline(race.bookingId, 30);
    await expect.poll(async () => (await getBooking(race.bookingId)).status, { timeout: 150_000, intervals: [5_000] }).toBe("CANCELLED");
    const row = await getBooking(race.bookingId);
    expect(row.cancel_reason).toBe("PAYMENT_EXPIRED");
    expect(row.cancel_source).toBe("SYSTEM");
    await expect(blocked).toHaveCount(0, { timeout: 30_000 });
    expect(loads, "trang không tải lại").toBe(0);
  });

  await step(std, "Bước 4: khách thứ nhất chọn 18:00–19:00 trên lưới và đặt ⇒ đơn mới chờ thanh toán; dọn: khách tự hủy", async () => {
    await selectOnGrid(std, slot.ui);
    const data = created(await submitBooking(std));
    expect(data.status).toBe("PENDING");
    await cancelAsCustomer(stdApi, data.bookingId);
    expect((await getBooking(data.bookingId)).status).toBe("CANCELLED");
  });

  await step(std, "Bước 5: DB — slot chưa từng có hai đơn cùng giữ: khi đơn mới tạo, đơn hết hạn đã nhả dòng sân", async () => {
    const rows = await query<{ is_active: boolean }>(`select is_active from booking_courts where booking_id = $1`, [race.bookingId]);
    expect(rows.every((r) => !r.is_active)).toBe(true);
  }, { screenshot: false });
});

// ===== E2E-18 =====

test("E2E-18 — Thanh toán hỏng rồi thanh toán lại: link mới, hạn giữ chỗ đúng, link cũ không tạo thêm khoản thu", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = farA(1, "18:00", "19:00");
  const customer = await actor("CUS-STD");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());

  const booking = await step(customer, "Chuẩn bị: khách vừa đặt một đơn chờ thanh toán (qua API), mở trang đơn", async () => {
    const data = await createOnlineBooking(api, slot.date, slot.api);
    expect(data.status).toBe("PENDING");
    await fullLoad(customer, `/bookings/result?bookingId=${data.bookingId}`);
    await expect(customer.getByRole("button", { name: "Thanh toán cọc ngay" })).toBeVisible({ timeout: 30_000 });
    return data;
  }, { screenshot: false });
  const link1 = await step(customer, "Bước 1: bấm Thanh toán cọc ngay; VNPay báo khách hủy (mã 24) ⇒ trang Bạn đã hủy giao dịch, đơn vẫn chờ, hạn rút về min(hạn, bây giờ + 5 phút)", async () => {
    const paymentUrl = await interceptVnPay(customer);
    await customer.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    const url = paymentUrl() ?? "";
    // Đơn đặt qua API nên FE không có link lưu sẵn: nút gọi retry-payment, hạn có thể kéo dài (P6-02) ⇒ lấy hạn lúc cấp link 1
    const linkDeadline = (await getInvoice(booking.bookingId)).expires_at?.getTime() ?? 0;
    // BE lấy "bây giờ" lúc nhận IPN, nằm giữa lúc bắt đầu và lúc xong payFake (gồm cả chuyển trang về FE); DB lưu tới giây
    const ipnFrom = Date.now();
    await payFake(booking.bookingId, "24", customer);
    const ipnTo = Date.now();
    await expect(customer.getByRole("heading", { name: "Bạn đã hủy giao dịch" })).toBeVisible();
    expect((await getBooking(booking.bookingId)).status).toBe("PENDING");
    const expires = (await getInvoice(booking.bookingId)).expires_at?.getTime() ?? 0;
    expect(expires).toBeLessThanOrEqual(Math.min(linkDeadline, ipnTo + 5 * 60_000) + 2_000);
    expect(expires).toBeGreaterThanOrEqual(Math.min(linkDeadline, ipnFrom + 5 * 60_000) - 2_000);
    return { url, deadline: linkDeadline };
  });

  const link2 = await step(customer, "Bước 2: bấm Thanh toán lại ⇒ link mới (mã giao dịch khác lần 1), hạn = min(hạn tuyệt đối, max(hạn, bây giờ + 10 phút))", async () => {
    const before = await getInvoice(booking.bookingId);
    const paymentUrl = await interceptVnPay(customer);
    const retry = waitForPost(customer, `/api/me/bookings/${booking.bookingId}/retry-payment`);
    const retryAt = Date.now();
    await customer.getByRole("button", { name: "Thanh toán lại" }).click();
    expect((await retry).status()).toBe(200);
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    const url = paymentUrl() ?? "";
    expect(new URL(url).searchParams.get("vnp_TxnRef")).not.toBe(new URL(link1.url).searchParams.get("vnp_TxnRef"));
    const after = await getInvoice(booking.bookingId);
    const hold = after.hold_deadline?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const expected = Math.min(hold, Math.max(before.expires_at?.getTime() ?? 0, retryAt + 10 * 60_000));
    expect(Math.abs((after.expires_at?.getTime() ?? 0) - expected), "hạn mới theo P6-02").toBeLessThan(10_000);
    return url;
  });

  await step(customer, "Bước 3: thanh toán giả thành công cho link lần 2 ⇒ đơn đã trả cọc, đúng một giao dịch thành công, giao dịch lần 1 thất bại", async () => {
    await payFake(booking.bookingId, "00", customer);
    await expect(customer.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    expect((await getBooking(booking.bookingId)).status).toBe("PAID_ONLINE");
    const payments = await getPayments(booking.bookingId);
    const byRef = new Map(payments.map((p) => [p.transaction_ref, p.status]));
    expect(byRef.get(new URL(link1.url).searchParams.get("vnp_TxnRef"))).toBe("FAILED");
    expect(byRef.get(new URL(link2).searchParams.get("vnp_TxnRef"))).toBe("SUCCESS");
    expect(payments.filter((p) => p.status === "SUCCESS")).toHaveLength(1);
  });

  await step(customer, "Bước 4: link lần 1 hết hạn trước hạn giữ chỗ lúc cấp link ít nhất 2 phút (P6-27); không gửi IPN cho link lần 1", async () => {
    const expire = new URL(link1.url).searchParams.get("vnp_ExpireDate") ?? "";
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(expire);
    expect(m, "vnp_ExpireDate dạng yyyyMMddHHmmss").not.toBeNull();
    const [, y, mo, d, h, mi, s] = m ?? [];
    const expireAt = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}+07:00`).getTime();
    expect(expireAt).toBeLessThanOrEqual(link1.deadline - 2 * 60_000 + 1_000);
  }, { screenshot: false });
});

// ===== E2E-19 =====

test("E2E-19 — Tiền về muộn sau khi đơn đã hủy và đã hoàn: chỉ tạo một khoản hoàn mới, nhân viên không đưa thừa", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = farA(2, "18:00", "19:00");
  const customer = await actor("CUS-STD");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());

  const { booking, first } = await step(customer, "Chuẩn bị: khách đặt đơn (link 1 chưa trả), lấy link 2 bằng Thanh toán lại rồi trả link 2", async () => {
    const data = await createOnlineBooking(api, slot.date, slot.api);
    expect(data.status).toBe("PENDING");
    const link1 = (await getPayments(data.bookingId)).filter((p) => p.method === "VNPAY");
    expect(link1, "đặt sân tạo sẵn giao dịch của link 1").toHaveLength(1);
    await api.post(`/api/me/bookings/${data.bookingId}/retry-payment`);
    const payments = (await getPayments(data.bookingId)).filter((p) => p.method === "VNPAY");
    expect(payments.length).toBe(2);
    expect((await payFake(data.bookingId, "00")).rspCode).toBe("00");
    const paid = await getPayments(data.bookingId);
    expect(paid.find((p) => p.id === link1[0].id)?.status, "link 1 vẫn chưa trả").not.toBe("SUCCESS");
    expect((await getBooking(data.bookingId)).status).toBe("PAID_ONLINE");
    return { booking: data, first: link1[0] as PaymentRow };
  }, { screenshot: false });
  const a = booking.depositAmount ?? 0;
  const staff = await actor("STAFF-A1");

  await step(staff, "Bước 1: nhân viên hủy đơn (còn hơn 24 giờ, hoàn 100 %) rồi xác nhận hoàn ⇒ đã hoàn A", async () => {
    await openStaffBooking(staff, booking.bookingId, booking.bookingCode);
    await cancelByStaff(staff, booking.bookingId);
    await expect.poll(async () => (await getBooking(booking.bookingId)).status).toBe("CANCELLED_PENDING_REFUND");
    const drawer = bookingDrawer(staff);
    await expect(drawer.getByRole("button", { name: "Xác nhận hoàn tiền" })).toBeVisible({ timeout: 15_000 });
    const response = waitForPost(staff, `/api/bookings/${booking.bookingId}/confirm-refund`);
    await drawer.getByRole("button", { name: "Xác nhận hoàn tiền" }).click();
    await confirmDialog(staff, "Xác nhận hoàn tiền");
    expect((await response).ok()).toBe(true);
    expect((await getBooking(booking.bookingId)).status).toBe("CANCELLED_REFUNDED");
    expect((await getRefunds(booking.bookingId)).map((r) => [Number(r.amount), r.status])).toEqual([[a, "COMPLETED"]]);
  });

  const b = Number(first.amount);
  await step(staff, "Bước 2: IPN thành công tới muộn cho link 1 ⇒ giao dịch thành công + một khoản hoàn mới; đơn quay lại chờ hoàn, số chờ hoàn = B (không phải A + B)", async () => {
    const ipn = await sendIpn(signedResult(first, "00"));
    expect(["00", "02"]).toContain(ipn.rspCode);
    const payments = await getPayments(booking.bookingId);
    expect(payments.find((p) => p.id === first.id)?.status).toBe("SUCCESS");
    expect((await getBooking(booking.bookingId)).status).toBe("CANCELLED_PENDING_REFUND");
    const refunds = await getRefunds(booking.bookingId);
    expect(refunds.map((r) => [Number(r.amount), r.status])).toEqual([
      [a, "COMPLETED"],
      [b, "PENDING"],
    ]);
    const detail = await api.get<MoneyDetail>(`/api/me/bookings/${booking.bookingId}`);
    expect(detail.pendingRefundAmount).toBe(b);
  }, { screenshot: false });

  await step(staff, "Bước 3: nhân viên mở Chờ hoàn tiền ⇒ Cần hoàn = B, Đã hoàn trước đó = A; hộp xác nhận ghi B", async () => {
    await fullLoad(staff, STAFF_BOOKINGS);
    const queue = await openRefundQueue(staff);
    const row = refundRow(queue, booking.bookingCode);
    await expect(row).toContainText(new RegExp(`Cần hoàn:\\s*${moneyText(b).source}`));
    await expect(row).toContainText(new RegExp(`Đã hoàn trước đó:\\s*${moneyText(a).source}`));
    const dialog = await requestRefundConfirm(staff, queue, booking.bookingCode);
    await expect(dialog).toContainText(`Xác nhận đã hoàn ${vnd(b)}`);
  });

  await step(staff, "Bước 4: xác nhận ⇒ đã hoàn; khách thấy tổng đã hoàn A + B", async () => {
    const dialog = staff.getByRole("alertdialog", { name: "Xác nhận hoàn tiền" });
    await submitRefundConfirm(staff, dialog, booking.bookingId);
    expect((await getBooking(booking.bookingId)).status).toBe("CANCELLED_REFUNDED");
    const detail = await api.get<MoneyDetail>(`/api/me/bookings/${booking.bookingId}`);
    expect(detail.refundAmount).toBe(a + b);
    await goTo(customer, "/bookings");
    await historyCard(customer, booking.bookingCode).getByRole("button", { name: "Xem chi tiết" }).click();
    const modal = customer.getByRole("dialog", { name: "Chi tiết đặt sân" });
    await expect(modal).toBeVisible({ timeout: 15_000 });
    await expectAmount(modal, "Đã hoàn", a + b);
  }, { pages: [staff, customer], labels: ["Nhân viên", "Khách"] });

  await step(staff, "Bước 5: sổ cái — tổng hoàn = tổng giao dịch thành công", async () => {
    const refunded = (await getRefunds(booking.bookingId)).reduce((sum, r) => sum + Number(r.amount), 0);
    expect(refunded).toBe(await successTotal(booking.bookingId));
  }, { screenshot: false });
});

// ===== E2E-21 =====

test("E2E-21 — Khách bị từ chối đặt online vẫn được nhân viên đặt tại quầy (không qua TADSS)", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const slot = farA(4, "18:00", "19:00");
  const customer = await actor("CUS-EXPIRY");
  await fullLoad(customer, "/");

  await step(customer, "Bước 1: khách nhiều lần để hết hạn thanh toán đặt online ⇒ không được nhận đơn, không có nút thanh toán, không đơn treo", async () => {
    await fillBookingWizard(customer, slot.ui);
    const result = await submitBooking(customer);
    expect(result.status).toBe(400);
    expect(result.code).toBe("BOOKING_REJECTED");
    expect(result.data).toBeNull();
    await expectToast(customer, "Rất tiếc, đơn đặt sân này không được chấp nhận");
    await expect(customer).not.toHaveURL(/\/bookings\/result/);
    const open = await query<{ n: string }>(
      `select count(*) n from bookings where customer_id = $1 and status in ('PENDING', 'PENDING_APPROVAL')`,
      [run.users["CUS-EXPIRY"].id],
    );
    expect(Number(open[0].n), "không có đơn treo").toBe(0);
  });

  const staff = await actor("STAFF-A1");
  const booking = await step(staff, "Bước 2: nhân viên đặt tại quầy cho đúng khách đó, cùng slot ⇒ đơn đã xác nhận; K-NODEC", async () => {
    await fullLoad(staff, STAFF_BOOKINGS);
    const form = await fillWalkIn(staff, slot, { customerName: run.users["CUS-EXPIRY"].fullName });
    const { response, data } = await form.submit();
    expect(response.ok(), `HTTP ${response.status()}`).toBe(true);
    expect(data).toMatchObject({ status: "CONFIRMED", source: "WALK_IN", depositSource: null });
    const id = data?.id ?? "";
    expect(await countDecisions(id), "K-NODEC").toBe(0);
    const row = await getBooking(id);
    expect(row.tadss_decision_id).toBeNull();
    return { id, code: data?.bookingCode ?? "" };
  });

  await step(customer, "Bước 3: khách mở Lịch sử ⇒ thấy đơn tại quầy", async () => {
    await fullLoad(customer, "/bookings");
    await expect(historyCard(customer, booking.code)).toBeVisible({ timeout: 15_000 });
  });

  await step(staff, "Dọn: nhân viên hủy đơn tại quầy (chưa thu tiền)", async () => {
    await cancelAsStaff(apiFor(staff.context()), booking.id);
    expect((await getBooking(booking.id)).status).toBe("CANCELLED");
  }, { screenshot: false });
});

// ===== E2E-24 =====

test("E2E-24 — Giờ biên: giá chia theo khung, hạn duyệt không kịp thì cọc 100 %, giờ lẻ bị chặn, ngày mai tính theo giờ VN", async ({ actor }) => {
  test.setTimeout(10 * 60_000);
  loadGroup(GROUP);
  // Trình duyệt ở múi giờ UTC−5 cho cả kịch bản: giá hiển thị và ngày gửi lên không được phụ thuộc múi giờ máy
  const customer = await actor("CUS-STD", { timezoneId: "America/New_York" });
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const managerApi = apiFor((await actor("MGR-A1")).context());
  const cleanup: { cancel: string[]; reject: string[] } = { cancel: [], reject: [] };
  let lastPrice: { totalFee: number; courts: { breakdown: { unitPrice: number; subTotal: number }[] }[] } | null = null;
  customer.on("response", async (r) => {
    if (r.url().includes("/api/prices/calculate") && r.status() === 200) {
      const body = (await r.json().catch(() => null)) as { data?: typeof lastPrice } | null;
      if (body?.data) lastPrice = body.data;
    }
  });

  await step(customer, "Bước 1: chọn 16:00–17:00 (vắt qua mốc đổi giá 16:30) ⇒ tiền sân = tổng từng phần theo giá từng khung, FE hiện đúng số BE", async () => {
    const slot = farA(4, "16:00", "17:00");
    await fillBookingWizard(customer, slot.ui);
    const shown = amountAfter(await customer.locator("main").innerText(), "Tiền sân");
    expect(lastPrice).not.toBeNull();
    const parts = lastPrice?.courts[0]?.breakdown ?? [];
    expect(new Set(parts.map((p) => p.unitPrice)).size, "hai mức giá khác nhau").toBeGreaterThanOrEqual(2);
    expect(parts.reduce((sum, p) => sum + p.subTotal, 0)).toBe(lastPrice?.totalFee);
    expect(shown).toBe(lastPrice?.totalFee);
    const data = created(await submitBooking(customer));
    cleanup.cancel.push(data.bookingId);
    expect(Number((await getInvoice(data.bookingId)).court_fee)).toBe(shown);
  });

  await step(customer, "Bước 2: đơn giá trị cao (2 sân VIP) bắt đầu trong vòng 2 giờ ⇒ được nhận ngay, cọc 100 % (không kịp duyệt); cùng loại đơn ở ngày xa ⇒ chờ duyệt", async () => {
    const start = todayStart(3);
    if (!start) throw new Error("E2E: quá giờ để đặt slot hôm nay");
    const end = toHhmm(Math.min(toMinutes(start) + 6 * 60, 22 * 60));
    const near = slotOn("A", "vip", [0, 1], start, end, vnDate(0));
    const quick = await createOnlineBooking(api, near.date, near.api);
    cleanup.cancel.push(quick.bookingId);
    expect(quick.finalTotal, `đơn ${start}–${end} thỏa điều kiện N1`).toBeGreaterThanOrEqual(HIGH_VALUE_THRESHOLD);
    expect(quick).toMatchObject({ status: "PENDING", depositRate: 1, depositAmount: quick.finalTotal, approvalExpiresAt: null });
    const decision = await kDec(await getBooking(quick.bookingId));
    expect(decision).toMatchObject({ status: "APPROVED", reason_code: "APPROVAL_WINDOW_UNAVAILABLE" });
    expect(num(decision.deposit_rate)).toBe(1);
    const far = slotOn("A", "vip", [0, 1], "08:00", "14:00", vnDate(FAR_DAYS));
    const review = await createOnlineBooking(api, far.date, far.api);
    cleanup.reject.push(review.bookingId);
    expect(review.finalTotal).toBeGreaterThanOrEqual(HIGH_VALUE_THRESHOLD);
    expect(review.status).toBe("PENDING_APPROVAL");
    expect((await kDec(await getBooking(review.bookingId))).reason_code).toBe("HIGH_VALUE_REVIEW");
  }, { screenshot: false });

  await step(customer, "Bước 3: gửi thẳng API lượt 20 phút và lượt 12 giờ 30 phút ⇒ 400 theo P6-61", async () => {
    const court = farA(4, "18:00", "18:20").api[0].courtId;
    const date = vnDate(FAR_DAYS + 1);
    for (const [start, end, message] of [
      ["18:00", "18:20", "bước 30 phút"],
      ["06:00", "18:30", "tối đa 12 giờ"],
    ] as const) {
      const response = await api.raw("POST", "/api/bookings/online", {
        bookingDate: date,
        courts: [{ courtId: court, startTime: `${start}:00`, endTime: `${end}:00` }],
        promotionId: null,
      });
      expect(response.status, `${start}–${end}`).toBe(400);
      expect(JSON.stringify(response.body)).toContain(message);
    }
  }, { screenshot: false });

  // Bước 4 đổi đồng hồ của cả context (Playwright cài đồng hồ giả theo context) nên chạy cuối
  const tz = await actor("CUS-STD");
  for (const [label, date, time, today] of [
    ["23:50 giờ VN", vnDate(0), "23:50", vnDate(0)],
    ["00:30 giờ VN (ngày VN đã sang, giờ máy UTC−5 vẫn là hôm trước)", vnDate(1), "00:30", vnDate(1)],
  ] as const) {
    await step(tz, `Bước 4: lúc ${label}, trình duyệt ở UTC−5 ⇒ "hôm nay" và mốc nhỏ nhất của ô ngày là ngày VN; chọn ngày mai ⇒ gửi đúng ngày mai giờ VN`, async () => {
      const fake = vnInstant(date, time);
      if (label.startsWith("23:50")) await tz.clock.install({ time: fake });
      else await tz.clock.setSystemTime(fake);
      await fullLoad(tz, "/bookings/new");
      const tomorrow = vnDate(1, fake);
      const slot = slotOn("A", "standard", [4], "10:00", "11:00", tomorrow);
      await openTimeGrid(tz, { ...slot.ui, date: today });
      const input = tz.locator('input[type="date"]');
      await expect(input).toHaveValue(today);
      await expect(input).toHaveAttribute("min", today);
      const grid = tz.waitForRequest((r) => r.url().includes("/time-grid?") && r.url().includes(`date=${tomorrow}`));
      await input.fill(tomorrow);
      await grid;
      if (label.startsWith("23:50")) {
        // Gửi đơn nhưng chặn ở trình duyệt (không tạo đơn): chỉ cần ngày FE gửi lên
        let sent: Request | null = null;
        await tz.route(/\/api\/bookings\/online$/, async (route) => {
          sent = route.request();
          await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ success: false, code: "E2E_BLOCKED", message: "E2E: chặn gửi đơn" }) });
        });
        await selectOnGrid(tz, slot.ui);
        await tz.getByRole("button", { name: "Xác nhận đặt sân" }).click();
        await expect.poll(() => sent).not.toBeNull();
        const body = (sent as Request | null)?.postDataJSON() as { bookingDate: string };
        expect(body.bookingDate.slice(0, 10), "ngày gửi lên").toBe(tomorrow);
        await tz.unroute(/\/api\/bookings\/online$/);
      }
    }, { pages: [tz] });
  }

  await step(customer, "Bước 5 (dọn): hủy các đơn chưa trả của bước 1, 2; Quản lý từ chối đơn chờ duyệt", async () => {
    for (const id of cleanup.cancel) await cancelAsCustomer(api, id);
    for (const id of cleanup.reject) await rejectApproval(managerApi, id);
    for (const id of [...cleanup.cancel, ...cleanup.reject]) expect((await getBooking(id)).status).toBe("CANCELLED");
  }, { screenshot: false });
});

// ===== E2E-25 =====

test("E2E-25 — Một ca làm của chi nhánh: bảng tóm tắt của nhân viên và badge chờ duyệt khớp dữ liệu", async ({ actor }) => {
  test.setTimeout(CHECK_IN_TIMEOUT);
  loadGroup(GROUP);
  const later = todayStart(150, "21:30");
  test.skip(!later, "Cần slot hôm nay cách lúc chạy ≥ 150 phút (đơn chờ duyệt có đủ cửa sổ duyệt, đơn hủy được hoàn 50 %): chạy trước khoảng 19:00");
  const at = (index: number) => slotOn("A", "standard", [index], later ?? "", toHhmm(toMinutes(later ?? "00:00") + 30), vnDate(0));
  const now = todayA("vip", [0], 30);
  const staff = await actor("STAFF-A1");
  const staffApi = apiFor(staff.context());
  const manager = await actor("MGR-A1");
  const managerApi = apiFor(manager.context());
  const std = apiFor((await actor("CUS-STD")).context());
  const slv = apiFor((await actor("CUS-SLV")).context());
  const review = apiFor((await actor("CUS-REVIEW")).context());
  // Đơn khách tự hủy có hoàn 50 % là hủy muộn trong lịch sử khách: giao cho khách riêng để CUS-STD còn sạch cho kịch bản sau (T16)
  const refunder = apiFor((await actor("CUS-REFUND")).context());
  const run = loadRun();

  const s0 = await step(staff, "Chuẩn bị: ghi bảng tóm tắt S0 của chi nhánh A (API) và badge Duyệt cọc của Quản lý", async () => {
    await fullLoad(manager, QUEUE_URL.manager);
    const summary = await staffSummary(staffApi);
    const queue = (await managerApi.get<{ totalItems: number }>("/api/bookings/pending-approval?page=1&pageSize=1")).totalItems;
    await expect.poll(() => badgeCount(manager), { timeout: 30_000 }).toBe(queue);
    return { summary, queue };
  }, { pages: [manager] });

  const made = await step(staff, `Bước 1: trong ca: 2 đơn online đã trả, 1 đơn chờ duyệt, 1 đơn tại quầy (đều ${later}), 1 đơn khách hủy có hoàn, 1 đơn tại quầy hoàn tất qua check-out (${now.start})`, async () => {
    const paidA = await paidBooking(std, at(0));
    const paidB = await paidBooking(slv, at(1));
    const pending = await createOnlineBooking(review, at(2).date, at(2).api);
    expect(pending.status).toBe("PENDING_APPROVAL");
    const walkIn = await staffApi.post<{ id: string; bookingCode: string; status: string }>("/api/bookings/walk-in", {
      bookingDate: at(3).date,
      courts: at(3).api.map((c) => ({ courtId: c.courtId, startTime: `${c.start}:00`, endTime: `${c.end}:00` })),
      guestName: "E2E Khách ca làm",
      guestPhone: "0900000025",
      payNow: false,
    });
    expect(walkIn.status).toBe("CONFIRMED");
    const refunded = await paidBooking(refunder, at(4));
    await cancelAsCustomer(refunder, refunded.bookingId);
    expect((await getBooking(refunded.bookingId)).status).toBe("CANCELLED_PENDING_REFUND");
    const done = await staffApi.post<{ id: string; bookingCode: string; finalTotal: number }>("/api/bookings/walk-in", {
      bookingDate: now.date,
      courts: now.api.map((c) => ({ courtId: c.courtId, startTime: `${c.start}:00`, endTime: `${c.end}:00` })),
      guestName: "E2E Khách chơi xong",
      guestPhone: "0900000026",
      payNow: false,
    });
    await waitForCheckInWindow(staff, now.date, now.start);
    await staffApi.post(`/api/bookings/${done.id}/check-in`);
    await staffApi.post(`/api/bookings/${done.id}/checkout`);
    expect((await getBooking(done.id)).status).toBe("COMPLETED");
    return { paidA, paidB, pending, walkIn, refunded, done };
  }, { screenshot: false });

  await step(staff, "Bước 2 + 4: bảng tóm tắt của nhân viên ⇒ đơn hôm nay S0 + 5, hoàn thành S0 + 1, đã hủy S0 + 1, chờ hoàn tiền S0 + 1, doanh thu S0 + tổng đơn hoàn tất", async () => {
    const s1 = await staffSummary(staffApi);
    const expected: Summary = {
      todayBookings: s0.summary.todayBookings + 5,
      activeBookings: s0.summary.activeBookings,
      completedBookings: s0.summary.completedBookings + 1,
      cancelledBookings: s0.summary.cancelledBookings + 1,
      todayRevenue: s0.summary.todayRevenue + made.done.finalTotal,
      pendingRefunds: s0.summary.pendingRefunds + 1,
    };
    expect(s1).toEqual(expected);
    await fullLoad(staff, STAFF_BOOKINGS);
    await expect.poll(() => summaryValue(staff, "Đơn đặt sân hôm nay"), { timeout: 15_000 }).toBe(String(expected.todayBookings));
    expect(await summaryValue(staff, "Đang chơi")).toBe(String(expected.activeBookings));
    expect(await summaryValue(staff, "Hoàn thành")).toBe(String(expected.completedBookings));
    expect(await summaryValue(staff, "Chờ hoàn tiền")).toBe(String(expected.pendingRefunds));
    expect(await summaryValue(staff, "Doanh thu")).toMatch(moneyText(expected.todayRevenue));
  });

  await step(manager, "Bước 3: badge Duyệt cọc của Quản lý = số đơn chờ duyệt (S0 + 1); Quản lý duyệt ⇒ badge tự giảm về S0", async () => {
    await manager.bringToFront();
    await expect.poll(() => badgeCount(manager), { timeout: 30_000 }).toBe(s0.queue + 1);
    await expect(queueRow(manager, made.pending.bookingCode)).toBeVisible({ timeout: 30_000 });
    await managerApi.post(`/api/bookings/${made.pending.bookingId}/approve`, { depositRate: 0.3, reason: "E2E: kiểm badge trong ca làm" });
    await expect.poll(() => badgeCount(manager), { timeout: 30_000 }).toBe(s0.queue);
  });

  await step(staff, "Bước 5 (dọn): hủy các đơn còn mở, xác nhận các khoản hoàn", async () => {
    await cancelAsCustomer(review, made.pending.bookingId);
    await cancelAsStaff(staffApi, made.walkIn.id);
    for (const id of [made.paidA.bookingId, made.paidB.bookingId]) await cancelAsStaff(staffApi, id);
    for (const id of [made.paidA.bookingId, made.paidB.bookingId, made.refunded.bookingId]) {
      if ((await getBooking(id)).status === "CANCELLED_PENDING_REFUND") await staffApi.post(`/api/bookings/${id}/confirm-refund`);
    }
    for (const id of [made.pending.bookingId, made.walkIn.id, made.paidA.bookingId, made.paidB.bookingId, made.refunded.bookingId]) {
      expect(["CANCELLED", "CANCELLED_REFUNDED"]).toContain((await getBooking(id)).status);
    }
    test.info().annotations.push({ type: "khách của ca", description: `${run.users["CUS-STD"].fullName}, ${run.users["CUS-SLV"].fullName}, ${run.users["CUS-REVIEW"].fullName}, ${run.users["CUS-REFUND"].fullName}` });
  }, { screenshot: false });
});

// ===== Kiểm dồn cuối nhóm =====

test("K-OUT nhóm C — TADSS nhận outcome COMPLETED của các đơn đã chơi xong (sau giờ kết thúc chơi)", async () => {
  test.setTimeout(60 * 60_000);
  const { outcomes } = loadGroup(GROUP);
  test.skip(outcomes.length === 0, "Không kịch bản nào của nhóm ghi được outcome kỳ vọng (các kịch bản trước đã hỏng)");
  for (const expected of outcomes) {
    await test.step(`${expected.scenario} (${expected.bookingCode}): outcome ${expected.outcome}`, async () => {
      // Outcome khách đến chỉ đến hạn sau giờ kết thúc chơi; job báo outcome 5 phút một lần ⇒ chờ tới giờ kết thúc + 2 chu kỳ + biên
      const rows = await query<{ date: string; end_time: string }>(
        `select bc.date::text as date, max(bc.end_time)::text as end_time from booking_courts bc join bookings b on b.id = bc.booking_id
          where b.booking_code = $1 group by bc.date`,
        [expected.bookingCode],
      );
      const due = vnInstant(rows[0].date, rows[0].end_time.slice(0, 5)).getTime() + 12 * 60_000;
      await expect
        .poll(async () => (await getOutcomes(expected.decisionId)).length, { timeout: Math.max(due - Date.now(), 60_000), intervals: [30_000] })
        .toBeGreaterThan(0);
      expect((await getOutcomes(expected.decisionId)).map((r) => r.outcome), "đúng một outcome").toEqual([expected.outcome]);
    });
  }
});

test("K-SC6 nhóm C — Bộ kiểm bất biến đơn đặt sân: 0 vi phạm", async () => {
  test.setTimeout(20 * 60_000);
  const report = await test.step("Chạy bộ kiểm SC6 của BE trên DB bản deploy cho khoảng thời gian của nhóm", async () => runSc6(GROUP, closedSc6Window(GROUP)));
  await test.info().attach("Kết quả K-SC6 nhóm C", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  test.info().annotations.push({ type: "K-SC6", description: `${report.status}: ${report.checkedBookings} đơn, ${report.checkedDecisions} quyết định, ${report.violations.length} vi phạm` });
  expect(report.violations, "không vi phạm").toEqual([]);
  expect(report.status).toBe("PASS");
});
