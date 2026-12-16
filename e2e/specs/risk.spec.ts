// Nhóm R — chiến lược cọc theo rủi ro (đặc tả E2E Mục 5, E2E-26…E2E-38; plan 6D-C Mục 6.2): khách có thiệt hại (không đến, hủy muộn)
// đi `RiskAdjustedDecisionStrategy`, khách còn lại đi `DefaultDecisionStrategy`; bản deploy chạy cả ba strategy trên MỌI đơn (P6-95:
// một dòng PRIMARY + hai dòng SHADOW cho hai strategy còn lại, cùng `correlation_id`). Cuối nhóm kiểm dồn K-OUT và K-SC6.
// Số kỳ vọng tính ĐỘC LẬP bằng `helpers/risk.ts` (bảng đóng băng, suy giảm theo tuổi sự kiện) từ lịch sử dựng sẵn (`setup/history.ts`)
// và thời điểm gửi yêu cầu đọc lại từ request TADSS đã lưu; không viết tay số phần trăm nào.
// Lịch sử khách quyết định mức cọc, nên đơn thừa luôn dọn bằng quyền NHÂN VIÊN (lý do STAFF_CANCELLED, BE không tính vào lịch sử);
// khách tự hủy (kể cả chưa trả tiền) là một lần "hủy" (`n` + 1) nên chỉ dùng ở kịch bản cần đúng điều đó (E2E-31, E2E-37).
// Chạy được buổi tối: slot xa là một ngày thường cách hôm nay ≥ 23 ngày (nhóm A 20, B 21, C 22); E2E-31 cần slot cao điểm cách lúc
// chạy 3–23 giờ (hôm nay hoặc ngày mai); E2E-36 chờ hết hạn thanh toán thật (10 phút) nên xếp cuối.
import type { Locator, Page } from "@playwright/test";
import { apiFor, cancelAsStaff, createOnlineBooking, type BeApi, type OnlineBookingResult } from "../helpers/api";
import { expect, test } from "../helpers/actors";
import { fillBookingWizard, interceptVnPay, submitBooking, vnPayAmount } from "../helpers/booking-ui";
import {
  countDecisions,
  getActiveSlotLocks,
  getBooking,
  getDecisionsWithPayload,
  getInvoice,
  getOutcomes,
  getOverrides,
  getRefunds,
  type BookingRow,
  type DecisionWithPayload,
} from "../helpers/db";
import { closedSc6Window, expectOutcome, loadGroup } from "../helpers/group";
import { fullLoad, goTo } from "../helpers/nav";
import {
  expectedDepositAssessment,
  expectedDepositExplanation,
  expectedDepositRate,
  leadDaysBetween,
  type DepositAssessment,
} from "../helpers/risk";
import { runSc6 } from "../helpers/sc6";
import {
  confirmCustomerCancel,
  created,
  envelope,
  historyCard,
  kDec,
  num,
  openCancelDialog,
  queueRow,
  slotOn,
  waitForPost,
  QUEUE_URL,
  type ApprovalResponse,
  type BookingDetail,
  type Slot,
} from "../helpers/scenario";
import { fillWalkIn, openRefundQueue, openStaffBooking, refundRow, requestRefundConfirm, STAFF_BOOKINGS, submitRefundConfirm } from "../helpers/staff";
import { depositPercentText, isTadssPeak, moneyText, roundVnd, toHhmm, vnDate, vnd, vnInstant, vnWeekdayDate } from "../helpers/slots";
import { step } from "../helpers/step";
import { expectToast } from "../helpers/toasts";
import { payFake } from "../helpers/vnpay";
import { loadRun, type CustomerAlias } from "../setup/env";
import {
  historyCounts,
  historyEventOf,
  historyEvents,
  MAX_HISTORY_EVENTS,
  SEED_HISTORY,
  type HistoryCounts,
  type HistoryEvent,
  type PastBooking,
} from "../setup/history";
import { addPastBooking } from "../setup/seed";

const GROUP = "R";
/** Slot xa: ngày thường đầu tiên cách hôm nay ≥ 23 ngày (giờ cao điểm 17:00–21:00, giờ thấp điểm buổi sáng) */
const FAR_DAYS = 23;
const RISK = "RiskAdjustedDecisionStrategy";
const DEFAULT = "DefaultDecisionStrategy";
const MOCK = "MockAlternativeDecisionStrategy";
const STRATEGIES = [DEFAULT, MOCK, RISK];
const RISK_REASON = "RISK_ADJUSTED_DEPOSIT";
const APPROVE_RATE = 0.6;
const APPROVE_REASON = "E2E: khách đã gọi điện xác nhận, duyệt cọc 60 %";

/** Mức nền Default kỳ vọng (bản deploy: STANDARD 50 %, GOLD 30 %, giảm giờ thấp điểm 30 % chỉ cho STANDARD / SILVER chưa từng không đến) */
interface Base {
  rate: number;
  reason: "TIER_DEPOSIT" | "OFF_PEAK_DEPOSIT";
}
const PEAK: Base = { rate: 0.5, reason: "TIER_DEPOSIT" };
const OFF_PEAK: Base = { rate: 0.3, reason: "OFF_PEAK_DEPOSIT" };
const GOLD: Base = { rate: 0.3, reason: "TIER_DEPOSIT" };

/** Lịch sử kỳ vọng BE gửi TADSS: bộ đếm + sự kiện có ngày (mới nhất trước, tối đa 20) */
interface History {
  counts: HistoryCounts;
  events: HistoryEvent[];
}

/** Request / response đã lưu ở `tadss.decision_executions` (contract v3), chỉ các trường kịch bản đọc */
interface RequestPayload {
  requestedAt: string;
  totalPrice: number;
  items: { startTime: string }[];
  customer: {
    tier: string;
    history: {
      noShowCount: number;
      cancelledCount: number;
      completedCount: number;
      lateCancelledCount: number;
      paymentExpiredCount: number;
      events: { type: string; occurredAt: string }[];
    } | null;
  };
}

interface ResponsePayload {
  reasonCode: string;
  reasons: string[];
  riskAssessment: {
    baseDepositRate: number;
    riskScore: number;
    adverseCount: number;
    settledCount: number;
    lastAdverseAt: string | null;
    completionsToBaseRate: number | null;
  } | null;
}

/** Kết quả đã kiểm của một đơn (K-RISK hoặc K-BASE) */
interface Checked {
  booking: BookingRow;
  primary: DecisionWithPayload;
  rate: number;
  deposit: number;
  finalTotal: number;
  requestedAt: Date;
  leadDays: number;
  assessment: DepositAssessment | null;
  explanation: string | null;
}

