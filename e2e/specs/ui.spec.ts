// Nhóm U — phản ứng của giao diện ở các nhánh hiếm (danh mục FE-04…FE-08, FE-11, FE-12): duyệt 0 % (thanh toán tại quầy),
// lỗi kiểm dữ liệu từ BE dưới từng ô, mã lỗi hiếm khi duyệt, token hết hạn giữa phiên, tải lại khi tab được focus,
// khách bấm hủy khi đơn đã tới giờ chơi. Đơn thật trên hệ thống; nhánh lỗi không tạo được bằng dữ liệu thật thì chặn đúng
// request đó bằng `page.route` (trả đúng dạng body BE trả), rồi bỏ chặn và làm tiếp bằng request thật.
import type { Page, Request, Route } from "@playwright/test";
import { apiFor, cancelAsCustomer, cancelAsStaff, createOnlineBooking, rejectApproval, type BeApi, type OnlineBookingResult } from "../helpers/api";
import { expect, test } from "../helpers/actors";
import { getBooking, getInvoice, getPayments } from "../helpers/db";
import { closedSc6Window, loadGroup } from "../helpers/group";
import { fullLoad } from "../helpers/nav";
import { runSc6 } from "../helpers/sc6";
import { envelope, queueRow, slotOn, waitForPost, QUEUE_URL as QUEUE, type ApprovalResponse, type Slot } from "../helpers/scenario";
import { depositPercentText, moneyText, roundVnd, vnDate } from "../helpers/slots";
import { step } from "../helpers/step";
import { expectToast, toasts } from "../helpers/toasts";

const GROUP = "U";
/** Ngày riêng của nhóm (A 20, B 21, C 22, D 24) để không tranh sân với nhóm khác */
const FAR_DAYS = 25;
const QUEUE_URL = QUEUE.manager;
const PENDING_APPROVAL = "/api/bookings/pending-approval";
const REASON = "E2E: khách quen, đã gọi điện xác nhận";

/** Một sân thường của chi nhánh thử A (`index` 0…4 ⇒ "E2E Sân 1…5") */
function slotA(index: number, start: string, end: string): Slot {
  return slotOn("A", "standard", [index], start, end, vnDate(FAR_DAYS));
}

/** Đơn chờ duyệt mới của `CUS-REVIEW` (khách có 2 lần không đến) tạo qua API */
async function pendingApproval(api: BeApi, slot: Slot): Promise<OnlineBookingResult> {
  const booking = await createOnlineBooking(api, slot.date, slot.api);
  expect(booking.status, `đơn ${slot.date} ${slot.start} cần duyệt`).toBe("PENDING_APPROVAL");
  return booking;
}

