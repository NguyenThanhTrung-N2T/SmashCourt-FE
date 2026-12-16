import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectedDepositRate, expectedRiskRate } from "@/e2e/helpers/risk";
import type { CustomerAlias } from "@/e2e/setup/env"; // chỉ kiểu: env.ts đọc biến môi trường và `__dirname`, không nạp được trong test ESM
import { historyCounts, historyEvents, riskCounters, SEED_HISTORY, type PastBooking } from "@/e2e/setup/history";

// Lịch sử seed của khách thử phải cho đúng (n, k) của plan 6D-C Mục 6.1 theo cách BE đếm (CustomerHistoryCalculator, bảng smashcourt-v1),
// và `expectedRiskRate` từ (n, k) đó phải ra mức cọc của chân dung (số sinh bằng risk_table.score của TADSS, xem risk.test.ts).

function counters(alias: CustomerAlias): { n: number; k: number } {
  return riskCounters(historyCounts(SEED_HISTORY[alias] ?? []));
}

describe("lịch sử seed — chân dung khách plan 6D-C Mục 6.1", () => {
  const portraits: Array<[CustomerAlias, number, number]> = [
    ["CUS-P1", 1, 1],
    ["CUS-P3", 10, 4],
    ["CUS-P5", 6, 1],
    ["CUS-P6", 5, 0],
    ["CUS-P7", 1, 1],
    ["CUS-P9", 1, 1],
    ["CUS-R6", 1, 1],
    ["CUS-R11", 1, 1],
    ["CUS-R12", 1, 1],
  ];
  for (const [alias, n, k] of portraits) {
    it(`${alias}: n = ${n}, k = ${k}`, () => assert.deepEqual(counters(alias), { n, k }));
  }

  it("P3: bốn lần hủy muộn (không phải hủy sớm), sáu lần chơi đủ", () => {
    assert.deepEqual(historyCounts(SEED_HISTORY["CUS-P3"] ?? []), { completed: 6, noShow: 0, cancelled: 0, lateCancelled: 4, paymentExpired: 0 });
  });

  it("P6: ba lần hủy sớm hoàn 100 % là `cancelled`, không là thiệt hại", () => {
    assert.deepEqual(historyCounts(SEED_HISTORY["CUS-P6"] ?? []), { completed: 2, noShow: 0, cancelled: 3, lateCancelled: 0, paymentExpired: 0 });
  });

  it("P9: lần không đến cách đây 400 ngày", () => {
    assert.equal(SEED_HISTORY["CUS-P9"]?.[0]?.daysAgo, 400);
  });

  it("khách cũ giữ nguyên lịch sử: REVIEW 2 không đến, NOSHOW 1 không đến, EXPIRY 5 hết hạn thanh toán (không vào n)", () => {
    assert.deepEqual(historyCounts(SEED_HISTORY["CUS-REVIEW"] ?? []), { completed: 0, noShow: 2, cancelled: 0, lateCancelled: 0, paymentExpired: 0 });
    assert.deepEqual(historyCounts(SEED_HISTORY["CUS-NOSHOW"] ?? []), { completed: 0, noShow: 1, cancelled: 0, lateCancelled: 0, paymentExpired: 0 });
    assert.deepEqual(historyCounts(SEED_HISTORY["CUS-EXPIRY"] ?? []), { completed: 0, noShow: 0, cancelled: 0, lateCancelled: 0, paymentExpired: 5 });
    assert.deepEqual(counters("CUS-EXPIRY"), { n: 0, k: 0 });
  });

  it("khách dùng chung và khách hoàn tiền có lịch sử sạch", () => {
    for (const alias of ["CUS-STD", "CUS-RACE", "CUS-SLV", "CUS-REFUND"] as const) assert.equal(SEED_HISTORY[alias], undefined, alias);
  });

  it("ngày chơi đã qua và giờ hợp lệ", () => {
    for (const entries of Object.values(SEED_HISTORY)) {
      for (const entry of entries ?? []) {
        assert.ok(entry.daysAgo >= 1, "ngày chơi phải ở quá khứ");
        assert.ok(entry.start < entry.end);
        if (entry.status === "CANCELLED_AFTER_PAYMENT") assert.ok(entry.refundPercent >= 0 && entry.refundPercent <= 100);
      }
    }
  });
});

