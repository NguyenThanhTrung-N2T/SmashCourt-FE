// Nhóm A — smoke, Gate M7 (plan F17 Mục 4; đặc tả E2E Mục 5): E2E-01 (+ biến thể V1–V3), E2E-02, E2E-03, E2E-04, E2E-14;
// cuối nhóm kiểm dồn K-OUT (job báo outcome của BE chạy 5 phút một lần) và K-SC6 cho cả khoảng thời gian của nhóm.
// Số cọc đối chiếu ở bốn nơi: giao diện, response của BE, link VNPay, DB của BE và TADSS.
import type { Page, Response } from "@playwright/test";
import { apiFor, BeApiError, cancelAsCustomer, createOnlineBooking, type BeApi, type CourtSlot, type OnlineBookingResult } from "../helpers/api";
import { expect, test } from "../helpers/actors";
import { fillBookingWizard, interceptVnPay, submitBooking, vnPayAmount, type SubmitResult, type UiSlot } from "../helpers/booking-ui";
import {
  countRefunds,
  getActiveSlotLocks,
  getBooking,
  getDecision,
  getInvoice,
  getOutcomes,
  getOverrides,
  getPayments,
  getPrimaryDecisions,
  query,
  shortenApprovalDeadline,
  type BookingRow,
  type DecisionRow,
} from "../helpers/db";
import { closedSc6Window, expectOutcome, loadGroup } from "../helpers/group";
import { fullLoad, goTo } from "../helpers/nav";
import { runSc6 } from "../helpers/sc6";
import { expectedRate, moneyText, parseBeDate, roundVnd, toHhmm, vnDate, vnInstant, vnMinutesNow } from "../helpers/slots";
import { step } from "../helpers/step";
import { expectToast } from "../helpers/toasts";
import { payFake } from "../helpers/vnpay";
import { loadRun } from "../setup/env";

const GROUP = "A";
/** Kịch bản không cần giờ gần đặt slot 20 ngày tới (đặc tả E2E Mục 3.2); 18:00 là giờ cao điểm mọi ngày trong tuần */
const FAR_DAYS = 20;
const QUEUE_URL = "/manager/booking-approvals";
const REVIEW_REASON = "E2E: khách quen, đã gọi điện xác nhận sẽ đến đúng giờ";

// ===== Dựng slot và đọc response =====

interface Slot {
  ui: UiSlot;
  api: CourtSlot[];
  date: string;
  start: string;
  end: string;
}

/** Một sân thường của chi nhánh thử A (`index` 0…4 ⇒ "E2E Sân 1…5") */
function slotA(index: number, start: string, end: string, date = vnDate(FAR_DAYS)): Slot {
  const branch = loadRun().branches.A;
  return {
    ui: { branchName: branch.name, courtTypeName: "Tiêu chuẩn", courtNames: [`E2E Sân ${index + 1}`], date, start, end },
    api: [{ courtId: branch.standardCourtIds[index], start, end }],
    date,
    start,
    end,
  };
}

function created(result: SubmitResult): OnlineBookingResult {
  if (result.status !== 201 || !result.data) {
    throw new Error(`E2E: đặt sân không thành công: HTTP ${result.status} ${result.code ?? ""} ${result.message ?? ""}`.trim());
  }
  return result.data;
}

interface Envelope<T> {
  code?: string;
  message?: string;
  data?: T | null;
}

async function envelope<T>(response: Response): Promise<Envelope<T>> {
  return (await response.json().catch(() => ({}))) as Envelope<T>;
}

function waitForPost(page: Page, pathPart: string): Promise<Response> {
  return page.waitForResponse((r) => r.url().includes(pathPart) && r.request().method() === "POST");
}

/** Chi tiết đơn (`BookingDto`) — chỉ các trường kịch bản đối chiếu */
interface BookingDetail {
  status: string;
  depositRate: number | null;
  depositAmount: number | null;
  remainingAmount: number | null;
  depositSource: string | null;
  approvalReasonCode: string | null;
  cancelSource: string | null;
  cancelReason: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
}

/** Kết quả duyệt / từ chối (`POST /api/bookings/{id}/approve|reject`) */
interface ApprovalResponse {
  approvalResult: string;
  status: string;
  depositSource: string | null;
  depositRate: number | null;
  depositAmount: number | null;
  remainingAmount: number | null;
  expiresAt: string | null;
}

const num = (value: string | null): number | null => (value === null ? null : Number(value));

function secondsBetween(a: Date, b: Date): number {
  return Math.abs(a.getTime() - b.getTime()) / 1000;
}

/** K-DEC (đặc tả E2E Mục 4.3): đúng một dòng PRIMARY của booking, khớp decision của BE, idempotency = bookingId */
async function kDec(booking: BookingRow): Promise<DecisionRow> {
  const rows = await getPrimaryDecisions(booking.id);
  expect(rows, "K-DEC: đúng một quyết định PRIMARY cho booking").toHaveLength(1);
  const decision = rows[0];
  expect(decision.decision_id).toBe(booking.tadss_decision_id);
  expect(decision.idempotency_key).toBe(booking.id);
  expect(decision.correlation_id).not.toBeNull();
  return decision;
}

