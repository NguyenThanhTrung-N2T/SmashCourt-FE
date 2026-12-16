// Nhóm B — duyệt cọc (plan F17 Mục 4; đặc tả E2E Mục 5): E2E-07 (hai người cùng duyệt), E2E-08 (phạm vi chi nhánh),
// E2E-10 (hàng chờ realtime, mất kết nối SignalR), E2E-12 (bấm duyệt lần hai từ tab cũ), E2E-13 (đặt tại quầy không qua TADSS),
// E2E-23 (mức cọc lẻ 7,15 %, trả rồi hủy); cuối nhóm kiểm K-SC6 cho cả khoảng thời gian của nhóm.
// Đơn chờ duyệt do `CUS-REVIEW` đặt (điều kiện N2) trừ E2E-23 (`CUS-SLV`, điều kiện N1: F ≥ 2.000.000 đ). Đơn thừa dọn bằng hủy / từ chối (đặc tả Mục 4.6).
import type { Page, Response, WebSocketRoute } from "@playwright/test";
import { apiFor, cancelAsCustomer, cancelAsStaff, createOnlineBooking, rawRequest, rejectApproval, type BeApi, type OnlineBookingResult } from "../helpers/api";
import { expect, test } from "../helpers/actors";
import { interceptVnPay, selectSlot } from "../helpers/booking-ui";
import { countDecisions, getBooking, getInvoice, getOverrides, getPayments, getRefunds } from "../helpers/db";
import { closedSc6Window, loadGroup } from "../helpers/group";
import { fullLoad, goTo } from "../helpers/nav";
import { runSc6 } from "../helpers/sc6";
import {
  envelope,
  historyCard,
  kDec,
  num,
  queueRow,
  slotOn,
  tadssOverrideRequests,
  waitForPost,
  QUEUE_URL,
  type ApprovalResponse,
  type BookingDetail,
  type Slot,
} from "../helpers/scenario";
import { moneyText, roundVnd, vnDate } from "../helpers/slots";
import { step } from "../helpers/step";
import { expectRecordedToast, expectToast, recordedToasts, recordToasts } from "../helpers/toasts";
import { payFake } from "../helpers/vnpay";
import { loadRun, type Alias } from "../setup/env";

const GROUP = "B";
/** Nhóm B đặt slot 21 ngày tới (nhóm A dùng 20 ngày tới) để hai nhóm không tranh sân khi chạy liền nhau */
const FAR_DAYS = 21;
const PENDING_APPROVAL = "/api/bookings/pending-approval";
const ALREADY_RESOLVED_TOAST = "Đơn này đã được xử lý trước đó.";
const HIGH_VALUE_THRESHOLD = 2_000_000;

function slotA(index: number, start: string, end: string): Slot {
  return slotOn("A", "standard", [index], start, end, vnDate(FAR_DAYS));
}

function slotB(index: number, start: string, end: string): Slot {
  return slotOn("B", "standard", [index], start, end, vnDate(FAR_DAYS));
}

/** Một dòng của `GET /api/bookings/pending-approval` — chỉ các trường kịch bản đối chiếu */
interface QueueItem {
  bookingId: string;
  bookingCode: string;
  branchId: string;
  finalTotal: number;
}

interface QueuePage {
  items: QueueItem[];
  totalItems: number;
}

/** Mã mọi đơn trong hàng chờ mà phiên `api` thấy (BE giới hạn 50 đơn / trang nên đọc lần lượt từng trang) */
async function queueCodes(api: BeApi, branchId?: string): Promise<string[]> {
  const codes: string[] = [];
  for (let pageNo = 1; ; pageNo++) {
    const query = new URLSearchParams({ page: String(pageNo), pageSize: "50" });
    if (branchId) query.set("branchId", branchId);
    const page = await api.get<QueuePage>(`${PENDING_APPROVAL}?${query.toString()}`);
    codes.push(...page.items.map((item) => item.bookingCode));
    if (page.items.length === 0 || codes.length >= page.totalItems) return codes;
  }
}

/** Đơn chờ duyệt mới của `CUS-REVIEW` (qua API) */
async function pendingApproval(api: BeApi, slot: Slot): Promise<OnlineBookingResult> {
  const booking = await createOnlineBooking(api, slot.date, slot.api);
  expect(booking.status, `đơn ${slot.date} ${slot.start} cần duyệt`).toBe("PENDING_APPROVAL");
  return booking;
}

type Action = "approve" | "reject";