// ===== Slot =====

function far(index: number, start: string, end: string): Slot {
  return slotOn("A", "standard", [index], start, end, vnWeekdayDate(FAR_DAYS));
}

/** Slot cao điểm 1 giờ hôm nay hoặc ngày mai, bắt đầu cách bây giờ 3–23 giờ (mốc hoàn 50 % khi hủy vài phút sau); null nếu không có */
function nearPeakSlot(index: number): Slot | null {
  const now = Date.now();
  for (const days of [0, 1]) {
    const date = vnDate(days);
    for (let minutes = 6 * 60; minutes + 60 <= 22 * 60; minutes += 30) {
      const start = toHhmm(minutes);
      const lead = vnInstant(date, start).getTime() - now;
      if (isTadssPeak(date, start) && lead >= 3 * 3_600_000 && lead <= 23 * 3_600_000) {
        return slotOn("A", "standard", [index], start, toHhmm(minutes + 60), date);
      }
    }
  }
  return null;
}

// ===== Lịch sử kỳ vọng =====

/** Lịch sử dựng sẵn của khách; ngày của sự kiện tính theo ngày dựng dữ liệu (giờ VN) */
function seeded(alias: CustomerAlias): History {
  const entries = SEED_HISTORY[alias] ?? [];
  return { counts: historyCounts(entries), events: historyEvents(entries, vnDate(0, new Date(loadRun().createdAt))) };
}

/** Thêm một sự kiện vào lịch sử kỳ vọng: tăng đúng một bộ đếm, xếp lại mới nhất trước như BE */
function withEvent(history: History, event: HistoryEvent, counter: keyof HistoryCounts): History {
  const events = [...history.events, event]
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    .slice(0, MAX_HISTORY_EVENTS);
  return { counts: { ...history.counts, [counter]: history.counts[counter] + 1 }, events };
}

const adverseOf = (counts: Pick<HistoryCounts, "noShow" | "lateCancelled">) => counts.noShow + counts.lateCancelled;

// ===== Kiểm quyết định =====

/** Đọc đủ ba dòng quyết định của đơn (ghi SHADOW chạy nền sau PRIMARY nên chờ tối đa 30 giây) */
async function decisionRows(bookingId: string): Promise<DecisionWithPayload[]> {
  let rows: DecisionWithPayload[] = [];
  await expect
    .poll(
      async () => {
        rows = await getDecisionsWithPayload(bookingId);
        return rows.length;
      },
      { message: "một dòng PRIMARY + hai dòng SHADOW (P6-95)", timeout: 30_000, intervals: [1_000] },
    )
    .toBe(3);
  return rows;
}

/**
 * Cả ba strategy chạy trên đơn: đúng một PRIMARY của `primaryStrategy`, hai SHADOW là hai strategy còn lại, cùng `correlation_id`
 * (K-DEC bổ sung cho nhóm R theo P6-95). Trả dòng PRIMARY và dòng của từng strategy.
 */
async function threeStrategies(booking: BookingRow, primaryStrategy: string): Promise<{ primary: DecisionWithPayload; byStrategy: Map<string, DecisionWithPayload> }> {
  const decision = await kDec(booking);
  const rows = await decisionRows(booking.id);
  const primary = rows.find((row) => row.role === "PRIMARY");
  if (!primary) throw new Error("E2E: không có dòng PRIMARY");
  expect(primary.decision_id).toBe(decision.decision_id);
  expect(primary.strategy_name, "strategy chính theo định tuyến HasAdverseHistory").toBe(primaryStrategy);
  const shadows = rows.filter((row) => row.role === "SHADOW").map((row) => row.strategy_name);
  expect(shadows.sort(), "SHADOW là hai strategy còn lại").toEqual(STRATEGIES.filter((name) => name !== primaryStrategy).sort());
  for (const row of rows) expect(row.correlation_id, `${row.role} ${row.strategy_name} cùng correlation_id`).toBe(primary.correlation_id);
  return { primary, byStrategy: new Map(rows.map((row) => [row.strategy_name, row])) };
}

/** BE gửi đúng bộ đếm và đúng danh sách sự kiện có ngày của lịch sử kỳ vọng */
function expectSentHistory(request: RequestPayload, history: History): void {
  const sent = request.customer.history;
  expect(sent, "khách có lịch sử thì BE gửi history").not.toBeNull();
  expect({
    completed: sent?.completedCount,
    noShow: sent?.noShowCount,
    cancelled: sent?.cancelledCount,
    lateCancelled: sent?.lateCancelledCount,
    paymentExpired: sent?.paymentExpiredCount,
  }).toEqual(history.counts);
  const events = (sent?.events ?? []).map((item) => ({ type: item.type, at: new Date(item.occurredAt).toISOString() }));
  expect(events, "sự kiện có ngày (mới nhất trước)").toEqual(history.events.map((item) => ({ type: item.type, at: item.occurredAt.toISOString() })));
}

/**
 * K-RISK(r) / K-BASE(s) (đặc tả E2E nhóm R, cập nhật theo P6-95) cho đơn TADSS đã duyệt tự động.
 * `history` = lịch sử kỳ vọng (null: khách sạch, chỉ kiểm BE không gửi thiệt hại nào). Số kỳ vọng tính từ `requestedAt` thật của request.
 */