function queueRow(page: Page, bookingCode: string) {
  return page.locator("tr", { hasText: bookingCode });
}

function historyCard(page: Page, bookingCode: string) {
  return page.locator("div.rounded-xl.border-2", { hasText: bookingCode });
}

/** Booking mới nhất của khách trong DB (đơn bị từ chối không trả `data`) */
async function latestBookingOf(customerId: string): Promise<BookingRow> {
  const rows = await query<{ id: string }>(`select id from bookings where customer_id = $1 order by created_at desc limit 1`, [customerId]);
  if (rows.length !== 1) throw new Error("E2E: khách chưa có booking nào");
  return getBooking(rows[0].id);
}

/** Khách khác đặt lại đúng slot (slot đã được nhả) rồi tự hủy để không để hết hạn (đặc tả E2E Mục 4.6) */
async function rebookAndCancel(api: BeApi, slot: Slot): Promise<OnlineBookingResult> {
  const again = await createOnlineBooking(api, slot.date, slot.api);
  await cancelAsCustomer(api, again.bookingId);
  return again;
}

// ===== E2E-01 =====

test("E2E-01 @smoke — Khách đặt sân, hệ thống tự chọn mức cọc, khách trả đúng số cọc", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = slotA(1, "18:00", "19:00");
  const rate = expectedRate("STANDARD", slot.date, slot.start);
  const page = await actor("CUS-STD");
  await fullLoad(page, "/");
  const api = apiFor(page.context());

  const summary = await step(page, "Bước 1: khách chọn chi nhánh thử A, sân thường, giờ cao điểm 18:00–19:00; màn xác nhận có tổng tiền", async () => {
    await fillBookingWizard(page, slot.ui);
    return page.locator("body").innerText();
  });

  const booking = await step(page, "Bước 2–3: bấm Xác nhận đặt sân ⇒ đơn chờ thanh toán, màn kết quả hiện đúng số cọc và phần còn lại", async () => {
    const data = created(await submitBooking(page));
    const deposit = roundVnd(data.finalTotal * rate);
    expect(data.status).toBe("PENDING");
    expect(data.depositSource).toBe("TADSS");
    expect(data.depositRate).toBe(rate);
    expect(data.depositAmount).toBe(deposit);
    expect(data.remainingAmount).toBe(data.finalTotal - deposit);
    expect(data.paymentUrl).toBeTruthy();
    expect(data.approvalExpiresAt).toBeNull();
    expect(summary, "màn xác nhận có tổng tiền F").toMatch(moneyText(data.finalTotal));
    await page.waitForURL(/\/bookings\/result/);
    await expect(page.getByText(`Tiền cọc (${Math.round(rate * 100)}%)`)).toBeVisible();
    await expect(page.getByText(moneyText(deposit)).first()).toBeVisible();
    await expect(page.getByText("Phần còn lại thu tại quầy")).toBeVisible();
    await expect(page.getByText(moneyText(data.finalTotal - deposit)).first()).toBeVisible();
    return data;
  });
  const deposit = booking.depositAmount ?? 0;

  await step(
    page,
    "Bước 4: đối chiếu DB của BE và bản ghi quyết định của TADSS",
    async () => {
      const row = await getBooking(booking.bookingId);
      const invoice = await getInvoice(booking.bookingId);
      expect(row.status).toBe("PENDING");
      expect(row.source).toBe("ONLINE");
      expect(row.tadss_decision_id).not.toBeNull();
      expect(num(invoice.deposit_rate)).toBe(rate);
      expect(num(invoice.deposit_amount)).toBe(deposit);
      expect(invoice.deposit_source).toBe("TADSS");
      expect((await getActiveSlotLocks(booking.bookingId)).length, "slot lock còn hiệu lực").toBeGreaterThan(0);
      const decision = await kDec(row);
      expect(decision.status).toBe("APPROVED");
      expect(num(decision.deposit_rate)).toBe(rate);
      expect(num(decision.deposit_amount)).toBe(deposit);
      expect(["AUTOMATED", "CACHE_HIT"]).toContain(decision.execution_type);
      expect(decision.reason_code).toBe(rate === 0.3 ? "OFF_PEAK_DEPOSIT" : "TIER_DEPOSIT");
      expect(await getOverrides(decision.decision_id), "K-OVR(0)").toHaveLength(0);
    },
    { screenshot: false },
  );

  await step(page, "Bước 5: bấm Thanh toán cọc ngay ⇒ link VNPay có đúng số tiền cọc (chặn trang VNPay thật)", async () => {
    const paymentUrl = await interceptVnPay(page);
    await page.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    expect(vnPayAmount(paymentUrl() ?? "")).toBe(deposit);
  });

  await step(page, "Bước 6: thanh toán giả thành công (IPN có chữ ký tới BE) rồi về trang kết quả của FE", async () => {
    const ipn = await payFake(booking.bookingId, "00", page);
    expect(ipn.rspCode).toBe("00");
    await expect(page.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    const row = await getBooking(booking.bookingId);
    const invoice = await getInvoice(booking.bookingId);
    const paid = (await getPayments(booking.bookingId)).filter((p) => p.status === "SUCCESS").reduce((sum, p) => sum + Number(p.amount), 0);
    expect(row.status).toBe("PAID_ONLINE");
    expect(invoice.payment_status).toBe("PARTIALLY_PAID");
    expect(paid).toBe(deposit);
  });

  await step(page, "Bước 7: khách mở lịch sử đặt sân ⇒ đơn đã cọc, phần còn lại thu tại quầy", async () => {
    const detail = await api.get<BookingDetail>(`/api/me/bookings/${booking.bookingId}`);
    expect(detail.status).toBe("PAID_ONLINE");
    expect(detail.depositRate).toBe(rate);
    expect(detail.depositAmount).toBe(deposit);
    expect(detail.depositSource).toBe("TADSS");
    expect(detail.approvalReasonCode).toBeNull();
    await goTo(page, "/bookings");
    const card = historyCard(page, booking.bookingCode);
    await expect(card).toBeVisible();
    // Cọc 50 % thì tiền cọc và phần còn lại bằng nhau: kiểm theo nhãn của từng dòng
    await expect(card).toContainText(new RegExp(`Đã cọc:\s*${moneyText(deposit).source}`));
    await expect(card).toContainText(new RegExp(`Thu tại quầy:\s*${moneyText(booking.finalTotal - deposit).source}`));
  });
});