/** Mở hộp thoại duyệt của đơn trên hàng chờ và điền sẵn, chưa gửi */
async function openApprove(page: Page, bookingCode: string, percent: string, reason = REASON): Promise<void> {
  await page.bringToFront();
  await queueRow(page, bookingCode).getByRole("button", { name: "Duyệt" }).click({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
  await page.getByLabel("Tỷ lệ cọc (%)").fill(percent);
  await page.getByLabel("Lý do duyệt").fill(reason);
}

const approveButton = (page: Page) => page.getByRole("button", { name: /Xác nhận duyệt|Đang xử lý/ });
const approvePath = (bookingId: string) => new RegExp(`/api/bookings/${bookingId}/approve$`);

/** Body lỗi dạng envelope của BE (`ExceptionMiddleware`) */
function failBody(code: string, message: string, errors: Record<string, string[]> | null = null): string {
  return JSON.stringify({ success: false, code, message, data: null, errors });
}

/**
 * Chặn đúng một lần gửi duyệt của đơn: trả `status` + body sau `delayMs`; trả hàm đọc body FE đã gửi.
 * Không dùng `{ times: 1 }`: Playwright tự gỡ route ngay sau lần dùng, request FE gửi đúng lúc đó (GET tải lại hàng chờ)
 * có thể bị giữ tới khi đóng trang. Route ở lại suốt test, các lần sau chuyển tiếp bằng `fallback`.
 */
async function stubApproveOnce(page: Page, bookingId: string, status: number, body: string, delayMs = 0): Promise<() => unknown> {
  let sent: unknown = null;
  let used = false;
  await page.route(approvePath(bookingId), async (route: Route) => {
    if (used) {
      await route.fallback();
      return;
    }
    used = true;
    sent = route.request().postDataJSON();
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({ status, contentType: "application/json; charset=utf-8", body });
  });
  return () => sent;
}

/** Chờ một lần FE gọi lại `GET` có `pathPart` (tải lại qua REST) */
function waitForGet(page: Page, pathPart: string, timeout = 15_000): Promise<Request> {
  return page.waitForRequest((r) => r.method() === "GET" && r.url().includes(pathPart), { timeout });
}

/** Lời đọc số đơn cho badge (`pageSize=1`), khác lời đọc danh sách hàng chờ (`pageSize=10`) */
function isBadgeCall(url: URL): boolean {
  return url.searchParams.get("pageSize") === "1";
}

/** Giả lập tab vừa được focus lại: trình duyệt bắn `visibilitychange` khi trang đang hiển thị */
async function refocusTab(page: Page): Promise<void> {
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
}

// ===== FE-04, FE-11: duyệt 0 % ⇒ thanh toán tại quầy =====

test("FE-04 FE-11 — Quản lý duyệt 0 %: đơn xác nhận ngay, trang kết quả của khách báo thanh toán tại quầy, không chuyển VNPay", async ({ actor }) => {
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  const customer = await actor("CUS-REVIEW");
  const managerApi = apiFor(manager.context());
  const booking = await pendingApproval(apiFor(customer.context()), slotA(0, "18:00", "19:00"));

  try {
    await fullLoad(manager, QUEUE_URL);
    const approval = await step(manager, "Bước 1: Quản lý duyệt mức cọc 0 % ⇒ BE xác nhận đơn ngay, không có hạn trả cọc", async () => {
      await openApprove(manager, booking.bookingCode, "0");
      await expect(manager.getByText("Số tiền cọc tối thiểu")).toHaveCount(0);
      const response = waitForPost(manager, `/api/bookings/${booking.bookingId}/approve`);
      await approveButton(manager).click();
      const res = await response;
      expect(res.status()).toBe(200);
      expect(JSON.parse(res.request().postData() ?? "{}")).toMatchObject({ depositRate: 0 });
      const data = (await envelope<ApprovalResponse>(res)).data;
      expect(data).toMatchObject({ approvalResult: "APPROVED", status: "CONFIRMED", depositSource: "MANAGER", depositRate: 0, expiresAt: null });
      await expectToast(manager, "Duyệt đơn đặt sân thành công");
      await expect(queueRow(manager, booking.bookingCode)).toHaveCount(0);
      return data;
    });

    await step(
      manager,
      "Bước 2: DB của BE — đơn CONFIRMED, chưa có giao dịch thanh toán nào",
      async () => {
        expect((await getBooking(booking.bookingId)).status).toBe("CONFIRMED");
        expect(await getPayments(booking.bookingId)).toHaveLength(0);
        expect(approval?.status).toBe("CONFIRMED");
      },
      { screenshot: false },
    );

    await step(customer, "Bước 3: trang kết quả của khách — thanh toán tại quầy, không có nút thanh toán cọc, không chuyển VNPay", async () => {
      const toVnPay: string[] = [];
      customer.on("request", (r) => {
        if (/vnpayment\.vn/.test(r.url())) toVnPay.push(r.url());
      });
      await fullLoad(customer, `/bookings/result?bookingId=${booking.bookingId}`);
      await expect(customer.getByRole("heading", { name: "Đặt sân thành công!" })).toBeVisible({ timeout: 30_000 });
      await expect(customer.getByText("Đặt sân thành công, vui lòng thanh toán tại quầy.")).toBeVisible();
      await expect(customer.getByText("Không yêu cầu cọc online")).toBeVisible();
      await expect(customer.getByRole("button", { name: "Thanh toán cọc ngay" })).toHaveCount(0);
      await expect(customer.getByRole("button", { name: "Hủy đơn đặt sân" })).toHaveCount(0);
      expect(toVnPay, "không chuyển sang VNPay").toEqual([]);
    });
  } finally {
    const status = (await getBooking(booking.bookingId)).status;
    if (status === "PENDING_APPROVAL") await rejectApproval(managerApi, booking.bookingId);
    else if (status === "CONFIRMED" || status === "PENDING") await cancelAsStaff(managerApi, booking.bookingId);
  }
});

// ===== FE-05: hộp thoại duyệt =====

test("FE-05 — Hộp thoại duyệt: kiểm dữ liệu trước khi gửi, lỗi VALIDATION_ERROR của BE hiện dưới từng ô, nút khóa khi đang gửi; 12,5 % gửi 0.125 và số cọc lấy từ BE", async ({
  actor,
}) => {
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  const customer = await actor("CUS-REVIEW");
  const managerApi = apiFor(manager.context());
  const customerApi = apiFor(customer.context());
  const booking = await pendingApproval(customerApi, slotA(1, "18:00", "19:00"));

  try {
    await fullLoad(manager, QUEUE_URL);
    await step(manager, "Bước 1: dữ liệu sai bị chặn ngay trên hộp thoại, không gửi request nào: 150 % (ô số giới hạn 0…100), lý do toàn khoảng trắng, cọc dưới 5.000 đ", async () => {
      const sent: string[] = [];
      manager.on("request", (r) => {
        if (r.method() === "POST" && approvePath(booking.bookingId).test(r.url())) sent.push(r.url());
      });
      const percent = manager.getByLabel("Tỷ lệ cọc (%)");
      await openApprove(manager, booking.bookingCode, "150");
      await approveButton(manager).click();
      expect(await percent.evaluate((el) => (el as HTMLInputElement).validity.rangeOverflow), "trình duyệt chặn 150 % (max 100)").toBe(true);
      await percent.fill("30");
      await manager.getByLabel("Lý do duyệt").fill("      ");
      await approveButton(manager).click();
      await expect(manager.getByText("Vui lòng nhập lý do duyệt.")).toBeVisible();
      await percent.fill("0.01");
      await manager.getByLabel("Lý do duyệt").fill(REASON);
      await approveButton(manager).click();
      await expect(manager.getByText("Số tiền cọc tối thiểu là 5.000 đ, hoặc chọn 0% để miễn cọc (thu tại quầy).")).toBeVisible();
      await manager.waitForTimeout(1_000);
      expect(sent, "không gửi BE khi dữ liệu sai").toEqual([]);
    });

    const sentBody = await step(manager, "Bước 2: nhập 12,5 % ⇒ BE trả VALIDATION_ERROR (chặn giả) ⇒ nút khóa lúc chờ, lỗi hiện dưới đúng ô, giữ nguyên giá trị đã nhập", async () => {
      await manager.getByLabel("Tỷ lệ cọc (%)").fill("12.5");
      await manager.getByLabel("Lý do duyệt").fill(`  ${REASON}  `);
      const sent = await stubApproveOnce(
        manager,
        booking.bookingId,
        400,
        failBody("VALIDATION_ERROR", "E2E: dữ liệu duyệt không hợp lệ", {
          DepositRate: ["E2E: BE báo lỗi mức cọc"],
          Reason: ["E2E: BE báo lỗi lý do"],
        }),
        2_000,
      );
      await approveButton(manager).click();
      await expect(manager.getByRole("button", { name: "Đang xử lý..." })).toBeDisabled();
      await expect(manager.getByLabel("Tỷ lệ cọc (%)")).toBeDisabled();
      // Lỗi dưới từng ô theo khóa errors.DepositRate / errors.Reason; thông báo chung đầu hộp thoại là lỗi kiểm dữ liệu đầu tiên
      // (apiParser ưu tiên câu trong errors hơn message của envelope)
      await expect(manager.locator("p.text-red-500", { hasText: "E2E: BE báo lỗi mức cọc" })).toBeVisible({ timeout: 15_000 });
      await expect(manager.locator("p.text-red-500", { hasText: "E2E: BE báo lỗi lý do" })).toBeVisible();
      await expect(manager.locator("p.text-sm.font-medium", { hasText: "E2E: BE báo lỗi mức cọc" })).toBeVisible();
      await expect(manager.getByLabel("Tỷ lệ cọc (%)")).toHaveValue("12.5");
      await expect(approveButton(manager)).toBeEnabled();
      return sent();
    });

    await step(
      manager,
      "Bước 3: body FE gửi — 12,5 % thành depositRate 0.125 (không làm tròn), lý do đã bỏ khoảng trắng hai đầu",
      async () => {
        expect(sentBody).toEqual({ depositRate: 0.125, reason: REASON });
      },
      { screenshot: false },
    );

    const approved = await step(manager, "Bước 4: bỏ chặn, bấm duyệt lại ⇒ BE thật nhận 0.125, số cọc do BE tính", async () => {
      const response = waitForPost(manager, `/api/bookings/${booking.bookingId}/approve`);
      await approveButton(manager).click();
      const res = await response;
      expect(res.status()).toBe(200);
      expect(JSON.parse(res.request().postData() ?? "{}")).toEqual({ depositRate: 0.125, reason: REASON });
      const data = (await envelope<ApprovalResponse>(res)).data;
      const total = Number((await getInvoice(booking.bookingId)).final_total);
      expect(data).toMatchObject({ approvalResult: "APPROVED", status: "PENDING", depositSource: "MANAGER", depositRate: 0.125, depositAmount: roundVnd(total * 0.125) });
      await expectToast(manager, "Duyệt đơn đặt sân thành công");
      return { deposit: data?.depositAmount ?? -1, total };
    });

    await step(customer, "Bước 5: trang của khách hiện đúng 12,5 % và số cọc BE trả, có nút thanh toán cọc", async () => {
      await fullLoad(customer, `/bookings/result?bookingId=${booking.bookingId}`);
      await expect(customer.getByText(`Tiền cọc (${depositPercentText(0.125)})`)).toBeVisible({ timeout: 30_000 });
      await expect(customer.getByText(moneyText(approved.deposit)).first()).toBeVisible();
      await expect(customer.getByRole("button", { name: "Thanh toán cọc ngay" })).toBeVisible();
    });
  } finally {
    const status = (await getBooking(booking.bookingId)).status;
    if (status === "PENDING_APPROVAL") await rejectApproval(managerApi, booking.bookingId);
    else if (status === "PENDING") await cancelAsCustomer(customerApi, booking.bookingId);
  }
});

// ===== FE-06: mã lỗi hiếm khi duyệt =====

interface CodeCase {
  label: string;
  status: number;
  code: string;
  /** Câu FE phải hiện (toast hoặc trong hộp thoại) */
  text: string | RegExp;
  /** Báo và tải lại hàng chờ, đóng hộp thoại (true) hay báo ngay trong hộp thoại (false) */
  reload: boolean;
}

const RARE_CODES: CodeCase[] = [
  {
    label: "APPROVAL_DECISION_NOT_FOUND (không tìm thấy quyết định cọc)",
    status: 409,
    code: "APPROVAL_DECISION_NOT_FOUND",
    text: "Không tìm thấy quyết định cọc của đơn; đơn sẽ tự hủy khi hết hạn duyệt, vui lòng báo quản trị.",
    reload: true,
  },
  { label: "BOOKING_NOT_PENDING_APPROVAL (đơn không còn chờ duyệt)", status: 409, code: "BOOKING_NOT_PENDING_APPROVAL", text: "Đơn không còn ở trạng thái chờ duyệt.", reload: true },
  { label: "FORBIDDEN theo envelope (đơn chi nhánh khác)", status: 403, code: "FORBIDDEN", text: "Bạn không có quyền xử lý đơn của chi nhánh này.", reload: false },
];

/** Gửi duyệt với BE trả `c` (chặn giả) và kiểm phản ứng của FE */
async function expectRareCode(manager: Page, booking: OnlineBookingResult, c: CodeCase): Promise<void> {
  await openApprove(manager, booking.bookingCode, "30");
  await stubApproveOnce(manager, booking.bookingId, c.status, failBody(c.code, `E2E: BE trả ${c.code}`));
  const reloaded = c.reload ? waitForGet(manager, PENDING_APPROVAL) : null;
  await approveButton(manager).click();
  if (c.reload) {
    await expectToast(manager, c.text);
    await reloaded;
    await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toHaveCount(0);
  } else {
    await expect(manager.getByText(c.text)).toBeVisible({ timeout: 15_000 });
    await manager.getByRole("button", { name: "Hủy bỏ" }).click();
  }
}

test("FE-06 — Mã lỗi hiếm khi duyệt: không tìm thấy quyết định cọc, đơn không còn chờ duyệt, không có quyền, lỗi 500 chung", async ({ actor }) => {
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  const managerApi = apiFor(manager.context());
  const booking = await pendingApproval(apiFor((await actor("CUS-REVIEW")).context()), slotA(2, "18:00", "19:00"));

  try {
    await fullLoad(manager, QUEUE_URL);
    for (const [i, c] of RARE_CODES.entries()) {
      await step(manager, `Bước ${i + 1}: BE trả ${c.label} ⇒ ${c.reload ? "báo và tải lại hàng chờ" : "báo ngay trong hộp thoại"}`, async () => {
        await expectRareCode(manager, booking, c);
      });
    }

    await step(manager, `Bước ${RARE_CODES.length + 1}: BE trả 500 kèm câu kỹ thuật ⇒ FE hiện thông báo lỗi chung, không lộ câu của BE, giữ hộp thoại`, async () => {
      await openApprove(manager, booking.bookingCode, "30");
      await stubApproveOnce(manager, booking.bookingId, 500, failBody("INTERNAL_ERROR", "E2E: NullReferenceException at BookingApprovalService"));
      await approveButton(manager).click();
      const dialog = manager.getByRole("dialog");
      await expect(dialog.getByText(/l[ỗo]i h[ệe] th[ốo]ng/i)).toBeVisible({ timeout: 15_000 });
      await expect(manager.getByText("NullReferenceException", { exact: false })).toHaveCount(0);
      const shown = (await dialog.getByText(/l[ỗo]i h[ệe] th[ốo]ng/i).first().innerText()).trim();
      test.info().annotations.push({ type: "Thông báo lỗi 500", description: shown });
      await manager.getByRole("button", { name: "Hủy bỏ" }).click();
    });

    await step(
      manager,
      `Bước ${RARE_CODES.length + 2}: sau các lỗi giả, đơn vẫn chờ duyệt (không có request thật nào tới BE)`,
      async () => {
        expect((await getBooking(booking.bookingId)).status).toBe("PENDING_APPROVAL");
      },
      { screenshot: false },
    );
  } finally {
    if ((await getBooking(booking.bookingId)).status === "PENDING_APPROVAL") await rejectApproval(managerApi, booking.bookingId);
  }
});

test("FE-06 — Đơn không còn tồn tại (NOT_FOUND) khi duyệt: FE báo và tải lại hàng chờ", async ({ actor }) => {
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  const managerApi = apiFor(manager.context());
  const booking = await pendingApproval(apiFor((await actor("CUS-REVIEW")).context()), slotA(2, "19:00", "20:00"));

  try {
    await fullLoad(manager, QUEUE_URL);
    await step(manager, "Bước 1: BE trả 404 NOT_FOUND ⇒ FE báo cho Quản lý, đóng hộp thoại và tải lại hàng chờ", async () => {
      await openApprove(manager, booking.bookingCode, "30");
      await stubApproveOnce(manager, booking.bookingId, 404, failBody("NOT_FOUND", "Không tìm thấy đơn đặt sân"));
      const reloaded = waitForGet(manager, PENDING_APPROVAL).then(
        () => true,
        () => false,
      );
      await approveButton(manager).click();
      await expect(manager.getByText("Không tìm thấy đơn đặt sân").first()).toBeVisible({ timeout: 15_000 });
      expect(await reloaded, "FE tải lại hàng chờ sau NOT_FOUND").toBe(true);
      await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" }), "hộp thoại đóng sau NOT_FOUND").toHaveCount(0);
    });
  } finally {
    if ((await getBooking(booking.bookingId)).status === "PENDING_APPROVAL") await rejectApproval(managerApi, booking.bookingId);
  }
});

// ===== FE-07: token hết hạn giữa phiên =====

test("FE-07 — Token hết hạn giữa phiên: 401 ngoài envelope ⇒ FE tự đổi token đúng một lần rồi tải lại hàng chờ, không đẩy về trang đăng nhập", async ({
  actor,
}) => {
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL);
  await expect(manager.getByRole("heading", { name: /Duyệt cọc|Đơn chờ duyệt/ }).first()).toBeVisible({ timeout: 30_000 });

  await step(manager, "Bước 1: BE trả 401 { message: \"Unauthorized\" } cho lần đọc hàng chờ kế tiếp ⇒ FE gọi refresh một lần, đọc lại thành công", async () => {
    const refreshes: string[] = [];
    manager.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/api/auth/refresh")) refreshes.push(r.url());
    });
    let stubbed = 0;
    await manager.route(
      (url) => url.pathname === PENDING_APPROVAL && !isBadgeCall(url),
      async (route) => {
        stubbed++;
        await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ message: "Unauthorized", detail: "E2E: token hết hạn" }) });
      },
      { times: 1 },
    );
    const refreshed = manager.waitForResponse((r) => r.url().includes("/api/auth/refresh") && r.request().method() === "POST");
    const reread = manager.waitForResponse((r) => new URL(r.url()).pathname === PENDING_APPROVAL && !isBadgeCall(new URL(r.url())) && r.status() === 200);
    await refocusTab(manager);
    expect((await refreshed).status()).toBe(200);
    expect((await reread).status()).toBe(200);
    expect(stubbed).toBe(1);
    await manager.waitForTimeout(1_000);
    expect(refreshes, "đổi token đúng một lần").toHaveLength(1);
    expect(new URL(manager.url()).pathname).toBe(QUEUE_URL);
    await expect(toasts(manager).filter({ hasText: /phiên|đăng nhập/i })).toHaveCount(0);
  });
});