async function checkApproved(bookingId: string, history: History | null, base: Base): Promise<Checked> {
  const booking = await getBooking(bookingId);
  const routed = history !== null && adverseOf(history.counts) > 0;
  const { primary, byStrategy } = await threeStrategies(booking, routed ? RISK : DEFAULT);
  const request = primary.request_payload as unknown as RequestPayload;
  const response = primary.response_payload as unknown as ResponsePayload;
  const requestedAt = new Date(request.requestedAt);
  const start = new Date(Math.min(...request.items.map((item) => new Date(item.startTime).getTime())));
  const leadDays = leadDaysBetween(requestedAt, start);
  if (history) expectSentHistory(request, history);
  else expect(adverseOf({ noShow: request.customer.history?.noShowCount ?? 0, lateCancelled: request.customer.history?.lateCancelledCount ?? 0 })).toBe(0);

  const assessment = history ? expectedDepositAssessment({ baseRate: base.rate, counts: history.counts, events: history.events, requestedAt, leadDays }) : null;
  const raised = assessment?.raised ?? false;
  const rate = raised && assessment ? assessment.rate : base.rate;
  if (history) expect(expectedDepositRate({ baseRate: base.rate, counts: history.counts, events: history.events, requestedAt, leadDays })).toBe(rate);
  const invoice = await getInvoice(bookingId);
  const finalTotal = Number(invoice.final_total);
  const deposit = roundVnd(finalTotal * rate);
  const explanation = expectedDepositExplanation(raised ? assessment : null, rate);

  expect(request.totalPrice, "TADSS tính cọc trên đúng tổng tiền của hóa đơn").toBe(finalTotal);
  expect(primary.status).toBe("APPROVED");
  expect(num(primary.deposit_rate)).toBe(rate);
  expect(num(primary.deposit_amount)).toBe(deposit);
  expect(num(invoice.deposit_rate)).toBe(rate);
  expect(num(invoice.deposit_amount)).toBe(deposit);
  expect(invoice.deposit_source).toBe("TADSS");
  expect(booking.deposit_explanation, "câu giải thích lưu cùng đơn").toBe(explanation);

  const defaultRow = byStrategy.get(DEFAULT);
  expect(defaultRow?.status, "Default (nền)").toBe("APPROVED");
  expect(num(defaultRow?.deposit_rate ?? null)).toBe(base.rate);
  expect(defaultRow?.reason_code).toBe(base.reason);

  if (raised && assessment) {
    // K-RISK(r)
    expect(primary.reason_code).toBe(RISK_REASON);
    expect(response.reasons.some((line) => /bảng smashcourt-v1 \(SHA-256 [0-9a-fA-F]{64}\)/.test(line)), "lý do có id và SHA-256 bảng").toBe(true);
    expect(response.riskAssessment).toMatchObject({
      baseDepositRate: base.rate,
      adverseCount: assessment.adverseCount,
      settledCount: assessment.settledCount,
      completionsToBaseRate: assessment.completionsToBase,
    });
    expect(response.riskAssessment?.lastAdverseAt ? new Date(response.riskAssessment.lastAdverseAt).toISOString() : null).toBe(
      assessment.lastAdverseAt?.toISOString() ?? null,
    );
    expect(num(defaultRow?.deposit_rate ?? null) ?? 1, "SHADOW Default cọc thấp hơn").toBeLessThan(rate);
  } else {
    // K-BASE(s): strategy chính trả đúng quyết định nền, không có số liệu giải thích; RiskAdjusted (chính hay shadow) không đổi gì
    expect(primary.reason_code).toBe(base.reason);
    expect(response.riskAssessment).toBeNull();
    const riskRow = byStrategy.get(RISK);
    expect([riskRow?.status, num(riskRow?.deposit_rate ?? null), riskRow?.reason_code], "RiskAdjusted giữ nguyên nền").toEqual(["APPROVED", base.rate, base.reason]);
  }
  test.info().annotations.push({
    type: booking.booking_code,
    description: `${primary.strategy_name}: cọc ${depositPercentText(rate)} (nền ${depositPercentText(base.rate)}, ${primary.reason_code})${explanation ? ` — "${explanation}"` : ""}`,
  });
  return { booking, primary, rate, deposit, finalTotal, requestedAt, leadDays, assessment: raised ? assessment : null, explanation };
}

/** Response của BE lúc đặt và chi tiết đơn của khách khớp số đã kiểm */
async function expectCustomerView(api: BeApi, data: OnlineBookingResult, checked: Checked): Promise<void> {
  expect(data.status).toBe("PENDING");
  expect(data.depositSource).toBe("TADSS");
  expect(data.depositRate).toBe(checked.rate);
  expect(data.depositAmount).toBe(checked.deposit);
  expect(data.remainingAmount).toBe(checked.finalTotal - checked.deposit);
  expect(data.depositExplanation, "response của POST /api/bookings/online").toBe(checked.explanation);
  const detail = await api.get<BookingDetail>(`/api/me/bookings/${data.bookingId}`);
  expect(detail.depositRate).toBe(checked.rate);
  expect(detail.depositAmount).toBe(checked.deposit);
  expect(detail.depositExplanation, "GET /api/me/bookings/{id}").toBe(checked.explanation);
}

// ===== Màn hình =====