test("E2E-01 biến thể V1–V3 @smoke — Thanh toán hỏng: thanh toán lại được, hoặc hủy đơn", async ({ actor }) => {
  loadGroup(GROUP);
  const page = await actor("CUS-STD");
  await fullLoad(page, "/");
  const api = apiFor(page.context());
  const retrySlot = slotA(1, "19:00", "20:00");
  const cancelSlot = slotA(1, "20:00", "21:00");

  const first = await step(
    page,
    "Chuẩn bị: khách đặt 19:00–20:00 (đặt qua API như bước 1–4 của E2E-01)",
    async () => {
      const data = await createOnlineBooking(api, retrySlot.date, retrySlot.api);
      expect(data.status).toBe("PENDING");
      return data;
    },
    { screenshot: false },
  );

  await step(page, "V1: VNPay báo khách hủy giao dịch ⇒ trang thất bại có Thanh toán lại và Hủy đơn; đơn vẫn chờ thanh toán", async () => {
    const ipnAt = new Date();
    const ipn = await payFake(first.bookingId, "24", page);
    expect(ipn.rspCode).toBe("00");
    await expect(page.getByRole("heading", { name: "Bạn đã hủy giao dịch" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Thanh toán lại" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Hủy đơn đặt sân" })).toBeVisible();
    const row = await getBooking(first.bookingId);
    const invoice = await getInvoice(first.bookingId);
    expect(row.status).toBe("PENDING");
    expect((await getPayments(first.bookingId)).map((p) => p.status)).toEqual(["FAILED"]);
    expect(invoice.expires_at, "hạn trả cọc còn tối đa 5 phút ân hạn").not.toBeNull();
    expect(invoice.expires_at?.getTime() ?? 0).toBeLessThanOrEqual(ipnAt.getTime() + 5 * 60_000 + 5_000);
  });

  await step(page, "V2: bấm Thanh toán lại ⇒ link mới đúng số cọc; thanh toán giả thành công ⇒ đơn đã trả cọc", async () => {
    const paymentUrl = await interceptVnPay(page);
    const retry = waitForPost(page, `/api/me/bookings/${first.bookingId}/retry-payment`);
    await page.getByRole("button", { name: "Thanh toán lại" }).click();
    const response = await retry;
    expect(response.status()).toBe(200);
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    expect(vnPayAmount(paymentUrl() ?? "")).toBe(first.depositAmount);
    await payFake(first.bookingId, "00", page);
    await expect(page.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    expect((await getBooking(first.bookingId)).status).toBe("PAID_ONLINE");
    expect((await getPayments(first.bookingId)).map((p) => p.status).sort()).toEqual(["FAILED", "SUCCESS"]);
  });

  const second = await step(
    page,
    "Chuẩn bị: khách đặt thêm 20:00–21:00",
    async () => createOnlineBooking(api, cancelSlot.date, cancelSlot.api),
    { screenshot: false },
  );

  await step(page, "V3: giao dịch thứ hai cũng bị hủy, khách bấm Hủy đơn ⇒ đơn hủy, sân nhả ngay, không hoàn tiền", async () => {
    await payFake(second.bookingId, "24", page);
    await expect(page.getByRole("heading", { name: "Bạn đã hủy giao dịch" })).toBeVisible();
    await page.getByRole("button", { name: "Hủy đơn đặt sân" }).click();
    await page.getByRole("button", { name: "Hủy đơn ngay" }).click();
    await expect.poll(async () => (await getBooking(second.bookingId)).status).toBe("CANCELLED");
    const row = await getBooking(second.bookingId);
    expect(row.cancel_reason).toBe("CUSTOMER_CANCELLED");
    expect(await getActiveSlotLocks(second.bookingId)).toHaveLength(0);
    expect(await countRefunds(second.bookingId)).toBe(0);
  });
});

// ===== E2E-02 =====

test("E2E-02 @smoke — Đơn cần duyệt: Quản lý duyệt kèm mức cọc 30 %, khách trả đúng số đó", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const slot = slotA(2, "18:00", "19:00");
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL);
  const customer = await actor("CUS-REVIEW");
  await fullLoad(customer, "/");
  const otherCustomer = apiFor((await actor("CUS-STD")).context());
  const pages = { pages: [customer, manager], labels: ["Khách", "Quản lý"] };

  let t0 = new Date();
  const booking = await step(
    customer,
    "Bước 1: khách có 2 lần không đến đặt sân ⇒ đơn chờ chi nhánh duyệt, không chuyển sang VNPay",
    async () => {
      await fillBookingWizard(customer, slot.ui);
      t0 = new Date();
      const data = created(await submitBooking(customer));
      expect(data.status).toBe("PENDING_APPROVAL");
      expect(data.paymentUrl).toBeNull();
      expect(data.expiresAt).toBeNull();
      expect([data.depositRate, data.depositAmount, data.remainingAmount, data.depositSource]).toEqual([null, null, null, null]);
      expect(data.approvalExpiresAt).not.toBeNull();
      await customer.waitForURL(/\/bookings\/result/);
      await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible();
      await expect(customer.getByText(data.bookingCode).first()).toBeVisible();
      await expect(customer.getByText("Thời hạn quản lý xử lý:")).toBeVisible();
      return data;
    },
  );

  await step(
    customer,
    "Bước 2: đối chiếu DB (giữ sân tới hạn duyệt, chưa có giao dịch) và quyết định cần duyệt của TADSS",
    async () => {
      const row = await getBooking(booking.bookingId);
      expect(row.status).toBe("PENDING_APPROVAL");
      const deadline = row.approval_expires_at ?? new Date(0);
      expect(secondsBetween(deadline, new Date(t0.getTime() + 30 * 60_000)), "hạn duyệt ≈ lúc đặt + 30 phút").toBeLessThan(90);
      const locks = await getActiveSlotLocks(booking.bookingId);
      expect(locks.length).toBeGreaterThan(0);
      for (const lock of locks) expect(secondsBetween(lock.expires_at, deadline)).toBeLessThan(2);
      expect(await getPayments(booking.bookingId)).toHaveLength(0);
      const decision = await kDec(row);
      expect(decision.status).toBe("NEED_APPROVAL");
      expect(decision.reason_code).toBe("NO_SHOW_HISTORY_REVIEW");
      expect(secondsBetween(decision.approval_expires_at ?? new Date(0), deadline)).toBeLessThan(1);
    },
    { screenshot: false },
  );

  await step(
    customer,
    "Bước 3: khách khác đặt đúng khung giờ đó ⇒ bị từ chối vì sân đang được giữ",
    async () => {
      const error = await createOnlineBooking(otherCustomer, slot.date, slot.api).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(BeApiError);
      expect(["SLOT_UNAVAILABLE", "SLOT_UNAVAILABLE_NOTIFY_REGISTERED"]).toContain((error as BeApiError).code);
    },
    { screenshot: false },
  );

  await step(manager, "Bước 4: hàng chờ của Quản lý tự hiện đơn mới (realtime), có tên khách, sân, giờ", async () => {
    const row = queueRow(manager, booking.bookingCode);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText(run.users["CUS-REVIEW"].fullName);
    await expect(row).toContainText("18:00");
  });

  let approvedAt = new Date();
  const approval = await step(
    manager,
    "Bước 5: Quản lý duyệt với tỷ lệ cọc 30 % và lý do ⇒ đơn rời hàng chờ, chưa tạo giao dịch thanh toán",
    async () => {
      await queueRow(manager, booking.bookingCode).getByRole("button", { name: "Duyệt" }).click();
      await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
      await manager.getByLabel("Tỷ lệ cọc (%)").fill("30");
      await manager.getByLabel("Lý do duyệt").fill(REVIEW_REASON);
      const approve = waitForPost(manager, `/api/bookings/${booking.bookingId}/approve`);
      approvedAt = new Date();
      await manager.getByRole("button", { name: "Xác nhận duyệt" }).click();
      const response = await approve;
      expect(response.status()).toBe(200);
      const data = (await envelope<ApprovalResponse>(response)).data;
      const invoice = await getInvoice(booking.bookingId);
      const total = Number(invoice.final_total);
      const deposit = roundVnd(total * 0.3);
      expect(data).toMatchObject({ approvalResult: "APPROVED", status: "PENDING", depositSource: "MANAGER", depositRate: 0.3, depositAmount: deposit });
      expect(data?.remainingAmount).toBe(total - deposit);
      await expectToast(manager, "Duyệt đơn đặt sân thành công");
      await expect(queueRow(manager, booking.bookingCode)).toHaveCount(0);
      expect(await getPayments(booking.bookingId), "duyệt không tạo giao dịch").toHaveLength(0);
      expect(invoice.deposit_source).toBe("MANAGER");
      const expiresAt = invoice.expires_at ?? new Date(0);
      expect(secondsBetween(expiresAt, new Date(approvedAt.getTime() + 15 * 60_000)), "hạn trả cọc = lúc duyệt + 15 phút").toBeLessThan(60);
      for (const lock of await getActiveSlotLocks(booking.bookingId)) expect(secondsBetween(lock.expires_at, expiresAt)).toBeLessThan(2);
      return { deposit, expiresAt };
    },
    pages,
  );

  await step(
    manager,
    "Bước 6: TADSS ghi đúng một lần duyệt của Quản lý; quyết định gốc không đổi",
    async () => {
      const row = await getBooking(booking.bookingId);
      const decisionId = row.tadss_decision_id ?? "";
      const overrides = await getOverrides(decisionId);
      expect(overrides, "K-OVR(1)").toHaveLength(1);
      expect(overrides[0].action).toBe("APPROVE");
      expect(num(overrides[0].deposit_rate)).toBe(0.3);
      expect(num(overrides[0].deposit_amount)).toBe(approval.deposit);
      expect(overrides[0].actor_id.toLowerCase()).toBe(run.users["MGR-A1"].id.toLowerCase());
      expect(overrides[0].idempotency_key).toBe(`${decisionId}:APPROVE`);
      expect((await getDecision(decisionId)).status).toBe("NEED_APPROVAL");
    },
    { screenshot: false },
  );

  await step(customer, "Bước 7: trang chờ của khách tự đổi sang đã duyệt, có số cọc và nút thanh toán", async () => {
    await expect(customer.getByText("Tiền cọc (30%)")).toBeVisible({ timeout: 30_000 });
    await expect(customer.getByText(moneyText(approval.deposit)).first()).toBeVisible();
    await expect(customer.getByRole("button", { name: "Thanh toán cọc ngay" })).toBeVisible();
  });

  await step(customer, "Bước 8: khách bấm thanh toán ⇒ đúng một giao dịch, link VNPay đúng số cọc, hạn trả cọc không bị kéo dài", async () => {
    const paymentUrl = await interceptVnPay(customer);
    const retry = waitForPost(customer, `/api/me/bookings/${booking.bookingId}/retry-payment`);
    await customer.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
    expect((await retry).status()).toBe(200);
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    expect(vnPayAmount(paymentUrl() ?? "")).toBe(approval.deposit);
    const payments = await getPayments(booking.bookingId);
    expect(payments.map((p) => [p.status, Number(p.amount)])).toEqual([["PENDING", approval.deposit]]);
    expect((await getInvoice(booking.bookingId)).expires_at?.getTime()).toBe(approval.expiresAt.getTime());
  });

  await step(customer, "Bước 9: thanh toán giả thành công ⇒ đơn đã trả cọc", async () => {
    await payFake(booking.bookingId, "00", customer);
    await expect(customer.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    expect((await getBooking(booking.bookingId)).status).toBe("PAID_ONLINE");
    expect((await getInvoice(booking.bookingId)).payment_status).toBe("PARTIALLY_PAID");
    expect((await getPayments(booking.bookingId)).map((p) => p.status)).toEqual(["SUCCESS"]);
  });
});