// ===== FE-08: tải lại khi tab được focus =====

test("FE-08 — Tab được focus lại: hàng chờ, badge và trang chờ của khách tự tải lại qua REST, thấy trạng thái mới dù bỏ lỡ sự kiện realtime", async ({ actor }) => {
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  const customer = await actor("CUS-REVIEW");
  const managerApi = apiFor(manager.context());
  const customerApi = apiFor(customer.context());
  const booking = await pendingApproval(customerApi, slotA(3, "18:00", "19:00"));

  try {
    await fullLoad(manager, QUEUE_URL);
    await fullLoad(customer, `/bookings/result?bookingId=${booking.bookingId}`);
    await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible({ timeout: 30_000 });

    await step(manager, "Bước 1: tab hàng chờ được focus lại ⇒ gọi lại GET hàng chờ và GET số đơn của badge", async () => {
      const list = waitForGet(manager, PENDING_APPROVAL);
      const badge = manager.waitForRequest((r) => r.method() === "GET" && r.url().includes(PENDING_APPROVAL) && isBadgeCall(new URL(r.url())));
      await refocusTab(manager);
      await list;
      await badge;
      await expect(queueRow(manager, booking.bookingCode)).toBeVisible();
    });

    await step(customer, "Bước 2: khách mất kết nối realtime, Quản lý từ chối đơn; tab của khách focus lại ⇒ đọc lại đơn qua REST và thấy đơn bị từ chối", async () => {
      await customer.evaluate(() => {
        // Chặn mọi gói tin realtime tới trang: giữ WebSocket mở nhưng bỏ sự kiện nhận được
        const proto = WebSocket.prototype as WebSocket & { __e2eMuted?: boolean };
        if (!proto.__e2eMuted) {
          const add = proto.addEventListener;
          proto.addEventListener = function (this: WebSocket, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
            if (type === "message") return;
            add.call(this, type, listener, options);
          };
          Object.defineProperty(proto, "onmessage", { set: () => undefined, get: () => null, configurable: true });
          proto.__e2eMuted = true;
        }
      });
      await rejectApproval(managerApi, booking.bookingId, "E2E: kiểm tải lại khi focus");
      const reread = waitForGet(customer, `/api/me/bookings/${booking.bookingId}`);
      await refocusTab(customer);
      await reread;
      await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toHaveCount(0, { timeout: 15_000 });
      expect((await getBooking(booking.bookingId)).status).toBe("CANCELLED");
    });
  } finally {
    if ((await getBooking(booking.bookingId)).status === "PENDING_APPROVAL") await rejectApproval(managerApi, booking.bookingId);
  }
});