/** Trang kết quả đặt sân của khách: nhãn phần trăm, tiền cọc và câu giải thích (hoặc không có câu nào) */
async function expectResultPage(page: Page, bookingId: string, checked: Checked): Promise<void> {
  await fullLoad(page, `/bookings/result?bookingId=${bookingId}`);
  await expect(page.getByText(`Tiền cọc (${depositPercentText(checked.rate)})`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(moneyText(checked.deposit)).first()).toBeVisible();
  await expectExplanation(page.locator("body"), checked.explanation);
}

async function expectExplanation(box: Locator, explanation: string | null): Promise<void> {
  if (explanation) await expect(box.getByText(explanation, { exact: true })).toBeVisible({ timeout: 15_000 });
  else await expect(box.getByText(/mức thường/)).toHaveCount(0);
}

/** Khách mở chi tiết đơn từ Lịch sử: nhãn phần trăm và câu giải thích */
async function expectHistoryDetail(page: Page, bookingCode: string, rate: number | null, explanation: string | null): Promise<void> {
  await goTo(page, "/bookings");
  await historyCard(page, bookingCode).getByRole("button", { name: "Xem chi tiết" }).click();
  const modal = page.getByRole("dialog", { name: "Chi tiết đặt sân" });
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await expect(modal).toContainText(bookingCode);
  if (rate !== null) await expect(modal).toContainText(depositPercentText(rate));
  await expectExplanation(modal, explanation);
}

/** Dòng "Số tiền hoàn lại" của hộp hủy có đúng `amount` (bỏ qua phần ngoặc ngay sau nhãn, như E2E-16) */
function refundText(amount: number): RegExp {
  return new RegExp(`Số tiền hoàn lại(?:\\s*\\([^)]*\\))?[^\\d]*${moneyText(amount).source}`, "i");
}

/** Dọn đơn chưa trả tiền bằng quyền nhân viên: lý do STAFF_CANCELLED, không cộng vào lịch sử của khách */
async function cleanupByStaff(staffApi: BeApi, bookingIds: string[]): Promise<void> {
  for (const id of bookingIds) {
    await cancelAsStaff(staffApi, id);
    const row = await getBooking(id);
    expect([row.status, row.cancel_source, row.cancel_reason]).toEqual(["CANCELLED", "STAFF", "STAFF_CANCELLED"]);
  }
}

// ===== E2E-26 =====

test("E2E-26 — Khách sạch đi Default: cọc như Default, giờ thấp điểm vẫn giảm, không có câu giải thích", async ({ actor }) => {
  loadGroup(GROUP);
  const peak = far(0, "18:00", "19:00");
  const offPeak = far(0, "10:00", "11:00");
  const customer = await actor("CUS-STD");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());

  const first = await step(customer, "Bước 1: khách sạch đặt giờ cao điểm trên giao diện ⇒ cọc 50 % của Default, trang kết quả không có câu giải thích", async () => {
    await fillBookingWizard(customer, peak.ui);
    const data = created(await submitBooking(customer));
    // Chờ trang kết quả tải xong rồi mới gọi API cùng phiên (BE xoay refresh token, không gọi song song với trang)
    await customer.waitForURL(/\/bookings\/result/);
    await expect(customer.getByText(`Tiền cọc (${depositPercentText(PEAK.rate)})`)).toBeVisible({ timeout: 30_000 });
    const checked = await checkApproved(data.bookingId, null, PEAK);
    await expectCustomerView(api, data, checked);
    await expectExplanation(customer.locator("body"), null);
    return data;
  });

  const second = await step(customer, "Bước 2: khách sạch đặt giờ thấp điểm ⇒ cọc 30 % (OFF_PEAK_DEPOSIT) của Default, không có câu giải thích", async () => {
    const data = await createOnlineBooking(api, offPeak.date, offPeak.api);
    const checked = await checkApproved(data.bookingId, null, OFF_PEAK);
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    return data;
  });

  await step(customer, "Bước 3: dọn hai đơn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [first.bookingId, second.bookingId]), { screenshot: false });
});

// ===== E2E-27 =====

test("E2E-27 — Một lần không đến bị nâng cọc đúng số tính trước, khách thấy câu giải thích", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = far(1, "18:00", "19:00");
  const customer = await actor("CUS-P1");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());

  const { data, checked } = await step(customer, "Bước 1: khách có một lần không đến đặt giờ cao điểm trên giao diện ⇒ RiskAdjusted nâng cọc (K-RISK)", async () => {
    await fillBookingWizard(customer, slot.ui);
    const result = created(await submitBooking(customer));
    await customer.waitForURL(/\/bookings\/result/);
    await expect(customer.getByText(/Tiền cọc \(/).first()).toBeVisible({ timeout: 30_000 });
    const value = await checkApproved(result.bookingId, seeded("CUS-P1"), PEAK);
    expect(value.assessment?.adverseCount).toBe(1);
    await expectCustomerView(api, result, value);
    return { data: result, checked: value };
  });

  await step(customer, "Bước 2: trang kết quả và chi tiết đơn ⇒ tiền cọc round(F × r) và đúng câu giải thích (1 lần thiệt hại, ngày lần không đến)", async () => {
    await expect(customer.getByText(`Tiền cọc (${depositPercentText(checked.rate)})`)).toBeVisible();
    await expect(customer.getByText(moneyText(checked.deposit)).first()).toBeVisible();
    await expectExplanation(customer.locator("body"), checked.explanation);
    await expectHistoryDetail(customer, data.bookingCode, checked.rate, checked.explanation);
  });

  await step(customer, "Bước 3–4: GET /api/me/bookings/{id} trùng câu ở bước 2 (đã kiểm ở bước 1); dọn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [data.bookingId]), {
    screenshot: false,
  });
});

// ===== E2E-28 =====

test("E2E-28 — Hay hủy muộn bị nâng cả giờ thấp điểm: cùng mức nâng, câu khác ở mức thường và số lần còn lại", async ({ actor }) => {
  loadGroup(GROUP);
  const customer = await actor("CUS-P3");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());

  const peak = await step(customer, "Bước 1: khách có bốn lần hủy muộn đặt giờ cao điểm ⇒ K-RISK, câu nêu 4 lần thiệt hại", async () => {
    const slot = far(2, "18:00", "19:00");
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, seeded("CUS-P3"), PEAK);
    expect(checked.assessment?.adverseCount).toBe(4);
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    return { data, checked };
  });

  const offPeak = await step(customer, "Bước 2: đặt giờ thấp điểm ⇒ nền Default 30 % (Default không xét hủy muộn), RiskAdjusted vẫn nâng cùng mức", async () => {
    const slot = far(2, "10:00", "11:00");
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, seeded("CUS-P3"), OFF_PEAK);
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    expect(checked.rate, "cùng mức nâng ở hai giờ").toBe(peak.checked.rate);
    expect(checked.assessment?.completionsToBase ?? 0, "nền thấp hơn thì cần chơi đủ nhiều lần hơn").toBeGreaterThan(peak.checked.assessment?.completionsToBase ?? 0);
    expect(checked.explanation).not.toBe(peak.checked.explanation);
    return { data, checked };
  });

  await step(customer, "Bước 3: dọn hai đơn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [peak.data.bookingId, offPeak.data.bookingId]), {
    screenshot: false,
  });
});

// ===== E2E-29 =====

test("E2E-29 — Chỉ hủy đúng hạn không bị nâng: khách không vào RiskAdjusted", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = far(3, "18:00", "19:00");
  const customer = await actor("CUS-P6");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());

  const data = await step(customer, "Bước 1: khách có ba lần hủy sớm (hoàn 100 %) đặt giờ cao điểm ⇒ Default 50 % (K-BASE), không có câu giải thích", async () => {
    const result = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(result.bookingId, seeded("CUS-P6"), PEAK);
    expect(checked.primary.strategy_name).toBe(DEFAULT);
    await expectCustomerView(api, result, checked);
    await expectResultPage(customer, result.bookingId, checked);
    return result;
  });

  await step(customer, "Bước 2: dọn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [data.bookingId]), { screenshot: false });
});

// ===== E2E-30 =====

