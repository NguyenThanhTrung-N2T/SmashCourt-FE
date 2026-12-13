import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectedRiskRate } from "@/e2e/helpers/risk";
import type { CustomerAlias } from "@/e2e/setup/env"; // chỉ kiểu: env.ts đọc biến môi trường và `__dirname`, không nạp được trong test ESM
import { historyCounts, riskCounters, SEED_HISTORY } from "@/e2e/setup/history";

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