// ===== E2E-03 =====

test("E2E-03 @smoke — Quản lý từ chối đơn chờ duyệt: khách thấy bị từ chối, sân được nhả", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const slot = slotA(3, "18:00", "19:00");
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL);
  const customer = await actor("CUS-REVIEW");
  const customerApi = apiFor(customer.context());
  const managerApi = apiFor(manager.context());
  const otherCustomer = apiFor((await actor("CUS-STD")).context());
  const pages = { pages: [customer, manager], labels: ["Khách", "Quản lý"] };

  const booking = await step(customer, "Chuẩn bị: khách có lịch sử không đến đặt sân (qua API), mở trang chờ duyệt", async () => {
    const data = await createOnlineBooking(customerApi, slot.date, slot.api);
    expect(data.status).toBe("PENDING_APPROVAL");
    await fullLoad(customer, `/bookings/result?bookingId=${data.bookingId}`);
    await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible();
    await expect(queueRow(manager, data.bookingCode)).toBeVisible({ timeout: 30_000 });
    return data;
  });

  await step(
    manager,
    "Bước 1: Quản lý bấm Từ chối, nhập lý do ⇒ đơn hủy và rời hàng chờ",
    async () => {
      await queueRow(manager, booking.bookingCode).getByRole("button", { name: "Từ chối" }).click();
      await manager.getByLabel("Lý do từ chối").fill("E2E: chi nhánh bảo trì sân vào giờ này");
      const reject = waitForPost(manager, `/api/bookings/${booking.bookingId}/reject`);
      await manager.getByRole("button", { name: "Xác nhận từ chối" }).click();
      const response = await reject;
      expect(response.status()).toBe(200);
      const data = (await envelope<ApprovalResponse>(response)).data;
      expect(data).toMatchObject({ approvalResult: "REJECTED", status: "CANCELLED", depositRate: null, depositAmount: null, depositSource: null });
      await expectToast(manager, "Đã từ chối đơn đặt sân và giải phóng sân.");
      await expect(queueRow(manager, booking.bookingCode)).toHaveCount(0);
    },
    pages,
  );

  await step(
    manager,
    "Bước 2: DB ghi hủy do chi nhánh, nhả sân, không giao dịch / hoàn tiền; màn nhân viên có tên người từ chối; TADSS ghi một lần từ chối",
    async () => {
      const row = await getBooking(booking.bookingId);
      expect(row.status).toBe("CANCELLED");
      expect(row.cancel_source).toBe("STAFF");
      expect(row.cancel_reason).toBe("APPROVAL_REJECTED");
      expect(row.cancelled_at).not.toBeNull();
      expect(await getActiveSlotLocks(booking.bookingId)).toHaveLength(0);
      expect(await getPayments(booking.bookingId)).toHaveLength(0);
      expect(await countRefunds(booking.bookingId)).toBe(0);
      const staffView = await managerApi.get<BookingDetail>(`/api/bookings/details/${booking.bookingId}`);
      expect(staffView).toMatchObject({ cancelSource: "STAFF", cancelReason: "APPROVAL_REJECTED", cancelledByName: run.users["MGR-A1"].fullName });
      expect(secondsBetween(parseBeDate(staffView.cancelledAt ?? ""), row.cancelled_at ?? new Date(0))).toBeLessThan(1);
      const decisionId = row.tadss_decision_id ?? "";
      const overrides = await getOverrides(decisionId);
      expect(overrides, "K-OVR(1)").toHaveLength(1);
      expect(overrides[0]).toMatchObject({ action: "REJECT", deposit_rate: null, deposit_amount: null, idempotency_key: `${decisionId}:REJECT` });
      expectOutcome(GROUP, { scenario: "E2E-03", bookingCode: booking.bookingCode, decisionId, outcome: "REJECTED" });
    },
    { screenshot: false },
  );

  await step(customer, "Bước 3: trang của khách tự đổi sang đã hủy, nhãn Không được nhận, không lộ tên Quản lý", async () => {
    await expect(customer.getByRole("heading", { name: "Đơn đặt sân đã bị hủy" })).toBeVisible({ timeout: 30_000 });
    await expect(customer.getByText(/Chi nhánh đã hủy/)).toBeVisible();
    await expect(customer.getByText(/Không được nhận/)).toBeVisible();
    await expect(customer.getByText(run.users["MGR-A1"].fullName)).toHaveCount(0);
    const detail = await customerApi.get<BookingDetail>(`/api/me/bookings/${booking.bookingId}`);
    expect(detail.cancelSource).toBe("STAFF");
    expect(detail.cancelledByName).toBeNull();
    expect(detail.cancelledAt).not.toBeNull();
  });

  await step(
    customer,
    "Bước 4–5: sân đã nhả ⇒ khách lịch sử sạch đặt đúng khung giờ đó được ngay (rồi tự hủy để dọn)",
    async () => {
      const again = await rebookAndCancel(otherCustomer, slot);
      expect(again.status).toBe("PENDING");
      expect(again.depositSource).toBe("TADSS");
    },
    { screenshot: false },
  );
});