test("E2E-30 — Hai lần không đến vẫn chờ duyệt: RiskAdjusted giữ nguyên, khách trả đúng mức Quản lý duyệt", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = far(4, "18:00", "19:00");
  const manager = await actor("MGR-A1");
  await fullLoad(manager, QUEUE_URL.manager);
  const customer = await actor("CUS-REVIEW");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const pages = { pages: [customer, manager], labels: ["Khách", "Quản lý"] };

  const booking = await step(customer, "Bước 1: khách có hai lần không đến đặt sân ⇒ chờ duyệt; RiskAdjusted là strategy chính nhưng giữ quyết định nền", async () => {
    const data = await createOnlineBooking(api, slot.date, slot.api);
    expect(data.status).toBe("PENDING_APPROVAL");
    expect(data.depositExplanation).toBeNull();
    const row = await getBooking(data.bookingId);
    const { primary, byStrategy } = await threeStrategies(row, RISK);
    const response = primary.response_payload as unknown as ResponsePayload;
    expect([primary.status, primary.reason_code]).toEqual(["NEED_APPROVAL", "NO_SHOW_HISTORY_REVIEW"]);
    expect(response.riskAssessment, "không có số liệu giải thích").toBeNull();
    expect([byStrategy.get(DEFAULT)?.status, byStrategy.get(DEFAULT)?.reason_code]).toEqual(["NEED_APPROVAL", "NO_SHOW_HISTORY_REVIEW"]);
    expect(row.deposit_explanation).toBeNull();
    expect((primary.request_payload as unknown as RequestPayload).customer.history?.noShowCount).toBe(2);
    await fullLoad(customer, `/bookings/result?bookingId=${data.bookingId}`);
    await expect(customer.getByRole("heading", { name: "Chờ chi nhánh xác nhận" })).toBeVisible();
    await expectExplanation(customer.locator("body"), null);
    return data;
  });

  const approval = await step(manager, `Bước 2: Quản lý duyệt ${APPROVE_RATE * 100} % ⇒ K-OVR(1), đơn chờ thanh toán round(F × ${APPROVE_RATE})`, async () => {
    await queueRow(manager, booking.bookingCode).getByRole("button", { name: "Duyệt" }).click({ timeout: 30_000 });
    await expect(manager.getByRole("heading", { name: "Duyệt đơn đặt sân" })).toBeVisible();
    await manager.getByLabel("Tỷ lệ cọc (%)").fill(String(APPROVE_RATE * 100));
    await manager.getByLabel("Lý do duyệt").fill(APPROVE_REASON);
    const approve = waitForPost(manager, `/api/bookings/${booking.bookingId}/approve`);
    await manager.getByRole("button", { name: "Xác nhận duyệt" }).click();
    const response = await approve;
    expect(response.status()).toBe(200);
    const data = (await envelope<ApprovalResponse>(response)).data;
    const total = Number((await getInvoice(booking.bookingId)).final_total);
    const deposit = roundVnd(total * APPROVE_RATE);
    expect(data).toMatchObject({ approvalResult: "APPROVED", status: "PENDING", depositSource: "MANAGER", depositRate: APPROVE_RATE, depositAmount: deposit });
    await expectToast(manager, "Duyệt đơn đặt sân thành công");
    const decisionId = (await getBooking(booking.bookingId)).tadss_decision_id ?? "";
    const overrides = await getOverrides(decisionId);
    expect(overrides, "K-OVR(1)").toHaveLength(1);
    expect([overrides[0].action, num(overrides[0].deposit_rate), num(overrides[0].deposit_amount)]).toEqual(["APPROVE", APPROVE_RATE, deposit]);
    return { deposit };
  }, pages);

  await step(customer, "Bước 3: khách thanh toán ⇒ link VNPay đúng round(F × 0,6); thanh toán giả thành công ⇒ đơn đã cọc", async () => {
    await fullLoad(customer, `/bookings/result?bookingId=${booking.bookingId}`);
    await expect(customer.getByText(`Tiền cọc (${depositPercentText(APPROVE_RATE)})`)).toBeVisible({ timeout: 30_000 });
    const paymentUrl = await interceptVnPay(customer);
    await customer.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    expect(vnPayAmount(paymentUrl() ?? "")).toBe(approval.deposit);
    expect((await payFake(booking.bookingId, "00", customer)).rspCode).toBe("00");
    await expect(customer.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    expect((await getBooking(booking.bookingId)).status).toBe("PAID_ONLINE");
    expect((await getBooking(booking.bookingId)).deposit_explanation).toBeNull();
  });
  // Đơn đã trả cọc để bước dọn cuối lượt hủy (như nhóm A): hủy giữa nhóm tạo khoản hoàn chờ xác nhận nằm trong khoảng K-SC6
});

// ===== E2E-31 =====

test("E2E-31 — Bị nâng rồi trả tiền và hủy ở mốc 50 %: một số cọc và một số hoàn ở mọi nơi", async ({ actor }) => {
  test.setTimeout(10 * 60_000);
  loadGroup(GROUP);
  const slot = nearPeakSlot(0);
  test.skip(!slot, "Không có slot cao điểm cách lúc chạy 3–23 giờ (hôm nay hoặc ngày mai)");
  if (!slot) return;
  const customer = await actor("CUS-R6");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());

  const { data, checked } = await step(customer, `Bước 1: khách có một lần không đến đặt ${slot.date} ${slot.start} (cách lúc đặt 3–23 giờ) ⇒ K-RISK`, async () => {
    const result = await createOnlineBooking(api, slot.date, slot.api);
    const value = await checkApproved(result.bookingId, seeded("CUS-R6"), PEAK);
    await expectCustomerView(api, result, value);
    return { data: result, checked: value };
  }, { screenshot: false });

  await step(customer, "Bước 2: thanh toán qua link VNPay ⇒ số tiền trên VNPay = D; thanh toán giả thành công", async () => {
    await fullLoad(customer, `/bookings/result?bookingId=${data.bookingId}`);
    await expectExplanation(customer.locator("body"), checked.explanation);
    const paymentUrl = await interceptVnPay(customer);
    await customer.getByRole("button", { name: "Thanh toán cọc ngay" }).click();
    await expect.poll(paymentUrl, { message: "FE chuyển sang VNPay" }).not.toBeNull();
    expect(vnPayAmount(paymentUrl() ?? "")).toBe(checked.deposit);
    expect((await payFake(data.bookingId, "00", customer)).rspCode).toBe("00");
    await expect(customer.getByRole("heading", { name: "Thanh toán thành công!" })).toBeVisible();
    expect((await getBooking(data.bookingId)).status).toBe("PAID_ONLINE");
  });

  const refund = roundVnd(checked.deposit * 0.5);
  await step(customer, `Bước 3: khách hủy ⇒ hộp hủy báo hoàn 50 % = ${vnd(refund)} đ; BE ghi đúng số đó`, async () => {
    const info = await openCancelDialog(customer, data.bookingCode);
    expect(info).toContain("50%");
    expect(info).toMatch(refundText(refund));
    await confirmCustomerCancel(customer, data.bookingId);
    const row = await getBooking(data.bookingId);
    expect([row.status, row.cancel_reason, num(row.cancel_refund_percent)]).toEqual(["CANCELLED_PENDING_REFUND", "CUSTOMER_CANCELLED", 50]);
    expect((await getRefunds(data.bookingId)).map((r) => [Number(r.amount), r.status])).toEqual([[refund, "PENDING"]]);
  });

  const staff = await actor("STAFF-A1");
  await step(staff, "Bước 4: nhân viên mở Chờ hoàn tiền ⇒ Cần hoàn đúng số ở bước 3; xác nhận ⇒ khoản hoàn COMPLETED", async () => {
    await fullLoad(staff, STAFF_BOOKINGS);
    const queue = await openRefundQueue(staff);
    await expect(refundRow(queue, data.bookingCode)).toContainText(new RegExp(`Cần hoàn:\\s*${moneyText(refund).source}`));
    const dialog = await requestRefundConfirm(staff, queue, data.bookingCode);
    await expect(dialog).toContainText(`Xác nhận đã hoàn ${vnd(refund)}`);
    await submitRefundConfirm(staff, dialog, data.bookingId);
    await expect(refundRow(queue, data.bookingCode)).toHaveCount(0, { timeout: 15_000 });
    expect((await getBooking(data.bookingId)).status).toBe("CANCELLED_REFUNDED");
    expect((await getRefunds(data.bookingId)).map((r) => [Number(r.amount), r.status])).toEqual([[refund, "COMPLETED"]]);
  });

  await step(customer, "Bước 5: ghi outcome kỳ vọng CANCELLED_BY_CUSTOMER (kiểm dồn ở K-OUT cuối nhóm)", async () => {
    expectOutcome(GROUP, { scenario: "E2E-31", bookingCode: data.bookingCode, decisionId: checked.primary.decision_id, outcome: "CANCELLED_BY_CUSTOMER" });
  }, { screenshot: false });
});