/** Mở hộp thoại duyệt / từ chối của đơn trên trang hàng chờ và điền sẵn, chưa gửi */
async function openDialog(page: Page, bookingCode: string, action: Action, reason: string, percent?: string): Promise<void> {
  await page.bringToFront();
  await queueRow(page, bookingCode)
    .getByRole("button", { name: action === "approve" ? "Duyệt" : "Từ chối" })
    .click({ timeout: 30_000 });
  if (action === "approve") {
    await expect(page.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
    await page.getByLabel("Tỷ lệ cọc (%)").fill(percent ?? "30");
    await page.getByLabel("Lý do duyệt").fill(reason);
  } else {
    await expect(page.getByRole("heading", { name: "Từ chối đơn đặt sân" })).toBeVisible();
    await page.getByLabel("Lý do từ chối").fill(reason);
  }
}

/** Bấm gửi ở hộp thoại đang mở, trả response của BE */
async function submitDialog(page: Page, bookingId: string, action: Action): Promise<Response> {
  const response = waitForPost(page, `/api/bookings/${bookingId}/${action}`);
  await page.getByRole("button", { name: action === "approve" ? "Xác nhận duyệt" : "Xác nhận từ chối" }).click();
  return response;
}

/** Chủ chỉ xem chi nhánh `branchId` trên hàng chờ (ảnh chụp chỉ lấy ở trạng thái đã lọc, đặc tả Mục 3.5) */
async function ownerFilter(page: Page, branchId: string): Promise<void> {
  const select = page.locator("select").filter({ has: page.locator(`option[value="${branchId}"]`) });
  const reloaded = page.waitForResponse((r) => r.url().includes(PENDING_APPROVAL) && r.url().includes(`branchId=${branchId}`));
  await select.selectOption(branchId);
  await reloaded;
}

/** Số trên badge của mục "Duyệt cọc" ở menu Quản lý (không có badge = 0) */
async function badgeCount(page: Page): Promise<number> {
  const text = (await page.locator(`a[href="${QUEUE_URL.manager}"]`).first().innerText()).trim();
  const match = /(\d+)\+?$/.exec(text);
  return match ? Number(match[1]) : 0;
}

// ===== E2E-07 =====

test("E2E-07 — Quản lý và Chủ cùng gửi duyệt một đơn: đúng một người thành công, người kia báo đã xử lý", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const manager = await actor("MGR-A1");
  await recordToasts(manager);
  await fullLoad(manager, QUEUE_URL.manager);
  const owner = await actor("OWNER-1");
  await recordToasts(owner);
  await fullLoad(owner, QUEUE_URL.owner);
  await ownerFilter(owner, run.branches.A.id);
  const customerApi = apiFor((await actor("CUS-REVIEW")).context());
  const pages = { pages: [manager, owner], labels: ["Quản lý A", "Chủ"] };
  const actors: Record<"manager" | "owner", { page: Page; alias: Alias }> = {
    manager: { page: manager, alias: "MGR-A1" },
    owner: { page: owner, alias: "OWNER-1" },
  };

  const rounds: { slot: Slot; owner: Action }[] = [
    { slot: slotA(0, "18:00", "19:00"), owner: "approve" },
    { slot: slotA(0, "19:00", "20:00"), owner: "reject" },
  ];

  for (const [index, round] of rounds.entries()) {
    const label = index === 0 ? "Lượt 1 (cả hai duyệt)" : "Lượt 2 (Quản lý duyệt, Chủ từ chối)";
    const booking = await step(manager, `${label} — chuẩn bị: khách có lịch sử không đến đặt đơn chờ duyệt; cả hai trang thấy đơn`, async () => {
      const data = await pendingApproval(customerApi, round.slot);
      await expect(queueRow(manager, data.bookingCode)).toBeVisible({ timeout: 30_000 });
      await expect(queueRow(owner, data.bookingCode)).toBeVisible({ timeout: 30_000 });
      return data;
    }, pages);

    await step(manager, `${label} — bước 1: Quản lý nhập 30 % + lý do R1; Chủ ${round.owner === "approve" ? "nhập 40 % + lý do R2" : "nhập lý do từ chối"}`, async () => {
      await openDialog(manager, booking.bookingCode, "approve", "E2E R1: Quản lý A duyệt, khách đã gọi xác nhận", "30");
      await openDialog(owner, booking.bookingCode, round.owner, "E2E R2: Chủ sân xử lý đơn của khách quen", "40");
    }, pages);

    const outcome = await step(manager, `${label} — bước 2–3: hai người bấm gửi cùng lúc ⇒ một 200, một 409 đã xử lý; người thua thấy thông báo, hộp thoại đóng`, async () => {
      const [managerResponse, ownerResponse] = await Promise.all([
        submitDialog(manager, booking.bookingId, "approve"),
        submitDialog(owner, booking.bookingId, round.owner),
      ]);
      const statuses = [managerResponse.status(), ownerResponse.status()];
      expect([...statuses].sort(), "đúng một 200 và một 409").toEqual([200, 409]);
      const winner = managerResponse.status() === 200 ? "manager" : "owner";
      const loser = winner === "manager" ? "owner" : "manager";
      const loserResponse = winner === "manager" ? ownerResponse : managerResponse;
      expect((await envelope<ApprovalResponse>(loserResponse)).code).toBe("APPROVAL_ALREADY_RESOLVED");
      const winnerAction: Action = winner === "manager" ? "approve" : round.owner;
      // Toast tự tắt sau 4 giây mà hai response về lệch nhau: kiểm bằng bộ ghi toast
      await expectRecordedToast(actors[loser].page, ALREADY_RESOLVED_TOAST);
      await expectRecordedToast(actors[winner].page, winnerAction === "approve" ? "Duyệt đơn đặt sân thành công" : "Đã từ chối đơn đặt sân và giải phóng sân.");
      for (const side of [manager, owner]) {
        await expect(side.getByRole("heading", { name: /^(Duyệt|Từ chối) đơn đặt sân$/ })).toBeHidden();
        await expect(queueRow(side, booking.bookingCode), "đơn rời hàng chờ ở cả hai trang").toHaveCount(0, { timeout: 30_000 });
      }
      test.info().annotations.push({ type: label, description: `${actors[winner].alias} thắng (${winnerAction}), ${actors[loser].alias} nhận 409` });
      return { winner: actors[winner].alias, action: winnerAction, rate: winner === "manager" ? 0.3 : 0.4 };
    }, pages);

    await step(manager, `${label} — bước 4: DB và TADSS khớp người thắng, đúng một override, duyệt không tạo giao dịch`, async () => {
      const row = await getBooking(booking.bookingId);
      const invoice = await getInvoice(booking.bookingId);
      const decisionId = row.tadss_decision_id ?? "";
      const overrides = await getOverrides(decisionId);
      expect(overrides, "K-OVR(1)").toHaveLength(1);
      expect(overrides[0].actor_id.toLowerCase()).toBe(run.users[outcome.winner].id.toLowerCase());
      expect(row.approval_resolved_by?.toLowerCase()).toBe(run.users[outcome.winner].id.toLowerCase());
      expect(await getPayments(booking.bookingId), "duyệt / từ chối không tạo giao dịch").toHaveLength(0);
      if (outcome.action === "approve") {
        expect(row.status).toBe("PENDING");
        expect(invoice.deposit_source).toBe("MANAGER");
        expect(num(invoice.deposit_rate)).toBe(outcome.rate);
        expect(overrides[0].action).toBe("APPROVE");
        expect(num(overrides[0].deposit_rate)).toBe(outcome.rate);
        expect(num(overrides[0].deposit_amount)).toBe(roundVnd(Number(invoice.final_total) * outcome.rate));
      } else {
        expect(row.status).toBe("CANCELLED");
        expect(row.cancel_reason).toBe("APPROVAL_REJECTED");
        expect(overrides[0].action).toBe("REJECT");
      }
    }, { screenshot: false });

    if (outcome.action === "approve") {
      await step(manager, `${label} — dọn: khách hủy đơn đã duyệt (chưa trả)`, async () => {
        await cancelAsCustomer(customerApi, booking.bookingId);
        expect((await getBooking(booking.bookingId)).status).toBe("CANCELLED");
      }, { screenshot: false });
    }
  }
});