// ===== E2E-04 =====

/**
 * Slot hôm nay cho E2E-04 kiểu tự nhiên (đặc tả E2E Mục 2.3): giờ bắt đầu − 120 phút − bây giờ ∈ [3; 10] phút, kết thúc trước 22:00.
 * Không có thì trả null (ngoài khung giờ đó, kịch bản rút hạn duyệt bằng SQL — plan F17 Mục 4, nhóm A).
 */
function naturalExpirySlot(): Slot | null {
  const now = vnMinutesNow();
  for (let start = 6 * 60; start + 60 <= 22 * 60; start += 30) {
    const lead = start - 120 - now;
    if (lead >= 3 && lead <= 10) return slotA(3, toHhmm(start), toHhmm(start + 60), vnDate(0));
  }
  return null;
}

test("E2E-04 @smoke — Quản lý không xử lý kịp: hệ thống tự hủy, không bao giờ tự duyệt, duyệt muộn bị chặn", async ({ actor }) => {
  test.setTimeout(10 * 60_000);
  loadGroup(GROUP);
  const natural = process.env.E2E_APPROVAL_EXPIRY === "sql" ? null : naturalExpirySlot();
  const slot = natural ?? slotA(3, "19:00", "20:00");
  test.info().annotations.push({
    type: "cách chạy",
    description: natural
      ? `Hết hạn tự nhiên: slot hôm nay ${slot.start}, hạn duyệt = giờ bắt đầu − 120 phút`
      : "Hết hạn bằng SQL: lúc chạy không có slot hôm nay cách hạn duyệt 3–10 phút, nên rút hạn duyệt của đơn còn 60 giây (handoff Mục 4.4)",
  });
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL);
  const customer = await actor("CUS-REVIEW");
  await fullLoad(customer, "/");
  const customerApi = apiFor(customer.context());
  const pages = { pages: [customer, manager], labels: ["Khách", "Quản lý"] };
  const seen = new Set<string>();

  let t0 = new Date();
  const booking = await step(customer, `Bước 1: khách có lịch sử không đến đặt ${slot.date} ${slot.start}–${slot.end} ⇒ đơn chờ duyệt`, async () => {
    await fillBookingWizard(customer, slot.ui);
    t0 = new Date();
    const data = created(await submitBooking(customer));
    expect(data.status).toBe("PENDING_APPROVAL");
    const row = await getBooking(data.bookingId);
    seen.add(row.status);
    const deadline = row.approval_expires_at ?? new Date(0);
    if (natural) {
      expect(secondsBetween(deadline, new Date(vnInstant(slot.date, slot.start).getTime() - 120 * 60_000)), "hạn duyệt = giờ bắt đầu − 120 phút").toBeLessThan(1);
    } else {
      expect(secondsBetween(deadline, new Date(t0.getTime() + 30 * 60_000))).toBeLessThan(90);
    }
    const decision = await kDec(row);
    expect(decision.status).toBe("NEED_APPROVAL");
    await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible();
    return data;
  });

  await step(
    manager,
    "Bước 2: Quản lý mở hộp thoại duyệt, nhập 30 % và lý do nhưng KHÔNG bấm gửi",
    async () => {
      await queueRow(manager, booking.bookingCode).getByRole("button", { name: "Duyệt" }).click({ timeout: 30_000 });
      await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
      await manager.getByLabel("Tỷ lệ cọc (%)").fill("30");
      await manager.getByLabel("Lý do duyệt").fill(REVIEW_REASON);
    },
    pages,
  );

  if (!natural) {
    await step(
      manager,
      "Rút hạn duyệt còn 60 giây bằng SQL (thay cho chờ 30 phút)",
      async () => shortenApprovalDeadline(booking.bookingId, 60),
      { screenshot: false },
    );
  }

  const cancelled = await step(
    manager,
    "Bước 3: quá hạn duyệt ⇒ trong vòng 2 phút hệ thống tự hủy đơn, nhả sân, đơn rời hàng chờ (hộp thoại vẫn mở)",
    async () => {
      const deadline = (await getBooking(booking.bookingId)).approval_expires_at ?? new Date();
      const limit = deadline.getTime() + 2 * 60_000 - Date.now();
      await expect
        .poll(
          async () => {
            const status = (await getBooking(booking.bookingId)).status;
            seen.add(status);
            return status;
          },
          { timeout: Math.max(limit, 10_000), intervals: [5_000] },
        )
        .toBe("CANCELLED");
      const row = await getBooking(booking.bookingId);
      expect(row.cancel_source).toBe("SYSTEM");
      expect(row.cancel_reason).toBe("APPROVAL_EXPIRED");
      expect((row.cancelled_at?.getTime() ?? 0) - deadline.getTime(), "hủy trong vòng 2 phút sau hạn").toBeLessThanOrEqual(2 * 60_000);
      expect((await getInvoice(booking.bookingId)).deposit_source).toBeNull();
      expect(await getActiveSlotLocks(booking.bookingId)).toHaveLength(0);
      expect(await getPayments(booking.bookingId)).toHaveLength(0);
      await expect(queueRow(manager, booking.bookingCode)).toHaveCount(0, { timeout: 30_000 });
      await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
      return row;
    },
    pages,
  );

  await step(manager, "Bước 4: Quản lý bấm gửi ở hộp thoại cũ ⇒ bị chặn vì đã hết hạn duyệt, hộp thoại đóng", async () => {
    const approve = waitForPost(manager, `/api/bookings/${booking.bookingId}/approve`);
    await manager.getByRole("button", { name: "Xác nhận duyệt" }).click();
    const response = await approve;
    expect(response.status()).toBe(409);
    expect((await envelope<ApprovalResponse>(response)).code).toBe("APPROVAL_EXPIRED");
    await expectToast(manager, "Đơn đã hết hạn duyệt và sẽ được hệ thống hủy tự động.");
    await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeHidden();
    expect(await getOverrides(cancelled.tadss_decision_id ?? ""), "K-OVR(0)").toHaveLength(0);
  });

  await step(customer, "Bước 5: khách thấy đơn đã hủy: Hệ thống tự hủy, chi nhánh chưa xác nhận kịp, chưa bị trừ tiền", async () => {
    await expect(customer.getByRole("heading", { name: "Đơn đặt sân đã bị hủy" })).toBeVisible({ timeout: 30_000 });
    await expect(customer.getByText(/Hệ thống tự hủy/)).toBeVisible();
    await expect(customer.getByText(/Chi nhánh chưa xác nhận kịp, bạn chưa bị trừ tiền/)).toBeVisible();
    const detail = await customerApi.get<BookingDetail>(`/api/me/bookings/${booking.bookingId}`);
    expect(detail).toMatchObject({ status: "CANCELLED", cancelReason: "APPROVAL_EXPIRED", cancelSource: "SYSTEM", cancelledByName: null });
    const deadline = (await getBooking(booking.bookingId)).approval_expires_at ?? new Date();
    expect(parseBeDate(detail.cancelledAt ?? "").getTime()).toBeGreaterThan(deadline.getTime() - 1_000);
  });

  await step(
    customer,
    "Bước 7: suốt kịch bản không lúc nào tự duyệt (không qua trạng thái chờ thanh toán, không cọc do Quản lý, không giao dịch)",
    async () => {
      expect([...seen].filter((s) => s === "PENDING")).toEqual([]);
      expect((await getInvoice(booking.bookingId)).deposit_source).not.toBe("MANAGER");
      expect(await getPayments(booking.bookingId)).toHaveLength(0);
      expectOutcome(GROUP, { scenario: "E2E-04", bookingCode: booking.bookingCode, decisionId: cancelled.tadss_decision_id ?? "", outcome: "APPROVAL_EXPIRED" });
    },
    { screenshot: false },
  );
});