// ===== E2E-32 =====

test("E2E-32 — Không đến từ lâu bị nâng ít hơn: thiệt hại 400 ngày trước suy giảm theo nửa đời 180 ngày", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = far(3, "19:00", "20:00");
  const customer = await actor("CUS-P9");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());

  const { data, checked } = await step(customer, "Bước 1: khách có một lần không đến cách đây 400 ngày đặt giờ cao điểm ⇒ K-RISK; request có sự kiện NO_SHOW đúng ngày", async () => {
    const result = await createOnlineBooking(api, slot.date, slot.api);
    const value = await checkApproved(result.bookingId, seeded("CUS-P9"), PEAK);
    await expectCustomerView(api, result, value);
    // Cùng lịch sử nhưng sự kiện mới (hình dạng P1, E2E-27) ở cùng thời điểm đặt thì mức cao hơn
    const fresh = expectedDepositRate({
      baseRate: PEAK.rate,
      counts: seeded("CUS-P1").counts,
      events: seeded("CUS-P1").events,
      requestedAt: value.requestedAt,
      leadDays: value.leadDays,
    });
    expect(value.rate, "thấp hơn khách không đến 3 ngày trước").toBeLessThan(fresh);
    test.info().annotations.push({ type: "so với E2E-27", description: `${depositPercentText(value.rate)} < ${depositPercentText(fresh)}` });
    return { data: result, checked: value };
  });

  await step(customer, "Bước 2: câu giải thích ghi ngày của lần không đến 400 ngày trước và số lần còn lại theo riskAssessment", async () => {
    await expectResultPage(customer, data.bookingId, checked);
  });

  await step(customer, "Bước 3: dọn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [data.bookingId]), { screenshot: false });
});

// ===== E2E-33 =====

test("E2E-33 — Khách sửa mình: chơi đủ thêm một lần thì cọc giảm và số lần còn lại giảm đúng 1", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const customer = await actor("CUS-P7");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());
  let history = seeded("CUS-P7");

  const first = await step(customer, "Bước 1: khách có một lần không đến, chưa lần nào chơi đủ, đặt giờ cao điểm ⇒ K-RISK", async () => {
    const slot = far(4, "19:00", "20:00");
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, history, PEAK);
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    return { data, checked };
  });

  await step(customer, "Bước 2: dọn đơn bằng quyền nhân viên; dựng thêm một đơn chơi đủ đã kết thúc hôm qua ⇒ lịch sử n 2, k 1", async () => {
    await cleanupByStaff(staffApi, [first.data.bookingId]);
    const past: PastBooking = { daysAgo: 1, start: "08:00", end: "09:00", status: "COMPLETED" };
    await addPastBooking(run.users["CUS-P7"].id, past);
    history = withEvent(history, historyEventOf(past, vnDate(0)), "completed");
  }, { screenshot: false });

  await step(customer, "Bước 3: đặt slot cao điểm thứ hai ⇒ cọc thấp hơn bước 1, số lần còn lại giảm đúng 1", async () => {
    const slot = far(4, "20:00", "21:00");
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, history, PEAK);
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    expect(checked.rate).toBeLessThan(first.checked.rate);
    expect(checked.assessment?.completionsToBase).toBe((first.checked.assessment?.completionsToBase ?? 0) - 1);
    await cleanupByStaff(staffApi, [data.bookingId]);
  });
});

// ===== E2E-34 =====

test("E2E-34 — Khách GOLD bị nâng từ nền 30 % của hạng (giờ thấp điểm không có giảm riêng)", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = far(1, "10:00", "11:00");
  const customer = await actor("CUS-P5");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());

  const data = await step(customer, "Bước 1: khách GOLD có một lần không đến đặt giờ thấp điểm ⇒ nền TIER_DEPOSIT 30 % (không phải OFF_PEAK_DEPOSIT), K-RISK", async () => {
    const result = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(result.bookingId, seeded("CUS-P5"), GOLD);
    expect((checked.primary.request_payload as unknown as RequestPayload).customer.tier).toBe("GOLD");
    await expectCustomerView(api, result, checked);
    await expectResultPage(customer, result.bookingId, checked);
    return result;
  });

  await step(customer, "Bước 2: dọn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [data.bookingId]), { screenshot: false });
});

// ===== E2E-35 =====