// ===== FE-12: hủy khi đơn đã tới giờ chơi =====

test("FE-12 — Khách bấm hủy khi đơn đã tới giờ chơi: BE trả BOOKING_ALREADY_STARTED ⇒ FE hiện đúng thông điệp, đơn giữ nguyên", async ({ actor }) => {
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  const customer = await actor("CUS-REVIEW");
  const managerApi = apiFor(manager.context());
  const booking = await pendingApproval(apiFor(customer.context()), slotA(4, "18:00", "19:00"));
  const cancelPath = new RegExp(`/api/me/bookings/${booking.bookingId}/cancel$`);

  try {
    await fullLoad(customer, `/bookings/result?bookingId=${booking.bookingId}`);
    await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible({ timeout: 30_000 });

    await step(customer, "Bước 1: BE trả 400 BOOKING_ALREADY_STARTED (chặn giả) ⇒ toast \"Đơn đã tới giờ chơi, không thể tự hủy…\", đơn vẫn chờ duyệt", async () => {
      await customer.route(
        cancelPath,
        async (route) => {
          await route.fulfill({ status: 400, contentType: "application/json; charset=utf-8", body: failBody("BOOKING_ALREADY_STARTED", "E2E: đơn đã bắt đầu") });
        },
        { times: 1 },
      );
      await customer.getByRole("button", { name: "Hủy đơn đặt sân" }).click();
      await customer.getByRole("button", { name: "Hủy đơn ngay" }).click();
      await expectToast(customer, "Đơn đã tới giờ chơi, không thể tự hủy. Vui lòng liên hệ chi nhánh.");
      await expect(toasts(customer).filter({ hasText: "E2E: đơn đã bắt đầu" })).toHaveCount(0);
      expect((await getBooking(booking.bookingId)).status).toBe("PENDING_APPROVAL");
    });

    await step(customer, "Bước 2: bỏ chặn, khách hủy lại ⇒ BE thật hủy đơn, trang đổi sang đã hủy", async () => {
      const dialogOpen = await customer.getByRole("button", { name: "Hủy đơn ngay" }).isVisible();
      if (!dialogOpen) await customer.getByRole("button", { name: "Hủy đơn đặt sân" }).click();
      const response = waitForPost(customer, `/api/me/bookings/${booking.bookingId}/cancel`);
      await customer.getByRole("button", { name: "Hủy đơn ngay" }).click();
      expect((await response).ok()).toBe(true);
      await expectToast(customer, "Đã hủy đơn đặt sân thành công");
      expect((await getBooking(booking.bookingId)).status).toBe("CANCELLED");
    });
  } finally {
    if ((await getBooking(booking.bookingId)).status === "PENDING_APPROVAL") await rejectApproval(managerApi, booking.bookingId);
  }
});

// ===== K-SC6 =====

test("K-SC6 nhóm U — Bộ kiểm bất biến đơn đặt sân: 0 vi phạm", async () => {
  test.setTimeout(20 * 60_000);
  const report = await test.step("Chạy bộ kiểm SC6 của BE trên DB bản deploy cho khoảng thời gian của nhóm", async () => runSc6(GROUP, closedSc6Window(GROUP)));
  await test.info().attach("Kết quả K-SC6 nhóm U", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  test.info().annotations.push({ type: "K-SC6", description: `${report.status}: ${report.checkedBookings} đơn, ${report.checkedDecisions} quyết định, ${report.violations.length} vi phạm` });
  expect(report.violations, "không vi phạm").toEqual([]);
  expect(report.status).toBe("PASS");
});