// ===== E2E-08 =====

test("E2E-08 — Phạm vi chi nhánh: Quản lý chỉ thấy và xử lý đơn của chi nhánh mình, Chủ thấy mọi chi nhánh", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const { A, B } = run.branches;
  const customerApi = apiFor((await actor("CUS-REVIEW")).context());
  const managerA = await actor("MGR-A1");
  const managerAApi = apiFor(managerA.context());
  const managerB = await actor("MGR-B1");
  const managerBApi = apiFor(managerB.context());
  const reason = "E2E: kiểm phạm vi chi nhánh, đơn thử";

  const { bA, bB } = await step(managerA, "Chuẩn bị: khách có lịch sử không đến đặt bA ở chi nhánh A, bB ở chi nhánh B (đều chờ duyệt)", async () => ({
    bA: await pendingApproval(customerApi, slotA(1, "18:00", "19:00")),
    bB: await pendingApproval(customerApi, slotB(0, "18:00", "19:00")),
  }), { screenshot: false });

  await step(managerA, "Bước 1: Quản lý A mở hàng chờ ⇒ có bA, không có bB, không có bộ chọn chi nhánh", async () => {
    await fullLoad(managerA, QUEUE_URL.manager);
    await expect(queueRow(managerA, bA.bookingCode)).toBeVisible({ timeout: 30_000 });
    await expect(queueRow(managerA, bB.bookingCode)).toHaveCount(0);
    await expect(managerA.getByText("Lọc theo chi nhánh")).toHaveCount(0);
    for (const branchId of [undefined, A.id]) {
      const codes = await queueCodes(managerAApi, branchId);
      expect(codes).toContain(bA.bookingCode);
      expect(codes).not.toContain(bB.bookingCode);
    }
  });

  await step(managerA, "Bước 2–3: Quản lý A gọi API hàng chờ của chi nhánh B và duyệt bB ⇒ 403 FORBIDDEN; bB không đổi, TADSS không có override", async () => {
    const list = await managerAApi.raw("GET", `${PENDING_APPROVAL}?branchId=${B.id}`);
    expect(list.status).toBe(403);
    expect(list.body?.code).toBe("FORBIDDEN");
    const approve = await managerAApi.raw("POST", `/api/bookings/${bB.bookingId}/approve`, { depositRate: 0.3, reason });
    expect(approve.status).toBe(403);
    expect(approve.body?.code).toBe("FORBIDDEN");
    const row = await getBooking(bB.bookingId);
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.approval_result).toBeNull();
    expect(await getOverrides(row.tadss_decision_id ?? ""), "K-OVR(0) cho bB").toHaveLength(0);
  }, { screenshot: false });

  const bB2 = await step(managerB, "Bước 4: hai trang Quản lý đang mở, khách đặt bB2 ở chi nhánh B ⇒ chỉ trang Quản lý B hiện đơn mới", async () => {
    await fullLoad(managerB, QUEUE_URL.manager);
    await expect(queueRow(managerB, bB.bookingCode)).toBeVisible({ timeout: 30_000 });
    const data = await pendingApproval(customerApi, slotB(0, "19:00", "20:00"));
    await expect(queueRow(managerB, data.bookingCode)).toBeVisible({ timeout: 30_000 });
    await expect(queueRow(managerA, data.bookingCode)).toHaveCount(0);
    await expect(queueRow(managerA, bA.bookingCode)).toBeVisible();
    return data;
  }, { pages: [managerB, managerA], labels: ["Quản lý B", "Quản lý A"] });

  await step(managerB, "Bước 5: hàng chờ của Quản lý B có bB, bB2, không có bA", async () => {
    await managerB.bringToFront();
    await expect(queueRow(managerB, bB.bookingCode)).toBeVisible();
    await expect(queueRow(managerB, bB2.bookingCode)).toBeVisible();
    await expect(queueRow(managerB, bA.bookingCode)).toHaveCount(0);
    const codes = await queueCodes(managerBApi);
    expect(codes).toEqual(expect.arrayContaining([bB.bookingCode, bB2.bookingCode]));
    expect(codes).not.toContain(bA.bookingCode);
  });

  const owner = await actor("OWNER-1");
  const ownerApi = apiFor(owner.context());
  await step(owner, "Bước 6: Chủ không lọc thấy cả bA, bB, bB2 (kiểm qua API, không chụp vì lẫn dữ liệu thật); lọc chi nhánh B chỉ còn bB, bB2", async () => {
    const all = await queueCodes(ownerApi);
    expect(all).toEqual(expect.arrayContaining([bA.bookingCode, bB.bookingCode, bB2.bookingCode]));
    await fullLoad(owner, QUEUE_URL.owner);
    await ownerFilter(owner, B.id);
    await expect(queueRow(owner, bB.bookingCode)).toBeVisible({ timeout: 30_000 });
    await expect(queueRow(owner, bB2.bookingCode)).toBeVisible();
    await expect(queueRow(owner, bA.bookingCode)).toHaveCount(0);
    const filtered = await queueCodes(ownerApi, B.id);
    expect(filtered).toEqual(expect.arrayContaining([bB.bookingCode, bB2.bookingCode]));
    expect(filtered).not.toContain(bA.bookingCode);
  });

  for (const alias of ["STAFF-A1", "CUS-STD"] as const) {
    const page = await actor(alias);
    await step(page, `Bước 7: ${alias} không có menu hàng chờ, mở thẳng đường dẫn hàng chờ bị RoleGuard đưa ra ngoài; API hàng chờ 403 không theo envelope`, async () => {
      await fullLoad(page, alias === "STAFF-A1" ? "/staff/bookings" : "/");
      await expect(page.locator('a[href*="booking-approvals"]')).toHaveCount(0);
      await fullLoad(page, QUEUE_URL.manager, { expectLeave: true });
      // Tải đầy đủ trang của vai trò khác: RoleGuard thấy sai vai trò thì đưa về "/", trang chủ chuyển tiếp về trang của vai trò
      // (nhân viên ⇒ /staff, khách ⇒ /bookings/new); phiên giữ nguyên, không bị đăng xuất (P6-75, F24)
      const home = alias === "STAFF-A1" ? "/staff" : "/bookings/new";
      await page.waitForURL((url) => url.pathname === home, { timeout: 30_000 });
      const landed = new URL(page.url()).pathname;
      test.info().annotations.push({ type: `RoleGuard (${alias})`, description: `mở ${QUEUE_URL.manager} ⇒ bị đưa về ${landed}` });
      await expect(page.getByRole("heading", { name: /Duyệt cọc đặt sân/ })).toHaveCount(0);
      const response = await apiFor(page.context()).raw("GET", PENDING_APPROVAL);
      expect(response.status).toBe(403);
      expect(response.body?.message).toBe("Forbidden");
      expect(response.body, "không theo envelope").not.toHaveProperty("success");
    });
  }

  await step(managerA, "Bước 8: gọi API hàng chờ không đăng nhập ⇒ 401 không theo envelope", async () => {
    const response = await rawRequest("GET", PENDING_APPROVAL);
    expect(response.status).toBe(401);
    expect(response.body?.message).toBe("Unauthorized");
    expect(response.body, "không theo envelope").not.toHaveProperty("success");
  }, { screenshot: false });

  await step(managerA, "Bước 9 (dọn): Quản lý A từ chối bA, Quản lý B từ chối bB, bB2", async () => {
    await rejectApproval(managerAApi, bA.bookingId, reason);
    await rejectApproval(managerBApi, bB.bookingId, reason);
    await rejectApproval(managerBApi, bB2.bookingId, reason);
    for (const id of [bA.bookingId, bB.bookingId, bB2.bookingId]) expect((await getBooking(id)).status).toBe("CANCELLED");
  }, { screenshot: false });
});

