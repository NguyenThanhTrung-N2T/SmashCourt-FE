// Nhóm D — trạng thái chung của bản deploy (plan F17 Mục 4; đặc tả E2E Mục 5): E2E-05 (tắt / bật cờ TADSS), E2E-06 (TADSS dừng khi đặt sân),
// E2E-11 (TADSS dừng khi duyệt), E2E-20 (khách không đến, chờ thật khoảng 1 giờ). Chạy riêng, cuối cùng, không song song với nhóm khác:
// kịch bản tắt cờ và dừng container TADSS của bản deploy dùng chung. E2E-20 đặt và trả cọc đầu nhóm, phần chờ "không đến" kiểm ở cuối nhóm
// để thời gian chờ trùng với E2E-05, 06, 11. Mọi kịch bản tự trả cờ về bật và TADSS về chạy, kể cả khi hỏng (finally + afterAll).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { apiFor, cancelAsCustomer, createOnlineBooking, rejectApproval } from "../helpers/api";
import { expect, test } from "../helpers/actors";
import { fillBookingWizard, interceptVnPay, submitBooking, vnPayAmount } from "../helpers/booking-ui";
import {
  countDecisions,
  countRefunds,
  getActiveSlotLocks,
  getBooking,
  getDecisionsWithPayload,
  getInvoice,
  getOutcomes,
  getOverrides,
  getPayments,
} from "../helpers/db";
import { closedSc6Window, loadGroup } from "../helpers/group";
import { fullLoad, goTo } from "../helpers/nav";
import { runSc6 } from "../helpers/sc6";
import {
  created,
  envelope,
  historyCard,
  kDec,
  num,
  queueRow,
  slotOn,
  waitForPost,
  QUEUE_URL,
  type ApprovalResponse,
  type BookingDetail,
  type Slot,
} from "../helpers/scenario";
import { openStaffBooking } from "../helpers/staff";
import { depositPercentText, moneyText, nextSlotStart, roundVnd, toHhmm, toMinutes, vnDate, vnInstant } from "../helpers/slots";
import { step } from "../helpers/step";
import { payFake } from "../helpers/vnpay";
import { env, loadRun, RESULTS_DIR } from "../setup/env";

const GROUP = "D";
/** Ngày xa riêng của nhóm D (nhóm A 20, B 21, C 22) để không tranh slot với dữ liệu nhóm khác còn sót */
const FAR_DAYS = 24;
const TADSS_CONTAINER = process.env.E2E_TADSS_CONTAINER ?? "tadss-runtime";
const BE_CONTAINER = process.env.E2E_BE_CONTAINER ?? "smashcourt-be";
const REVIEW_REASON = "E2E: khách quen, đã gọi điện xác nhận sẽ đến đúng giờ";
/** Phần đầu câu FE hiện khi BE trả 503 TADSS_UNAVAILABLE lúc duyệt (`ApproveBookingDialog`) */
const TADSS_DOWN_TEXT = "Hệ thống duyệt cọc tạm thời không phản hồi. Đơn vẫn đang chờ duyệt";

function farA(index: number, start: string, end: string): Slot {
  return slotOn("A", "standard", [index], start, end, vnDate(FAR_DAYS));
}

// ===== Điều khiển bản deploy =====

function sh(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 120_000 });
  if (result.status !== 0) throw new Error(`E2E: ${command} ${args.join(" ")} thoát ${result.status}: ${(result.stderr ?? "").slice(0, 400)}`);
  return result.stdout ?? "";
}

/** Đổi cờ `EnableTadssDecision` bằng script của bản deploy (BE nạp lại file cờ, không khởi động lại) */
function setFlag(value: "on" | "off"): void {
  sh("bash", [path.join(env.beRepoDir, "deploy", "tadss-flag.sh"), value]);
}

function flagIsOn(): boolean {
  return /"EnableTadssDecision":\s*true/.test(sh("docker", ["exec", BE_CONTAINER, "cat", "/app/runtime-config/feature-flags.json"]));
}

function tadssRunning(): boolean {
  return sh("docker", ["inspect", "--format", "{{.State.Running}}", TADSS_CONTAINER]).trim() === "true";
}