// ===== E2E-14 =====

test("E2E-14 @smoke — Khách nhiều lần để hết hạn thanh toán bị từ chối ngay lúc đặt", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const slot = slotA(2, "19:00", "20:00");
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL);
  const customer = await actor("CUS-EXPIRY");
  await fullLoad(customer, "/");
  const otherCustomer = apiFor((await actor("CUS-STD")).context());

  await step(customer, "Bước 1: khách đặt sân ⇒ thông báo không nhận đơn, gợi ý chọn giờ khác; không nút thanh toán, không lộ lý do", async () => {
    await fillBookingWizard(customer, slot.ui);
    const result = await submitBooking(customer);
    expect(result.status).toBe(400);
    expect(result.code).toBe("BOOKING_REJECTED");
    expect(result.data).toBeNull();
    await expectToast(customer, "Rất tiếc, đơn đặt sân này không được chấp nhận");
    await expect(customer.getByRole("heading", { name: "Chọn sân và thời gian" })).toBeVisible();
    await expect(customer.getByText(/hết hạn thanh toán/i)).toHaveCount(0);
    await expect(customer).not.toHaveURL(/\/bookings\/result/);
  });

  const booking = await step(
    customer,
    "Bước 2–3: TADSS ghi quyết định từ chối đúng lý do; DB hủy đơn trước khi báo lỗi, không giữ sân, không giao dịch",
    async () => {
      const row = await latestBookingOf(run.users["CUS-EXPIRY"].id);
      const decision = await kDec(row);
      expect(decision).toMatchObject({ status: "REJECTED", reason_code: "REPEATED_PAYMENT_EXPIRY", deposit_rate: null, deposit_amount: null, approval_expires_at: null });
      expect(decision.strategy_version).toBe("2.2.0");
      expect(await getOverrides(decision.decision_id), "K-OVR(0)").toHaveLength(0);
      expect(row.status).toBe("CANCELLED");
      expect(row.cancel_reason).toBe("POLICY_REJECTED");
      expect(row.cancel_source).toBe("SYSTEM");
      expect(await getActiveSlotLocks(row.id)).toHaveLength(0);
      expect(await getPayments(row.id)).toHaveLength(0);
      expectOutcome(GROUP, { scenario: "E2E-14", bookingCode: row.booking_code, decisionId: decision.decision_id, outcome: "REJECTED" });
      return row;
    },
    { screenshot: false },
  );

  await step(customer, "Bước 3: lịch sử của khách có đơn này ở trạng thái đã hủy, không có nút thanh toán", async () => {
    await goTo(customer, "/bookings");
    const card = historyCard(customer, booking.booking_code);
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: "Thanh toán cọc" })).toHaveCount(0);
  });

  await step(manager, "Bước 4: hàng chờ của Quản lý không có đơn này", async () => {
    await expect(queueRow(manager, booking.booking_code)).toHaveCount(0);
  });

  await step(
    customer,
    "Bước 5: khách khác đặt đúng khung giờ đó được ngay (sân đã nhả), rồi tự hủy để dọn",
    async () => {
      const again = await rebookAndCancel(otherCustomer, slot);
      expect(again.status).toBe("PENDING");
    },
    { screenshot: false },
  );
});