test("E2E-35 — Đặt tại quầy cho khách có thiệt hại: không qua TADSS, không có câu giải thích", async ({ actor }) => {
  loadGroup(GROUP);
  const run = loadRun();
  const slot = far(1, "20:00", "21:00");
  const staff = await actor("STAFF-A1");
  await fullLoad(staff, STAFF_BOOKINGS);
  const staffApi = apiFor(staff.context());

  const booking = await step(staff, "Bước 1: nhân viên đặt tại quầy cho khách có một lần không đến ⇒ đơn đã xác nhận, K-NODEC, không có câu giải thích", async () => {
    const form = await fillWalkIn(staff, slot, { customerName: run.users["CUS-P1"].fullName });
    const { response, data } = await form.submit();
    expect(response.ok(), `HTTP ${response.status()}`).toBe(true);
    expect(data).toMatchObject({ status: "CONFIRMED", source: "WALK_IN", depositRate: null, depositSource: null, depositExplanation: null });
    await expectToast(staff, "Tạo đơn đặt sân tại quầy thành công");
    const id = data?.id ?? "";
    expect(await countDecisions(id), "K-NODEC").toBe(0);
    const row = await getBooking(id);
    expect([row.source, row.tadss_decision_id, row.deposit_explanation]).toEqual(["WALK_IN", null, null]);
    return { id, code: data?.bookingCode ?? "" };
  });

  const customer = await actor("CUS-P1");
  await step(customer, "Bước 2: khách mở Lịch sử ⇒ thấy đơn, không có câu giải thích", async () => {
    await fullLoad(customer, "/bookings");
    await expectHistoryDetail(customer, booking.code, null, null);
  });

  await step(staff, "Bước 3: dọn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [booking.id]), { screenshot: false });
});

// ===== E2E-37 =====

test("E2E-37 — Bị nâng rồi hủy sớm: hoàn đủ, đơn sau giảm như có thêm một lượt (không tăng như hủy muộn)", async ({ actor }) => {
  test.setTimeout(10 * 60_000);
  loadGroup(GROUP);
  const customer = await actor("CUS-R12");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());
  let history = seeded("CUS-R12");

  const first = await step(customer, "Bước 1: khách có một lần không đến đặt slot cách hơn 24 giờ ⇒ K-RISK", async () => {
    const slot = far(0, "19:00", "20:00");
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, history, PEAK);
    await expectCustomerView(api, data, checked);
    return { data, checked };
  }, { screenshot: false });

  await step(customer, "Bước 2: thanh toán giả thành công; khách hủy ⇒ hoàn 100 % cọc đã trả", async () => {
    expect((await payFake(first.data.bookingId, "00")).rspCode).toBe("00");
    const info = await openCancelDialog(customer, first.data.bookingCode);
    expect(info).toContain("100%");
    expect(info).toMatch(refundText(first.checked.deposit));
    await confirmCustomerCancel(customer, first.data.bookingId);
    const row = await getBooking(first.data.bookingId);
    expect([row.status, row.cancel_reason, num(row.cancel_refund_percent)]).toEqual(["CANCELLED_PENDING_REFUND", "CUSTOMER_CANCELLED", 100]);
    expect((await getRefunds(first.data.bookingId)).map((r) => Number(r.amount))).toEqual([first.checked.deposit]);
    history = withEvent(history, { type: "CANCELLED", occurredAt: row.cancelled_at ?? new Date(0) }, "cancelled");
  });

  const staff = await actor("STAFF-A1");
  await step(staff, "Bước 2: nhân viên xác nhận hoàn đủ ⇒ khoản hoàn COMPLETED", async () => {
    await fullLoad(staff, STAFF_BOOKINGS);
    const queue = await openRefundQueue(staff);
    const dialog = await requestRefundConfirm(staff, queue, first.data.bookingCode);
    await expect(dialog).toContainText(`Xác nhận đã hoàn ${vnd(first.checked.deposit)}`);
    await submitRefundConfirm(staff, dialog, first.data.bookingId);
    expect((await getRefunds(first.data.bookingId)).map((r) => r.status)).toEqual(["COMPLETED"]);
  });

  await step(customer, "Bước 3: đặt slot cao điểm thứ hai ⇒ BE gửi thêm một lần hủy (không phải hủy muộn): n + 1, k giữ nguyên, cọc thấp hơn bước 1", async () => {
    const slot = far(0, "20:00", "21:00");
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, history, PEAK);
    expect(checked.assessment?.settledCount).toBe((first.checked.assessment?.settledCount ?? 0) + 1);
    expect(checked.assessment?.adverseCount).toBe(first.checked.assessment?.adverseCount);
    expect(checked.rate).toBeLessThan(first.checked.rate);
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    await cleanupByStaff(staffApi, [data.bookingId]);
  });
});

// ===== E2E-38 =====

test("E2E-38 — Nhân viên và Quản lý đúng chi nhánh thấy cùng mức cọc và câu giải thích; chi nhánh khác bị chặn", async ({ actor }) => {
  loadGroup(GROUP);
  const slot = far(1, "19:00", "20:00");
  const customer = await actor("CUS-P1");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());

  const { data, checked } = await step(customer, "Chuẩn bị: khách có một lần không đến đặt giờ cao điểm ⇒ bị nâng (K-RISK); màn của khách có câu giải thích", async () => {
    const result = await createOnlineBooking(api, slot.date, slot.api);
    const value = await checkApproved(result.bookingId, seeded("CUS-P1"), PEAK);
    expect(value.explanation).not.toBeNull();
    await expectCustomerView(api, result, value);
    await expectResultPage(customer, result.bookingId, value);
    return { data: result, checked: value };
  });

  const staff = await actor("STAFF-A1");
  const staffApi = apiFor(staff.context());
  for (const [label, page, basePath] of [
    ["Bước 1: nhân viên chi nhánh A", staff, STAFF_BOOKINGS],
    ["Bước 2: Quản lý chi nhánh A", await actor("MGR-A1"), "/manager/bookings"],
  ] as const) {
    await step(page, `${label} mở chi tiết đơn ⇒ mức cọc, tiền cọc và câu giải thích giống màn của khách`, async () => {
      const drawer = await openStaffBooking(page, data.bookingId, data.bookingCode, basePath);
      await expect(drawer).toContainText(depositPercentText(checked.rate));
      await expect(drawer).toContainText(moneyText(checked.deposit));
      await expectExplanation(drawer, checked.explanation);
      const detail = await apiFor(page.context()).get<BookingDetail>(`/api/bookings/details/${data.bookingId}`);
      expect([detail.depositRate, detail.depositAmount, detail.depositExplanation]).toEqual([checked.rate, checked.deposit, checked.explanation]);
    });
  }

  const managerB = await actor("MGR-B1");
  await step(managerB, "Bước 3: Quản lý chi nhánh B tìm đơn theo mã (kể cả truyền chi nhánh A) ⇒ danh sách không có; gọi chi tiết (hai API) ⇒ 403 FORBIDDEN", async () => {
    const managerBApi = apiFor(managerB.context());
    const byCode = `/api/bookings?bookingCode=${encodeURIComponent(data.bookingCode)}`;
    const codes = async (api: BeApi, path: string) => (await api.get<{ items: { bookingCode: string }[] }>(path)).items.map((item) => item.bookingCode);
    expect(await codes(staffApi, byCode), "đối chứng: nhân viên chi nhánh A tìm thấy").toContain(data.bookingCode);
    // BE thay chi nhánh trong bộ lọc bằng chi nhánh của chính Quản lý / nhân viên, nên truyền chi nhánh A vẫn chỉ ra đơn của B
    for (const path of [byCode, `${byCode}&branchId=${loadRun().branches.A.id}`]) {
      expect(await codes(managerBApi, path), `Quản lý B không thấy: ${path}`).not.toContain(data.bookingCode);
    }
    for (const path of [`/api/bookings/${data.bookingId}`, `/api/bookings/details/${data.bookingId}`]) {
      const response = await managerBApi.raw("GET", path);
      expect(response.status, path).toBe(403);
      expect(response.body?.code, path).toBe("FORBIDDEN");
    }
  }, { screenshot: false });

  await step(staff, "Bước 4: dọn bằng quyền nhân viên", async () => cleanupByStaff(staffApi, [data.bookingId]), { screenshot: false });
});