// ===== E2E-10 =====

test("E2E-10 — Hàng chờ realtime: đơn mới hiện ngay, đơn đã duyệt biến mất, mất kết nối thì tải lại khi có lại kết nối", async ({ actor }) => {
  test.setTimeout(6 * 60_000);
  loadGroup(GROUP);
  const manager = await actor("MGR-A1");
  const managerApi = apiFor(manager.context());
  const customerApi = apiFor((await actor("CUS-REVIEW")).context());
  const ownerApi = apiFor((await actor("OWNER-1")).context());
  const staff = await actor("STAFF-A1");

  // Giữ quyền đóng kết nối SignalR của trang Quản lý (đặc tả: chế độ offline không chắc đóng WebSocket đang mở)
  const live: WebSocketRoute[] = [];
  let blockSocket = false;
  await manager.routeWebSocket(/\/hubs\/notifications/, (ws) => {
    if (blockSocket) {
      void ws.close({ code: 4000, reason: "E2E: đang chặn kết nối" });
      return;
    }
    ws.connectToServer();
    live.push(ws);
  });
  const queueLoads: number[] = [];
  manager.on("response", (r) => {
    if (r.url().includes(PENDING_APPROVAL) && r.status() === 200) queueLoads.push(Date.now());
  });
  const staffQueueCalls: string[] = [];
  staff.on("request", (r) => {
    if (r.url().includes(PENDING_APPROVAL)) staffQueueCalls.push(r.url());
  });
  await recordToasts(staff);
  await fullLoad(staff, "/staff/bookings");
  await fullLoad(manager, QUEUE_URL.manager);
  const pages = { pages: [manager, staff], labels: ["Quản lý A", "Nhân viên A"] };

  const n = await step(manager, "Bước 1: ghi số đơn N đang chờ của chi nhánh A và badge trên menu", async () => {
    await expect.poll(() => live.length, { message: "SignalR đã kết nối" }).toBeGreaterThan(0);
    const total = (await managerApi.get<QueuePage>(`${PENDING_APPROVAL}?page=1&pageSize=1`)).totalItems;
    await expect.poll(() => badgeCount(manager), { timeout: 30_000 }).toBe(total);
    return total;
  });

  const first = await step(manager, "Bước 2: khách đặt đơn chờ duyệt ⇒ trang Quản lý (không tải lại) tự hiện đơn, badge N + 1", async () => {
    const before = Date.now();
    const data = await pendingApproval(customerApi, slotA(2, "18:00", "19:00"));
    await expect(queueRow(manager, data.bookingCode)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => badgeCount(manager), { timeout: 30_000 }).toBe(n + 1);
    expect(queueLoads.some((t) => t > before), "FE gọi lại API hàng chờ").toBe(true);
    return data;
  }, pages);

  await step(manager, "Bước 3: Chủ duyệt đơn đó ⇒ trang Quản lý (không tải lại) bỏ đơn khỏi hàng chờ, badge N", async () => {
    await ownerApi.post(`/api/bookings/${first.bookingId}/approve`, { depositRate: 0.3, reason: "E2E: Chủ duyệt để kiểm hàng chờ realtime" });
    await expect(queueRow(manager, first.bookingCode)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => badgeCount(manager), { timeout: 30_000 }).toBe(n);
  }, pages);

  await step(manager, "Bước 4a: đóng kết nối SignalR của trang Quản lý và chặn kết nối lại ⇒ ngăn Thông báo báo đang kết nối lại / mất kết nối", async () => {
    blockSocket = true;
    await manager.context().setOffline(true);
    for (const ws of live.splice(0)) await ws.close({ code: 4000, reason: "E2E: cắt kết nối" });
    await manager.getByRole("button", { name: /^Thông báo/ }).click();
    const drawer = manager.getByRole("dialog", { name: "Trung tâm thông báo" });
    await expect(drawer.getByText(/Đang kết nối lại\.\.\.|Mất kết nối/)).toBeVisible({ timeout: 15_000 });
  });

  const second = await step(manager, "Bước 4b: lúc mất kết nối khách đặt thêm một đơn chờ duyệt ⇒ trang Quản lý chưa thấy", async () => {
    const data = await pendingApproval(customerApi, slotA(2, "19:00", "20:00"));
    await manager.waitForTimeout(3_000);
    await expect(queueRow(manager, data.bookingCode)).toHaveCount(0);
    return data;
  });

  await step(manager, "Bước 4c: bỏ chặn ⇒ SignalR kết nối lại, FE gọi lại API hàng chờ sau mốc kết nối lại; đơn mới hiện, badge N + 1", async () => {
    const reconnectFrom = Date.now();
    blockSocket = false;
    await manager.context().setOffline(false);
    const drawer = manager.getByRole("dialog", { name: "Trung tâm thông báo" });
    await expect(drawer.getByText(/Đang kết nối lại\.\.\.|Mất kết nối|Đang kết nối\.\.\./)).toHaveCount(0, { timeout: 90_000 });
    expect(live.length, "có kết nối WebSocket mới").toBeGreaterThan(0);
    await manager.keyboard.press("Escape");
    await expect(queueRow(manager, second.bookingCode)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => badgeCount(manager), { timeout: 30_000 }).toBe(n + 1);
    expect(queueLoads.some((t) => t > reconnectFrom), "request tải lại hàng chờ nằm sau mốc kết nối lại").toBe(true);
  });

  await step(staff, "Bước 5: hai sự kiện hàng chờ không đổi giao diện Nhân viên: không gọi API hàng chờ; chỉ có thông báo Đặt sân mới của hai đơn", async () => {
    await staff.bringToFront();
    expect(staffQueueCalls, "màn Nhân viên không tải hàng chờ duyệt").toEqual([]);
    // Thông báo "Đặt sân mới" đến từ BookingCreated (có từ Đồ án 1, BE soạn câu "… đã được tạo (Chờ duyệt cọc)."), không phải từ
    // BookingPendingApproval / PendingApprovalQueueChanged; ngoài hai thông báo đó không được có toast nào khác
    const created = (code: string) => `Booking #${code} của `;
    const others = (await recordedToasts(staff)).filter(
      (t) => !([first.bookingCode, second.bookingCode].some((code) => t.includes(created(code))) && t.includes("đã được tạo (Chờ duyệt cọc)")),
    );
    expect(others).toEqual([]);
  });

  await step(manager, "Bước 6 (dọn): Quản lý từ chối đơn ở bước 4, khách hủy đơn đã duyệt ở bước 3", async () => {
    await rejectApproval(managerApi, second.bookingId, "E2E: dọn đơn kiểm hàng chờ realtime");
    await cancelAsCustomer(customerApi, first.bookingId);
    expect((await getBooking(first.bookingId)).status).toBe("CANCELLED");
    expect((await getBooking(second.bookingId)).status).toBe("CANCELLED");
  }, { screenshot: false });
});