// ===== Kiểm dồn cuối nhóm =====

test("K-OUT nhóm A @smoke — TADSS nhận đúng kết cục của các đơn đã kết thúc", async () => {
  test.setTimeout(15 * 60_000);
  const { outcomes } = loadGroup(GROUP);
  test.skip(outcomes.length === 0, "Không kịch bản nào của nhóm ghi được outcome kỳ vọng (các kịch bản trước đã hỏng)");
  // Job báo outcome 5 phút một lần; chờ tối đa 2 chu kỳ cộng biên tính từ bây giờ
  const deadline = Date.now() + 12 * 60_000;
  for (const expected of outcomes) {
    await test.step(`${expected.scenario} (${expected.bookingCode}): outcome ${expected.outcome}`, async () => {
      await expect
        .poll(async () => (await getOutcomes(expected.decisionId)).length, { timeout: Math.max(deadline - Date.now(), 10_000), intervals: [15_000] })
        .toBeGreaterThan(0);
      const rows = await getOutcomes(expected.decisionId);
      expect(rows.map((r) => r.outcome), "đúng một outcome").toEqual([expected.outcome]);
    });
  }
});

test("K-SC6 nhóm A @smoke — Bộ kiểm bất biến đơn đặt sân: 0 vi phạm", async () => {
  test.setTimeout(20 * 60_000);
  const report = await test.step("Chạy bộ kiểm SC6 của BE trên DB bản deploy cho khoảng thời gian của nhóm", async () => runSc6(GROUP, closedSc6Window(GROUP)));
  await test.info().attach("Kết quả K-SC6 nhóm A", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  test.info().annotations.push({ type: "K-SC6", description: `${report.status}: ${report.checkedBookings} đơn, ${report.checkedDecisions} quyết định, ${report.violations.length} vi phạm` });
  expect(report.violations, "không vi phạm").toEqual([]);
  expect(report.status).toBe("PASS");
});