describe("mức cọc kỳ vọng của khách seed (expectedRiskRate từ bộ đếm seed)", () => {
  const rate = (alias: CustomerAlias, baseRate: number) => expectedRiskRate({ baseRate, ...counters(alias), leadDays: 3 });
  it("P1 ⇒ 0,7986; P3 ⇒ 0,7195 ở cả nền 50 % và 30 %; P5 GOLD ⇒ 0,4356; P6 ⇒ không nâng", () => {
    assert.equal(rate("CUS-P1", 0.5), 0.7986);
    assert.equal(rate("CUS-P3", 0.5), 0.7195);
    assert.equal(rate("CUS-P3", 0.3), 0.7195);
    assert.equal(rate("CUS-P5", 0.3), 0.4356);
    assert.equal(rate("CUS-P6", 0.5), 0.5);
  });
});

describe("sự kiện có ngày của lịch sử seed (historyEvents) và suy giảm theo thời gian", () => {
  const today = "2026-12-15";

  it("mốc từng loại đúng như seed.ts ghi: kết thúc ca chơi, hết hạn 10:10 hôm trước, hủy muộn 5 giờ / 1 giờ trước giờ vào sân", () => {
    const entries: PastBooking[] = [
      { daysAgo: 3, start: "08:00", end: "09:00", status: "NO_SHOW" },
      { daysAgo: 10, start: "08:00", end: "09:00", status: "CANCELLED" },
      { daysAgo: 8, start: "18:00", end: "19:00", status: "CANCELLED_AFTER_PAYMENT", refundPercent: 100 },
      { daysAgo: 7, start: "18:00", end: "19:00", status: "CANCELLED_AFTER_PAYMENT", refundPercent: 50 },
      { daysAgo: 5, start: "18:00", end: "19:00", status: "CANCELLED_AFTER_PAYMENT", refundPercent: 0 },
    ];
    const iso = historyEvents(entries, today).map((item) => [item.type, item.occurredAt.toISOString()]);
    assert.deepEqual(iso, [
      ["NO_SHOW", "2026-12-12T02:00:00.000Z"], // 09:00 giờ VN
      ["LATE_CANCELLED", "2026-12-10T10:00:00.000Z"], // 18:00 VN ngày 10/12 − 1 giờ = 17:00 VN
      ["LATE_CANCELLED", "2026-12-08T06:00:00.000Z"], // 18:00 VN ngày 8/12 − 5 giờ = 13:00 VN
      ["CANCELLED", "2026-12-06T03:10:00.000Z"], // 10:10 VN ngày 6/12
      ["PAYMENT_EXPIRED", "2026-12-04T03:10:00.000Z"], // 10:10 VN ngày 4/12
    ]);
  });

  it("chỉ giữ 20 sự kiện gần nhất, mới nhất trước", () => {
    const entries: PastBooking[] = Array.from({ length: 25 }, (_, index) => ({ daysAgo: index + 1, start: "08:00", end: "09:00", status: "COMPLETED" }));
    const list = historyEvents(entries, today);
    assert.equal(list.length, 20);
    assert.ok(list.every((item, index) => index === 0 || list[index - 1].occurredAt.getTime() > item.occurredAt.getTime()));
  });

  it("P1 (không đến 3 ngày trước) đặt đúng lúc 10:00 VN hôm nay: k có trọng số < 1 ⇒ mức cọc dưới 0,7986 (cùng hình dạng ca time-no-show-3d)", () => {
    const entries = SEED_HISTORY["CUS-P1"] ?? [];
    const requestedAt = new Date("2026-12-15T03:00:00Z");
    const rate = expectedDepositRate({ baseRate: 0.5, counts: historyCounts(entries), events: historyEvents(entries, today), requestedAt, leadDays: 2 });
    assert.ok(rate > 0.79 && rate < 0.7986, `rate ${rate}`);
  });

  it("P9 (không đến 400 ngày trước) gần như hết hiệu lực: mức cọc quanh 0,5367", () => {
    const entries = SEED_HISTORY["CUS-P9"] ?? [];
    const rate = expectedDepositRate({ baseRate: 0.5, counts: historyCounts(entries), events: historyEvents(entries, today), requestedAt: new Date("2026-12-15T03:00:00Z"), leadDays: 2 });
    assert.ok(rate > 0.5 && rate < 0.54, `rate ${rate}`);
  });
});