// ===== E2E-12 =====

test("E2E-12 — Quản lý bấm duyệt lần hai từ tab cũ: 409 đã xử lý, TADSS chỉ nhận một lệnh duyệt", async ({ actor }) => {
  loadGroup(GROUP);
  const startedAt = new Date(Date.now() - 5_000);
  const customerApi = apiFor((await actor("CUS-REVIEW")).context());
  const tab1 = await actor("MGR-A1");
  await fullLoad(tab1, QUEUE_URL.manager);
  const tab2 = await actor("MGR-A1");
  await fullLoad(tab2, QUEUE_URL.manager);
  const pages = { pages: [tab1, tab2], labels: ["Tab 1", "Tab 2"] };
  const reason = "E2E: khách quen, đã gọi điện xác nhận sẽ đến đúng giờ";

  const booking = await step(tab1, "Chuẩn bị: khách có lịch sử không đến đặt đơn chờ duyệt; hai tab cùng thấy đơn", async () => {
    const data = await pendingApproval(customerApi, slotA(3, "18:00", "19:00"));
    await expect(queueRow(tab1, data.bookingCode)).toBeVisible({ timeout: 30_000 });
    await tab2.bringToFront();
    await expect(queueRow(tab2, data.bookingCode)).toBeVisible({ timeout: 30_000 });
    return data;
  }, pages);

  await step(tab2, "Bước 1: tab 2 mở hộp thoại duyệt, nhập 30 % và lý do, chưa gửi", async () => {
    await openDialog(tab2, booking.bookingCode, "approve", reason, "30");
  });

  await step(tab1, "Bước 2: tab 1 duyệt 30 % cùng lý do ⇒ 200, đơn chờ thanh toán", async () => {
    await openDialog(tab1, booking.bookingCode, "approve", reason, "30");
    const response = await submitDialog(tab1, booking.bookingId, "approve");
    expect(response.status()).toBe(200);
    expect((await envelope<ApprovalResponse>(response)).data?.status).toBe("PENDING");
    await expectToast(tab1, "Duyệt đơn đặt sân thành công");
  });

  await step(tab2, "Bước 3: tab 2 bấm gửi ở hộp thoại cũ ⇒ 409 đã xử lý, thông báo, hộp thoại đóng, hàng chờ không còn đơn", async () => {
    await tab2.bringToFront();
    await expect(tab2.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
    const response = await submitDialog(tab2, booking.bookingId, "approve");
    expect(response.status()).toBe(409);
    expect((await envelope<ApprovalResponse>(response)).code).toBe("APPROVAL_ALREADY_RESOLVED");
    await expectToast(tab2, ALREADY_RESOLVED_TOAST);
    await expect(tab2.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeHidden();
    await expect(queueRow(tab2, booking.bookingCode)).toHaveCount(0, { timeout: 30_000 });
  });

  await step(tab2, "Bước 4: DB đổi trạng thái một lần, không giao dịch; TADSS có một override và log chỉ có một request duyệt", async () => {
    const row = await getBooking(booking.bookingId);
    expect(row.status).toBe("PENDING");
    expect(row.approval_result).toBe("APPROVED");
    expect(await getPayments(booking.bookingId)).toHaveLength(0);
    const decisionId = row.tadss_decision_id ?? "";
    const overrides = await getOverrides(decisionId);
    expect(overrides, "K-OVR(1)").toHaveLength(1);
    expect(num(overrides[0].deposit_rate)).toBe(0.3);
    expect(tadssOverrideRequests(decisionId, startedAt), "log TADSS: đúng một request override").toBe(1);
  }, { screenshot: false });

  await step(tab1, "Bước 5 (dọn): khách hủy đơn đã duyệt (chưa trả)", async () => {
    await cancelAsCustomer(customerApi, booking.bookingId);
    expect((await getBooking(booking.bookingId)).status).toBe("CANCELLED");
  }, { screenshot: false });
});

// ===== E2E-13 =====

test("E2E-13 — Nhân viên đặt sân tại quầy: xác nhận ngay, không qua TADSS, không vào hàng chờ duyệt", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = slotA(4, "18:00", "19:00");
  const staff = await actor("STAFF-A1");
  await fullLoad(staff, "/staff/bookings");
  const staffApi = apiFor(staff.context());

  const booking = await step(staff, "Bước 1: nhân viên mở Đặt tại quầy, chọn sân 18:00–19:00, khách vãng lai, thu sau ⇒ đơn đã xác nhận, không có cọc", async () => {
    await staff.getByRole("button", { name: "Đặt tại quầy" }).first().click();
    await expect(staff.getByRole("heading", { name: "Lịch trình" })).toBeVisible();
    // Nhãn của Input dùng chung không gắn với ô nhập (không có htmlFor) nên tìm theo placeholder
    await staff.getByPlaceholder("Nguyễn Văn A").fill("E2E Khách vãng lai");
    await staff.getByPlaceholder("Ví dụ: 0901234567").fill("0900000013");
    const payNow = staff.getByRole("checkbox", { name: /Thanh toán ngay/ });
    if (await payNow.isChecked()) await staff.getByText("Thanh toán ngay", { exact: true }).click();
    await expect(payNow).not.toBeChecked();
    const gridLoaded = staff.waitForResponse((r) => r.url().includes("/time-grid?") && r.url().includes(`date=${slot.date}`));
    await staff.locator('input[type="date"][min]').fill(slot.date);
    await gridLoaded;
    await staff.waitForLoadState("networkidle").catch(() => undefined);
    const submit = staff.getByRole("button", { name: "Tạo đơn đặt tại quầy" });
    await expect(async () => {
      if (!(await submit.isEnabled())) await selectSlot(staff, slot.ui.courtNames, slot.start, slot.end);
      await expect(submit).toBeEnabled({ timeout: 5_000 });
    }).toPass({ timeout: 45_000 });
    const response = waitForPost(staff, "/api/bookings/walk-in");
    await submit.click();
    const result = await response;
    expect(result.ok(), `HTTP ${result.status()}`).toBe(true);
    const data = (await envelope<BookingDetail & { id: string; bookingCode: string }>(result)).data;
    expect(data).toMatchObject({ status: "CONFIRMED", source: "WALK_IN", depositRate: null, depositAmount: null, remainingAmount: null, depositSource: null, approvalExpiresAt: null });
    await expectToast(staff, "Tạo đơn đặt sân tại quầy thành công");
    await expect(staff.getByText(/Chờ duyệt|Tiền cọc/)).toHaveCount(0);
    return { id: data?.id ?? "", code: data?.bookingCode ?? "" };
  });

  await step(staff, "Bước 2: K-NODEC — TADSS không có quyết định nào cho đơn này; DB: đơn tại quầy, không có quyết định cọc", async () => {
    expect(await countDecisions(booking.id), "K-NODEC").toBe(0);
    const row = await getBooking(booking.id);
    expect(row).toMatchObject({ status: "CONFIRMED", source: "WALK_IN", tadss_decision_id: null, approval_expires_at: null });
    expect((await getInvoice(booking.id)).deposit_source).toBeNull();
  }, { screenshot: false });

  const manager = await actor("MGR-A1");
  await step(manager, "Bước 3–4: hàng chờ Quản lý không có đơn; gọi duyệt ⇒ 409 không ở trạng thái chờ duyệt, đơn không đổi", async () => {
    await fullLoad(manager, QUEUE_URL.manager);
    await expect(manager.getByRole("heading", { name: "Duyệt cọc đặt sân" })).toBeVisible();
    await manager.waitForLoadState("networkidle").catch(() => undefined);
    await expect(queueRow(manager, booking.code)).toHaveCount(0);
    const approve = await apiFor(manager.context()).raw("POST", `/api/bookings/${booking.id}/approve`, { depositRate: 0.3, reason: "E2E: thử duyệt đơn tại quầy" });
    expect(approve.status).toBe(409);
    expect(approve.body?.code).toBe("BOOKING_NOT_PENDING_APPROVAL");
    expect((await getBooking(booking.id)).status).toBe("CONFIRMED");
  });

  await step(staff, "Bước 5: sân đã được giữ ⇒ khách đặt online đúng khung giờ đó bị từ chối vì sân đã có người đặt", async () => {
    const customerApi = apiFor((await actor("CUS-STD")).context());
    const error = await createOnlineBooking(customerApi, slot.date, slot.api).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error, "đặt trùng phải lỗi").not.toBeNull();
    expect(["SLOT_UNAVAILABLE", "SLOT_UNAVAILABLE_NOTIFY_REGISTERED"]).toContain((error as { code?: string }).code);
  }, { screenshot: false });

  await step(staff, "Dọn: nhân viên hủy đơn tại quầy (chưa thu tiền, không hoàn)", async () => {
    await cancelAsStaff(staffApi, booking.id);
    expect((await getBooking(booking.id)).status).toBe("CANCELLED");
  }, { screenshot: false });
});