async function tadssResponds(pathPart: "live" | "ready"): Promise<boolean> {
  try {
    const response = await fetch(`${env.tadssUrl}/health/${pathPart}`, { signal: AbortSignal.timeout(3_000) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Chạy lại TADSS rồi chờ `/health/ready` 200 và thêm 15 giây (đặc tả E2E Mục 2.2): mạch ngắt của BE kiểm `/health/ready`
 * 10 giây một lần, phải đóng lại trước khi đặt đơn kế tiếp.
 */
async function startTadss(): Promise<void> {
  if (!tadssRunning()) sh("docker", ["start", TADSS_CONTAINER]);
  await expect.poll(() => tadssResponds("ready"), { message: "TADSS /health/ready trả 200", timeout: 180_000, intervals: [2_000] }).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 15_000));
}

function stopTadss(): void {
  sh("docker", ["stop", TADSS_CONTAINER]);
}

/** Trả bản deploy về trạng thái thường: cờ bật, TADSS chạy và sẵn sàng */
async function restoreDeploy(): Promise<void> {
  if (!tadssRunning() || !(await tadssResponds("ready"))) await startTadss();
  if (!flagIsOn()) setFlag("on");
}

/**
 * Dòng log của container từ mốc `since`. Đọc phần cuối log kèm dấu thời gian rồi tự lọc (như `tadssOverrideRequests`):
 * `docker logs --since` trên máy deploy có lúc trả rỗng không báo lỗi.
 */
function logLinesSince(container: string, since: Date): string[] {
  const result = spawnSync("docker", ["logs", "-t", "--tail", "4000", container], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`E2E: không đọc được log của ${container}`);
  return `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && Date.parse(line.slice(0, line.indexOf(" "))) >= since.getTime());
}

test.afterAll(async () => {
  await restoreDeploy();
});

// ===== Thao tác dùng lại trong nhóm =====

/** Khách đặt qua giao diện; đơn cọc 100 % do không hỏi được TADSS (cờ tắt hoặc TADSS dừng) */
async function bookFullFallback(page: Page, slot: Slot) {
  await fillBookingWizard(page, slot.ui);
  const data = created(await submitBooking(page));
  expect(data).toMatchObject({
    status: "PENDING",
    depositSource: "FULL_PAYMENT_FALLBACK",
    depositRate: 1,
    depositAmount: data.finalTotal,
    remainingAmount: 0,
    approvalExpiresAt: null,
  });
  expect(data.paymentUrl, "có link thanh toán").toBeTruthy();
  expect(vnPayAmount(data.paymentUrl ?? ""), "link VNPay đúng toàn bộ tiền sân").toBe(data.finalTotal);
  await page.waitForURL(/\/bookings\/result/);
  await expect(page.getByText(`Tiền cọc (${depositPercentText(1)})`)).toBeVisible();
  await expect(page.getByText(moneyText(data.finalTotal)).first()).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: /lỗi|thất bại/i }), "không có thông báo lỗi").toHaveCount(0);
  return data;
}

/** Quản lý mở hộp duyệt của đơn trong hàng chờ, nhập tỷ lệ và lý do (chưa bấm gửi) */
async function openApproveDialog(manager: Page, bookingCode: string, percent: string): Promise<void> {
  const row = queueRow(manager, bookingCode);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "Duyệt" }).click();
  await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
  await manager.getByLabel("Tỷ lệ cọc (%)").fill(percent);
  await manager.getByLabel("Lý do duyệt").fill(REVIEW_REASON);
}

// ===== E2E-20 phần 1 (đầu nhóm): đặt và trả cọc đơn sắp chơi =====

interface NoShowState {
  runId: string;
  bookingId: string;
  bookingCode: string;
  decisionId: string;
  date: string;
  start: string;
  end: string;
}

const NO_SHOW_FILE = path.join(RESULTS_DIR, "e2e20-D.json");

function loadNoShow(): NoShowState | null {
  if (!existsSync(NO_SHOW_FILE)) return null;
  const state = JSON.parse(readFileSync(NO_SHOW_FILE, "utf8")) as NoShowState;
  return state.runId === loadRun().runId ? state : null;
}

test("E2E-20 phần 1 — Khách có 1 lần không đến đặt sân sắp chơi và trả cọc (phần chờ kiểm ở cuối nhóm)", async ({ actor }) => {
  loadGroup(GROUP);
  // Mốc 30 phút kế tiếp cách ít nhất 5 phút để kịp trả cọc trước giờ chơi; slot dài 30 phút, kết thúc trước giờ đóng cửa 22:00
  const start = nextSlotStart(5, "21:30");
  test.skip(start === null, "Quá giờ đặt slot hôm nay của chi nhánh thử (06:00–22:00)");
  const slot = slotOn("A", "standard", [4], start ?? "", toHhmm(toMinutes(start ?? "00:00") + 30), vnDate(0));
  const page = await actor("CUS-NOSHOW");
  await fullLoad(page, "/");
  const api = apiFor(page.context());

  const booking = await step(page, `Bước 0: khách đặt slot hôm nay ${slot.start}–${slot.end} ⇒ đơn được nhận, cọc theo TADSS`, async () => {
    const data = await createOnlineBooking(api, slot.date, slot.api);
    expect(data.status).toBe("PENDING");
    expect(data.depositSource).toBe("TADSS");
    return data;
  }, { screenshot: false });

  await step(page, "Bước 0: thanh toán giả thành công ⇒ đơn đã cọc, chưa check-in", async () => {
    await payFake(booking.bookingId, "00");
    const row = await getBooking(booking.bookingId);
    expect(row.status).toBe("PAID_ONLINE");
    const decision = await kDec(row);
    expect(decision.status).toBe("APPROVED");
    mkdirSync(RESULTS_DIR, { recursive: true });
    const state: NoShowState = {
      runId: loadRun().runId,
      bookingId: booking.bookingId,
      bookingCode: booking.bookingCode,
      decisionId: decision.decision_id,
      date: slot.date,
      start: slot.start,
      end: slot.end,
    };
    writeFileSync(NO_SHOW_FILE, JSON.stringify(state, null, 2), "utf8");
    await goTo(page, "/bookings");
    await expect(historyCard(page, booking.bookingCode)).toBeVisible({ timeout: 15_000 });
  });
});

// ===== E2E-05 =====

test("E2E-05 — Tắt cờ TADSS khi đang chạy: đơn mới cọc 100 %, đơn chờ duyệt vẫn duyệt được, bật lại thì về luồng TADSS", async ({ actor }) => {
  test.setTimeout(15 * 60_000);
  loadGroup(GROUP);
  await restoreDeploy();
  const run = loadRun();
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL.manager);
  const customer = await actor("CUS-STD");
  await fullLoad(customer, "/");
  const reviewApi = apiFor((await actor("CUS-REVIEW")).context());
  const customerApi = apiFor(customer.context());
  const cleanup: string[] = [];

  try {
    const bQ = await step(customer, "Chuẩn bị (cờ bật): khách có 2 lần không đến đặt slot Q ⇒ đơn bQ chờ duyệt, TADSS có quyết định NEED_APPROVAL", async () => {
      const slot = farA(0, "18:00", "19:00");
      const data = await createOnlineBooking(reviewApi, slot.date, slot.api);
      cleanup.push(data.bookingId);
      expect(data.status).toBe("PENDING_APPROVAL");
      expect((await kDec(await getBooking(data.bookingId))).status).toBe("NEED_APPROVAL");
      return data;
    }, { screenshot: false });

    const tOff = await step(customer, "Bước 1: tắt cờ bằng tadss-flag.sh off ⇒ BE xác nhận trong log, không khởi động lại", async () => {
      const startedAt = beStartedAt();
      const at = new Date();
      setFlag("off");
      expect(flagIsOn()).toBe(false);
      expect(beStartedAt(), "BE không khởi động lại").toBe(startedAt);
      return at;
    }, { screenshot: false });

    const offBooking = await step(customer, "Bước 2: chờ 2 giây; khách thường đặt qua giao diện ⇒ cọc 100 %, không lỗi, TADSS không có quyết định", async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const data = await bookFullFallback(customer, farA(1, "18:00", "19:00"));
      expect(await countDecisions(data.bookingId), "K-NODEC").toBe(0);
      return data;
    });

    await step(customer, "Bước 3: khách có 2 lần không đến đặt slot khác khi cờ tắt ⇒ không chờ duyệt mà cọc 100 % như bước 2", async () => {
      const slot = farA(2, "18:00", "19:00");
      const data = await createOnlineBooking(reviewApi, slot.date, slot.api);
      cleanup.push(data.bookingId);
      expect(data).toMatchObject({ status: "PENDING", depositSource: "FULL_PAYMENT_FALLBACK", depositRate: 1, depositAmount: data.finalTotal });
      expect(await countDecisions(data.bookingId), "K-NODEC").toBe(0);
    }, { screenshot: false });

    await step(customer, "Bước 4: khách bấm thanh toán đơn bước 2 ⇒ link VNPay đúng toàn bộ tiền sân; thanh toán giả ⇒ đã trả", async () => {
      const paymentUrl = await interceptVnPay(customer);
      await customer.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
      await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
      expect(vnPayAmount(paymentUrl() ?? "")).toBe(offBooking.finalTotal);
      await payFake(offBooking.bookingId, "00", customer);
      await expect(customer.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
      expect((await getBooking(offBooking.bookingId)).status).toBe("PAID_ONLINE");
    });

    await step(manager, "Bước 5: cờ vẫn tắt, Quản lý duyệt bQ 30 % ⇒ thành công, TADSS ghi đúng một lần duyệt", async () => {
      await openApproveDialog(manager, bQ.bookingCode, "30");
      const approve = waitForPost(manager, `/api/bookings/${bQ.bookingId}/approve`);
      await manager.getByRole("button", { name: "Xác nhận duyệt" }).click();
      const response = await approve;
      expect(response.status()).toBe(200);
      const data = (await envelope<ApprovalResponse>(response)).data;
      expect(data).toMatchObject({ approvalResult: "APPROVED", status: "PENDING", depositSource: "MANAGER", depositRate: 0.3 });
      await expect(queueRow(manager, bQ.bookingCode)).toHaveCount(0);
      const decisionId = (await getBooking(bQ.bookingId)).tadss_decision_id ?? "";
      const overrides = await getOverrides(decisionId);
      expect(overrides, "K-OVR(1)").toHaveLength(1);
      expect(overrides[0].action).toBe("APPROVE");
      expect(flagIsOn(), "cờ vẫn tắt khi duyệt").toBe(false);
    });

    await step(customer, "Bước 6: bật cờ, chờ 2 giây; khách thường đặt slot mới ⇒ cọc theo TADSS, có quyết định", async () => {
      setFlag("on");
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const slot = farA(3, "18:00", "19:00");
      const data = await createOnlineBooking(customerApi, slot.date, slot.api);
      cleanup.push(data.bookingId);
      expect(data.depositSource).toBe("TADSS");
      expect((await kDec(await getBooking(data.bookingId))).status).toBe("APPROVED");
      test.info().annotations.push({ type: "E2E-05", description: `tắt cờ lúc ${tOff.toISOString()}, bQ ${bQ.bookingCode}` });
    }, { screenshot: false });
  } finally {
    await restoreDeploy();
    for (const bookingId of cleanup) {
      const owner = (await getBooking(bookingId)).customer_id === run.users["CUS-STD"].id ? customerApi : reviewApi;
      await cancelAsCustomer(owner, bookingId).catch(() => undefined);
    }
  }
});

/** Thời điểm container BE khởi động (đổi cờ không được khởi động lại BE) */
function beStartedAt(): string {
  return sh("docker", ["inspect", "--format", "{{.State.StartedAt}}", BE_CONTAINER]).trim();
}

// ===== E2E-06 =====

test("E2E-06 — TADSS dừng khi đặt sân: đơn vẫn tạo được với cọc 100 %, chạy lại thì về luồng TADSS", async ({ actor }) => {
  test.setTimeout(15 * 60_000);
  loadGroup(GROUP);
  await restoreDeploy();
  const customer = await actor("CUS-STD");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const cleanup: string[] = [];

  try {
    const stoppedAt = await step(customer, "Bước 1: dừng container TADSS ⇒ /health/live không phản hồi", async () => {
      const at = new Date();
      stopTadss();
      expect(await tadssResponds("live")).toBe(false);
      return at;
    }, { screenshot: false });

    await step(customer, "Bước 2: khách đặt qua giao diện ⇒ cọc 100 %, không lỗi; log BE có lỗi gọi TADSS kèm correlation id", async () => {
      const data = await bookFullFallback(customer, farA(0, "20:00", "21:00"));
      cleanup.push(data.bookingId);
      const failures = logLinesSince(BE_CONTAINER, stoppedAt).filter((line) => line.includes("TADSS") && line.includes("CorrelationId="));
      expect(failures.length, "log BE có lỗi gọi TADSS kèm correlation id").toBeGreaterThan(0);
      test.info().annotations.push({ type: "E2E-06 log BE", description: failures[0].slice(0, 300) });
      return data;
    });

    await step(customer, "Bước 3: chạy lại TADSS, chờ /health/ready rồi thêm 15 giây", async () => {
      await startTadss();
    }, { screenshot: false });

    await step(customer, "Bước 4: khách đặt slot thứ hai ⇒ cọc theo TADSS, có quyết định", async () => {
      const slot = farA(1, "20:00", "21:00");
      const data = await createOnlineBooking(api, slot.date, slot.api);
      cleanup.push(data.bookingId);
      expect(data.depositSource).toBe("TADSS");
      expect((await kDec(await getBooking(data.bookingId))).status).toBe("APPROVED");
    }, { screenshot: false });

    await step(customer, "Bước 5: đơn đặt lúc TADSS dừng không có quyết định nào (K-NODEC)", async () => {
      expect(await countDecisions(cleanup[0]), "K-NODEC").toBe(0);
    }, { screenshot: false });
  } finally {
    await restoreDeploy();
    for (const bookingId of cleanup) await cancelAsCustomer(api, bookingId).catch(() => undefined);
  }
});

// ===== E2E-11 =====

test("E2E-11 — TADSS dừng khi Quản lý duyệt: báo thử lại, đơn vẫn chờ duyệt; TADSS chạy lại thì thử lại thành công đúng một lần", async ({ actor }) => {
  test.setTimeout(15 * 60_000);
  loadGroup(GROUP);
  await restoreDeploy();
  const run = loadRun();
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL.manager);
  const customer = await actor("CUS-REVIEW");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const pages = { pages: [manager, customer], labels: ["Quản lý", "Khách"] };
  let bookingId = "";

  try {
    const booking = await step(customer, "Chuẩn bị: khách có 2 lần không đến đặt qua giao diện ⇒ trang chờ duyệt đang mở", async () => {
      await fillBookingWizard(customer, farA(4, "18:00", "19:00").ui);
      const data = created(await submitBooking(customer));
      bookingId = data.bookingId;
      expect(data.status).toBe("PENDING_APPROVAL");
      await customer.waitForURL(/\/bookings\/result/);
      await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible();
      return data;
    });
    const locksBefore = (await getActiveSlotLocks(booking.bookingId)).map((l) => l.expires_at.getTime()).sort();

    await step(manager, "Bước 1: dừng container TADSS", async () => {
      await expect(queueRow(manager, booking.bookingCode)).toBeVisible({ timeout: 30_000 });
      stopTadss();
      expect(await tadssResponds("live")).toBe(false);
    }, { screenshot: false });

    await step(manager, "Bước 2: Quản lý duyệt 30 % ⇒ 503 TADSS_UNAVAILABLE, hộp thoại giữ nguyên số và lý do, có nút Thử lại ngay", async () => {
      await openApproveDialog(manager, booking.bookingCode, "30");
      const approve = waitForPost(manager, `/api/bookings/${booking.bookingId}/approve`);
      await manager.getByRole("button", { name: "Xác nhận duyệt" }).click();
      const response = await approve;
      expect(response.status()).toBe(503);
      expect((await envelope<unknown>(response)).code).toBe("TADSS_UNAVAILABLE");
      await expect(manager.getByText(TADSS_DOWN_TEXT)).toBeVisible();
      await expect(manager.getByLabel("Tỷ lệ cọc (%)")).toHaveValue("30");
      await expect(manager.getByLabel("Lý do duyệt")).toHaveValue(REVIEW_REASON);
      await expect(manager.getByRole("button", { name: "Thử lại ngay" })).toBeVisible();
    });

    await step(customer, "Bước 3: đơn không đổi (vẫn chờ duyệt, chưa có nguồn cọc, không giao dịch, giữ sân như cũ); khách vẫn thấy chờ duyệt", async () => {
      expect((await getBooking(booking.bookingId)).status).toBe("PENDING_APPROVAL");
      expect((await getInvoice(booking.bookingId)).deposit_source).toBeNull();
      expect(await getPayments(booking.bookingId)).toHaveLength(0);
      expect((await getActiveSlotLocks(booking.bookingId)).map((l) => l.expires_at.getTime()).sort()).toEqual(locksBefore);
      await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible();
      const secondTab = await actor("MGR-A1");
      await fullLoad(secondTab, QUEUE_URL.manager);
      await expect(queueRow(secondTab, booking.bookingCode), "hàng chờ tải lại vẫn có đơn").toBeVisible({ timeout: 30_000 });
      await secondTab.close();
    }, pages);

    await step(manager, "Bước 4: chạy lại TADSS, chờ /health/ready rồi thêm 15 giây", async () => {
      await startTadss();
    }, { screenshot: false });

    await step(manager, "Bước 5: Quản lý bấm Thử lại ngay ⇒ cùng nội dung, duyệt thành công; trang khách tự đổi sang đã duyệt", async () => {
      const retry = waitForPost(manager, `/api/bookings/${booking.bookingId}/approve`);
      await manager.getByRole("button", { name: "Thử lại ngay" }).click();
      const response = await retry;
      expect(response.status()).toBe(200);
      const data = (await envelope<ApprovalResponse>(response)).data;
      expect(data).toMatchObject({ approvalResult: "APPROVED", status: "PENDING", depositSource: "MANAGER", depositRate: 0.3 });
      const total = Number((await getInvoice(booking.bookingId)).final_total);
      expect(data?.depositAmount).toBe(roundVnd(total * 0.3));
      await expect(queueRow(manager, booking.bookingCode)).toHaveCount(0);
      await expect(customer.getByText("Tiền cọc (30 %)")).toBeVisible({ timeout: 30_000 });
    }, pages);

    await step(manager, "Bước 6: TADSS có đúng một lần duyệt của Quản lý, khóa chống trùng là {decisionId}:APPROVE", async () => {
      const decisionId = (await getBooking(booking.bookingId)).tadss_decision_id ?? "";
      const overrides = await getOverrides(decisionId);
      expect(overrides, "K-OVR(1)").toHaveLength(1);
      expect(overrides[0].action).toBe("APPROVE");
      expect(num(overrides[0].deposit_rate)).toBe(0.3);
      expect(overrides[0].actor_id.toLowerCase()).toBe(run.users["MGR-A1"].id.toLowerCase());
      expect(overrides[0].idempotency_key).toBe(`${decisionId}:APPROVE`);
    }, { screenshot: false });
  } finally {
    await restoreDeploy();
    if (bookingId) await cancelAsCustomer(api, bookingId).catch(() => undefined);
  }
});

// ===== E2E-20 phần 2 (cuối nhóm): chờ thật tới khi đơn thành "không đến" =====

interface HistoryPayload {
  customer: { history?: { noShowCount?: number } };
}

test("E2E-20 — Khách không đến: đơn đánh không đến, giữ cọc, TADSS nhận kết cục, lần đặt sau phải chờ duyệt", async ({ actor }) => {
  test.setTimeout(100 * 60_000);
  loadGroup(GROUP);
  const state = loadNoShow();
  test.skip(state === null, "Phần 1 của E2E-20 không đặt được đơn (quá giờ hoặc đã hỏng)");
  const noShow = state as NoShowState;
  await restoreDeploy();
  const customer = await actor("CUS-NOSHOW");
  const staff = await actor("STAFF-A1");
  const manager = await actor("MGR-A1");
  const api = apiFor(customer.context());
  const startAt = vnInstant(noShow.date, noShow.start).getTime();
  const endAt = vnInstant(noShow.date, noShow.end).getTime();

  await step(customer, "Bước 1: không check-in; chờ quá giờ bắt đầu 15 phút + một chu kỳ job ⇒ đơn không đến, không hoàn tiền", async () => {
    const due = startAt + 15 * 60_000 + 7 * 60_000;
    await expect
      .poll(async () => (await getBooking(noShow.bookingId)).status, { timeout: Math.max(due - Date.now(), 60_000), intervals: [30_000] })
      .toBe("NO_SHOW");
    expect(await countRefunds(noShow.bookingId), "không có khoản hoàn").toBe(0);
    expect((await getPayments(noShow.bookingId)).filter((p) => p.status === "SUCCESS").length, "tiền cọc giữ lại").toBe(1);
  }, { screenshot: false });

  await step(customer, "Bước 2: khách và nhân viên mở chi tiết ⇒ cùng trạng thái Không đến", async () => {
    const detail = await api.get<BookingDetail>(`/api/me/bookings/${noShow.bookingId}`);
    expect(detail.status).toBe("NO_SHOW");
    await fullLoad(customer, "/bookings");
    await expect(historyCard(customer, noShow.bookingCode)).toContainText("Không đến", { timeout: 15_000 });
    const drawer = await openStaffBooking(staff, noShow.bookingId, noShow.bookingCode);
    await expect(drawer).toContainText("Không đến");
  }, { pages: [customer, staff], labels: ["Khách", "Nhân viên"] });

  await step(customer, "Bước 3: qua giờ kết thúc chơi ⇒ TADSS nhận kết cục NO_SHOW (tối đa 2 chu kỳ job outcome)", async () => {
    const due = endAt + 12 * 60_000;
    await expect
      .poll(async () => (await getOutcomes(noShow.decisionId)).length, { timeout: Math.max(due - Date.now(), 60_000), intervals: [30_000] })
      .toBeGreaterThan(0);
    expect((await getOutcomes(noShow.decisionId)).map((o) => o.outcome), "K-OUT").toEqual(["NO_SHOW"]);
  }, { screenshot: false });

  await step(customer, "Bước 4: khách đặt slot giá thường, giờ xa ⇒ TADSS chuyển sang chờ duyệt vì đủ 2 lần không đến; dọn: Quản lý từ chối", async () => {
    const slot = farA(4, "20:00", "21:00");
    const data = await createOnlineBooking(api, slot.date, slot.api);
    expect(data.status).toBe("PENDING_APPROVAL");
    const decision = await kDec(await getBooking(data.bookingId));
    expect(decision.status).toBe("NEED_APPROVAL");
    expect(decision.reason_code).toBe("NO_SHOW_HISTORY_REVIEW");
    const primary = (await getDecisionsWithPayload(data.bookingId)).find((row) => row.role === "PRIMARY");
    expect((primary?.request_payload as unknown as HistoryPayload | undefined)?.customer.history?.noShowCount, "lịch sử gửi TADSS có 2 lần không đến").toBe(2);
    await rejectApproval(apiFor(manager.context()), data.bookingId);
  }, { screenshot: false });
});

// ===== Kiểm dồn cuối nhóm =====

test("K-SC6 nhóm D — Bộ kiểm bất biến đơn đặt sân: 0 vi phạm; cờ bật và TADSS chạy lại bình thường", async () => {
  test.setTimeout(20 * 60_000);
  await restoreDeploy();
  expect(flagIsOn(), "cờ TADSS bật").toBe(true);
  expect(await tadssResponds("ready"), "TADSS sẵn sàng").toBe(true);
  const report = await test.step("Chạy bộ kiểm SC6 của BE trên DB bản deploy cho khoảng thời gian của nhóm", async () => runSc6(GROUP, closedSc6Window(GROUP)));
  await test.info().attach("Kết quả K-SC6 nhóm D", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  test.info().annotations.push({ type: "K-SC6", description: `${report.status}: ${report.checkedBookings} đơn, ${report.checkedDecisions} quyết định, ${report.violations.length} vi phạm` });
  expect(report.violations, "không vi phạm").toEqual([]);
  expect(report.status).toBe("PASS");
});