// ===== E2E-36 (chờ hết hạn thanh toán thật, xếp cuối) =====

test("E2E-36 — Bị nâng rồi không trả tiền: hết hạn thanh toán nhả slot, không phải thiệt hại, đơn kế tiếp cùng mức", async ({ actor }) => {
  test.setTimeout(25 * 60_000);
  loadGroup(GROUP);
  const slot = far(2, "19:00", "20:00");
  const customer = await actor("CUS-R11");
  await fullLoad(customer, "/");
  const api = apiFor(customer.context());
  const staffApi = apiFor((await actor("STAFF-A1")).context());
  let history = seeded("CUS-R11");

  const first = await step(customer, "Bước 1: khách có một lần không đến đặt slot, không thanh toán ⇒ K-RISK", async () => {
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, history, PEAK);
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    return { data, checked };
  });

  await step(customer, "Bước 2: chờ hạn thanh toán thật + một chu kỳ job ⇒ đơn hủy PAYMENT_EXPIRED do hệ thống, slot được nhả", async () => {
    const expiresAt = (await getInvoice(first.data.bookingId)).expires_at ?? new Date();
    await expect
      .poll(async () => (await getBooking(first.data.bookingId)).status, {
        message: "đơn hết hạn thanh toán",
        timeout: Math.max(expiresAt.getTime() + 3 * 60_000 - Date.now(), 30_000),
        intervals: [15_000],
      })
      .toBe("CANCELLED");
    const row = await getBooking(first.data.bookingId);
    expect([row.cancel_reason, row.cancel_source]).toEqual(["PAYMENT_EXPIRED", "SYSTEM"]);
    expect(await getActiveSlotLocks(first.data.bookingId)).toHaveLength(0);
    history = withEvent(history, { type: "PAYMENT_EXPIRED", occurredAt: row.cancelled_at ?? new Date(0) }, "paymentExpired");
  }, { screenshot: false });

  await step(customer, "Bước 3: đặt lại đúng slot vừa nhả ⇒ được; cùng mức (hết hạn thanh toán không đổi n, k)", async () => {
    const data = await createOnlineBooking(api, slot.date, slot.api);
    const checked = await checkApproved(data.bookingId, history, PEAK);
    // Bỏ sự kiện hết hạn khỏi lịch sử kỳ vọng thì mức không đổi: hết hạn thanh toán không tác động lên công thức
    const withoutExpiry = expectedDepositRate({
      baseRate: PEAK.rate,
      counts: { ...history.counts, paymentExpired: history.counts.paymentExpired - 1 },
      events: history.events.filter((item) => item.type !== "PAYMENT_EXPIRED"),
      requestedAt: checked.requestedAt,
      leadDays: checked.leadDays,
    });
    expect(checked.rate).toBe(withoutExpiry);
    // So với bước 1 chỉ lệch do lần không đến già thêm vài phút (suy giảm theo thời gian), tối đa 0,01 điểm phần trăm
    expect(Math.abs(checked.rate - first.checked.rate)).toBeLessThanOrEqual(0.0001 + 1e-9);
    test.info().annotations.push({ type: "hai đơn", description: `${depositPercentText(first.checked.rate)} ⇒ ${depositPercentText(checked.rate)}` });
    await expectCustomerView(api, data, checked);
    await expectResultPage(customer, data.bookingId, checked);
    await cleanupByStaff(staffApi, [data.bookingId]);
  });
});

// ===== Kiểm dồn cuối nhóm =====

test("K-OUT nhóm R — TADSS nhận đúng kết cục của đơn bị nâng rồi khách hủy", async () => {
  test.setTimeout(15 * 60_000);
  const { outcomes } = loadGroup(GROUP);
  test.skip(outcomes.length === 0, "Không kịch bản nào của nhóm ghi được outcome kỳ vọng (E2E-31 bị bỏ qua hoặc đã hỏng)");
  const deadline = Date.now() + 12 * 60_000;
  for (const expected of outcomes) {
    await test.step(`${expected.scenario} (${expected.bookingCode}): outcome ${expected.outcome}`, async () => {
      await expect
        .poll(async () => (await getOutcomes(expected.decisionId)).length, { timeout: Math.max(deadline - Date.now(), 10_000), intervals: [15_000] })
        .toBeGreaterThan(0);
      expect((await getOutcomes(expected.decisionId)).map((r) => r.outcome), "đúng một outcome").toEqual([expected.outcome]);
    });
  }
});

test("K-SC6 nhóm R — Bộ kiểm bất biến đơn đặt sân: 0 vi phạm", async () => {
  test.setTimeout(20 * 60_000);
  const report = await test.step("Chạy bộ kiểm SC6 của BE trên DB bản deploy cho khoảng thời gian của nhóm", async () => runSc6(GROUP, closedSc6Window(GROUP)));
  await test.info().attach("Kết quả K-SC6 nhóm R", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  test.info().annotations.push({ type: "K-SC6", description: `${report.status}: ${report.checkedBookings} đơn, ${report.checkedDecisions} quyết định, ${report.violations.length} vi phạm` });
  expect(report.violations, "không vi phạm").toEqual([]);
  expect(report.status).toBe("PASS");
});