// ===== E2E-23 =====

test("E2E-23 — Quản lý duyệt mức cọc lẻ 7,15 %: cùng số cọc, cùng số hoàn ở mọi màn hình và DB", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = slotOn("A", "vip", [0, 1], "17:00", "21:00", vnDate(FAR_DAYS));
  const customer = await actor("CUS-SLV");
  const customerApi = apiFor(customer.context());
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL.manager);
  const pages = { pages: [manager, customer], labels: ["Quản lý A", "Khách"] };

  const booking = await step(manager, "Chuẩn bị: khách hạng Bạc đặt 2 sân VIP 17:00–21:00 (tổng ≥ 2.000.000 đ) ⇒ đơn chờ duyệt vì giá trị cao", async () => {
    const data = await createOnlineBooking(customerApi, slot.date, slot.api);
    expect(data.finalTotal, "đơn thỏa điều kiện N1").toBeGreaterThanOrEqual(HIGH_VALUE_THRESHOLD);
    expect(data.status).toBe("PENDING_APPROVAL");
    const decision = await kDec(await getBooking(data.bookingId));
    expect(decision.status).toBe("NEED_APPROVAL");
    expect(decision.reason_code).toBe("HIGH_VALUE_REVIEW");
    await expect(queueRow(manager, data.bookingCode)).toBeVisible({ timeout: 30_000 });
    return data;
  }, { screenshot: false });
  const deposit = roundVnd(booking.finalTotal * 0.0715);

  await step(manager, "Bước 1: Quản lý duyệt 7,15 % ⇒ hộp duyệt hiện cọc round(F × 7,15 %), API gửi 0.0715", async () => {
    await openDialog(manager, booking.bookingCode, "approve", "E2E: khách hạng Bạc đặt nhiều sân, cọc theo thỏa thuận", "7.15");
    const preview = manager.locator("div", { has: manager.getByText("Tiền cọc quy đổi:") }).last();
    await expect(preview).toContainText(moneyText(deposit));
    const response = await submitDialog(manager, booking.bookingId, "approve");
    expect(response.status()).toBe(200);
    expect((response.request().postDataJSON() as { depositRate: number }).depositRate).toBe(0.0715);
    const data = (await envelope<ApprovalResponse>(response)).data;
    expect(data).toMatchObject({ status: "PENDING", depositSource: "MANAGER", depositRate: 0.0715, depositAmount: deposit, remainingAmount: booking.finalTotal - deposit });
    await expectToast(manager, "Duyệt đơn đặt sân thành công");
  });

  await step(customer, "Bước 2: trang kết quả của khách hiện Tiền cọc (7,15 %) đúng số tiền, không có 7 %", async () => {
    await fullLoad(customer, `/bookings/result?bookingId=${booking.bookingId}`);
    await expect(customer.getByText("Tiền cọc (7,15 %)")).toBeVisible({ timeout: 30_000 });
    await expect(customer.getByText(moneyText(deposit)).first()).toBeVisible();
    await expect(customer.getByText("(7 %)")).toHaveCount(0);
  });

  await step(customer, "Bước 3a: khách thanh toán cọc (link VNPay đúng số cọc), thanh toán giả thành công", async () => {
    const paymentUrl = await interceptVnPay(customer);
    await customer.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    const vnpAmount = Number(new URL(paymentUrl() ?? "").searchParams.get("vnp_Amount")) / 100;
    expect(vnpAmount).toBe(deposit);
    await payFake(booking.bookingId, "00", customer);
    await expect(customer.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    expect((await getBooking(booking.bookingId)).status).toBe("PAID_ONLINE");
  }, pages);

  await step(customer, "Bước 3b: khách mở chi tiết đơn (Tiền cọc đã trả 7,15 %) và hủy khi còn hơn 24 giờ ⇒ hoàn 100 % = số cọc", async () => {
    await goTo(customer, "/bookings");
    await historyCard(customer, booking.bookingCode).getByRole("button", { name: "Xem chi tiết" }).click();
    // Modal dùng chung không có role="dialog": tìm theo tiêu đề và nội dung (dòng hoàn tiền chỉ có trong modal)
    await expect(customer.getByRole("heading", { name: "Chi tiết đặt sân" })).toBeVisible({ timeout: 15_000 });
    await expect(customer.getByText("Tiền cọc đã trả (7,15 %)")).toBeVisible();
    await customer.getByRole("button", { name: "Hủy đặt sân" }).click();
    await expect(customer.getByRole("heading", { name: "Xác nhận hủy đặt sân" })).toBeVisible();
    await expect(customer.getByText("Tỷ lệ hoàn tiền")).toBeVisible({ timeout: 15_000 });
    await expect(customer.locator("div", { has: customer.getByText("Tỷ lệ hoàn tiền") }).last()).toContainText("100%");
    await expect(customer.locator("div", { has: customer.getByText("Số tiền hoàn lại") }).last()).toContainText(moneyText(deposit));
    await customer.getByRole("button", { name: "Xác nhận hủy" }).click();
    await expect.poll(async () => (await getBooking(booking.bookingId)).status, { timeout: 15_000 }).toBe("CANCELLED_PENDING_REFUND");
    const refunds = await getRefunds(booking.bookingId);
    expect(refunds.map((r) => [Number(r.amount), r.status])).toEqual([[deposit, "PENDING"]]);
  });

  const staff = await actor("STAFF-A1");
  await step(staff, "Bước 4: nhân viên mở Chờ hoàn tiền ⇒ Cần hoàn đúng số ở bước 3; chi tiết nhân viên có mức cọc 7,15 %", async () => {
    await fullLoad(staff, "/staff/bookings");
    await staff.getByRole("button", { name: /Chờ hoàn tiền/ }).first().click();
    const row = staff.locator("div.bg-surface-1.rounded-lg", { hasText: booking.bookingCode });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText(new RegExp(`Cần hoàn:\\s*${moneyText(deposit).source}`));
    const detail = await apiFor(staff.context()).get<BookingDetail>(`/api/bookings/details/${booking.bookingId}`);
    expect(detail).toMatchObject({ depositRate: 0.0715, depositAmount: deposit, depositSource: "MANAGER" });
  });

  await step(manager, "Bước 5: K-OVR(1) — TADSS ghi mức cọc 0.0715 và đúng số cọc", async () => {
    const row = await getBooking(booking.bookingId);
    const overrides = await getOverrides(row.tadss_decision_id ?? "");
    expect(overrides, "K-OVR(1)").toHaveLength(1);
    expect(overrides[0].action).toBe("APPROVE");
    expect(num(overrides[0].deposit_rate)).toBe(0.0715);
    expect(num(overrides[0].deposit_amount)).toBe(deposit);
    expect(num(row.cancel_refund_percent)).toBe(100);
  }, { screenshot: false });
});

// ===== Kiểm dồn cuối nhóm =====

test("K-SC6 nhóm B — Bộ kiểm bất biến đơn đặt sân: 0 vi phạm", async () => {
  test.setTimeout(20 * 60_000);
  const report = await test.step("Chạy bộ kiểm SC6 của BE trên DB bản deploy cho khoảng thời gian của nhóm", async () => runSc6(GROUP, closedSc6Window(GROUP)));
  await test.info().attach("Kết quả K-SC6 nhóm B", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  test.info().annotations.push({ type: "K-SC6", description: `${report.status}: ${report.checkedBookings} đơn, ${report.checkedDecisions} quyết định, ${report.violations.length} vi phạm` });
  expect(report.violations, "không vi phạm").toEqual([]);
  expect(report.status).toBe("PASS");
});
