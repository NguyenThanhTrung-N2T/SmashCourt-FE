import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectedDepositRate, expectedRiskAssessment, expectedRiskRate, leadDaysBetween, type RiskParams, type RiskTable } from "@/e2e/helpers/risk";
import type { HistoryCounts } from "@/e2e/setup/history";

// Số kỳ vọng sinh bằng chính `risk_table.score` của TADSS (Python, số Decimal) với bảng `smashcourt-v1` và tham số khởi điểm
// (PLo 0,10, PHi 0,40, RLo 0,2, RHi 0,8, M 20, MCustomer 5), chạy ở TADSS-Runtime/tools:
//   from evidence import risk_table as rt; rt.score(table, rt.STARTING_PARAMS, base, n, k, lead_days)
// với bảng đọc từ `risk_tables.json` (ô gốc N 30510, K 8518; bốn ô đặt trước n = 0). Chân dung P0…P10: plan 6D-C Mục 6.1.
// Chưa có vector chính thức T10 (tests/ của TADSS): khi có thì đối chiếu lại từng số ở đây.

describe("expectedRiskRate — chân dung khách plan 6D-C Mục 6.1, bảng smashcourt-v1", () => {
  // [tên, nền, n, k, mức cuối, bị nâng, thêm Z lần chơi đủ]
  const cases: Array<[string, number, number, number, number, boolean, number | null]> = [
    ["P1 một lần không đến, nền 50 %", 0.5, 1, 1, 0.7986, true, 4],
    ["P2 khách quen 30 lần lỡ 1 lần ⇒ không nâng", 0.5, 31, 1, 0.5, false, 0],
    ["P3 hủy muộn 4/10, nền STANDARD 50 %", 0.5, 10, 4, 0.7195, true, 7],
    ["P3 hủy muộn 4/10, nền giờ thấp điểm 30 %", 0.3, 10, 4, 0.7195, true, 21],
    ["P5 GOLD 1 không đến + 5 chơi đủ, nền 30 %", 0.3, 6, 1, 0.4356, true, 5],
    ["P6 chỉ hủy sớm (n 5, k 0) ⇒ không nâng", 0.5, 5, 0, 0.5, false, 0],
    ["P7 c = 0", 0.5, 1, 1, 0.7986, true, 4],
    ["P7 c = 1", 0.5, 2, 1, 0.6846, true, 3],
    ["P7 c = 2", 0.5, 3, 1, 0.599, true, 2],
    ["P7 c = 3", 0.5, 4, 1, 0.5324, true, 1],
    ["P7 c = 4 ⇒ về mức thường", 0.5, 5, 1, 0.5, false, 0],
    ["P7 c = 5", 0.5, 6, 1, 0.5, false, 0],
    ["P1 với nền 30 %: vẫn 0,7986, cần 10 lần chơi đủ", 0.3, 1, 1, 0.7986, true, 10],
    ["nền 100 % không bao giờ bị hạ", 1, 1, 1, 1, false, 0],
    ["nền 0 %: bị nâng và không về nền trong 50 lần", 0, 1, 1, 0.7986, true, null],
    ["thiệt hại nhiều ⇒ chạm RHi 0,8", 0.5, 1000, 1000, 0.8, true, null],
    ["rất nhiều lần chơi đủ ⇒ về nền", 0.5, 1000, 0, 0.5, false, 0],
    ["công thức thô với n 0, k 0 (P0 thực tế KHÔNG vào RiskAdjusted, dùng expectedDepositRate)", 0.5, 0, 0, 0.5584, true, 1],
  ];
  for (const [name, base, n, k, rate, raised, completions] of cases) {
    it(`${name} ⇒ ${rate}`, () => {
      const assessment = expectedRiskAssessment({ baseRate: base, n, k, leadDays: 3 });
      assert.deepEqual(assessment, { rate, raised, completionsToBase: completions });
      assert.equal(expectedRiskRate({ baseRate: base, n, k, leadDays: 3 }), rate);
    });
  }

  it("bảng smashcourt-v1 không có chiều đặt trước: mọi số ngày đặt trước cho cùng mức", () => {
    for (const leadDays of [-10, 0, 7, 8, 30, 31, 90, 91, 180, 181, 400]) {
      assert.equal(expectedRiskRate({ baseRate: 0.5, n: 1, k: 1, leadDays }), 0.7986, `leadDays ${leadDays}`);
    }
  });
});

describe("expectedRiskRate — ô đặt trước, làm tròn, số thực", () => {
  // Bảng thử có bốn ô khác nhau để thấy ranh giới ô; số từ `risk_table.score` (nền 0,2, n 10, k 1)
  const table: RiskTable = {
    root: { n: 1000, k: 300 },
    leadCells: [
      { n: 100, k: 10 },
      { n: 100, k: 20 },
      { n: 100, k: 40 },
      { n: 100, k: 60 },
    ],
  };
  const boundaries: Array<[number, number, number | null]> = [
    [-5, 0.2222, 2], // âm (đặt sau giờ chơi) vào ô 0–7
    [0, 0.2222, 2],
    [7, 0.2222, 2],
    [8, 0.2778, 6],
    [30, 0.2778, 6],
    [31, 0.3889, 15],
    [90, 0.3889, 15],
    [91, 0.5, 23],
    [180, 0.5, 23],
    [181, 0.5, 23], // quá 180 vào ô 91–180
    [400, 0.5, 23],
  ];
  for (const [leadDays, rate, completions] of boundaries) {
    it(`đặt trước ${leadDays} ngày ⇒ ${rate}`, () => {
      assert.deepEqual(expectedRiskAssessment({ baseRate: 0.2, n: 10, k: 1, leadDays, table }), { rate, raised: true, completionsToBase: completions });
    });
  }

  it("số ngày lẻ làm tròn xuống (7,9 ngày vẫn là ô 0–7)", () => {
    assert.equal(expectedRiskRate({ baseRate: 0.2, n: 10, k: 1, leadDays: 7.9, table }), 0.2222);
  });

  it("làm tròn nửa lên ở đúng điểm giữa: r = 0,12345 ⇒ 0,1235 (nửa chẵn hoặc số thực sẽ ra 0,1234)", () => {
    const tie: RiskTable = { root: { n: 100000, k: 12345 }, leadCells: [{ n: 0, k: 0 }, { n: 0, k: 0 }, { n: 0, k: 0 }, { n: 0, k: 0 }] };
    const params: RiskParams = { pLo: 0, pHi: 1, rLo: 0, rHi: 1, m: 20, mCustomer: 1 };
    assert.equal(expectedRiskRate({ baseRate: 0, n: 0, k: 0, leadDays: 3, table: tie, params }), 0.1235);
  });

  it("k thực (tổng trọng số suy giảm của contract v3): 0,214 trên 1 đơn, nền 50 % ⇒ 0,5366", () => {
    assert.equal(expectedRiskRate({ baseRate: 0.5, n: 1, k: "0.214", leadDays: 3 }), 0.5366);
    assert.equal(expectedRiskRate({ baseRate: 0.5, n: 1, k: 0.2138, leadDays: 3 }), 0.5366);
  });

  it("tham số khác khởi điểm được dùng (PLo 0, PHi 1, RLo 0, RHi 1)", () => {
    const params: RiskParams = { pLo: 0, pHi: 1, rLo: 0, rHi: 1, m: 20, mCustomer: 5 };
    // p_khách = (1 + 5 · 8518/30510) / 6 = 0,39932..., r = p_khách
    assert.equal(expectedRiskRate({ baseRate: 0, n: 1, k: 1, leadDays: 3, params }), 0.3993);
  });
});

describe("expectedDepositRate — áp định tuyến HasAdverseHistory lên công thức", () => {
  const counts = (partial: Partial<HistoryCounts>): HistoryCounts => ({ completed: 0, noShow: 0, cancelled: 0, lateCancelled: 0, paymentExpired: 0, ...partial });
  const rate = (baseRate: number, c: Partial<HistoryCounts>) => expectedDepositRate({ baseRate, counts: counts(c), leadDays: 3 });

  it("không có thiệt hại ⇒ giữ mức nền (không vào RiskAdjusted): P0, P2-không-thiệt-hại, P4, P6", () => {
    assert.equal(rate(0.5, {}), 0.5); // P0 khách mới
    assert.equal(rate(0.3, {}), 0.3);
    assert.equal(rate(0.5, { completed: 3, paymentExpired: 4 }), 0.5); // P4 hết hạn thanh toán không là thiệt hại
    assert.equal(rate(0.5, { completed: 2, cancelled: 3 }), 0.5); // P6 chỉ hủy sớm
    assert.equal(rate(0.3, { completed: 2, cancelled: 3 }), 0.3); // P6 ở nền 30 %: không còn trùng may mắn
  });

  it("có thiệt hại ⇒ công thức: P1, P3, P5, P2 (không nâng)", () => {
    assert.equal(rate(0.5, { noShow: 1 }), 0.7986);
    assert.equal(rate(0.5, { completed: 6, lateCancelled: 4 }), 0.7195);
    assert.equal(rate(0.3, { completed: 6, lateCancelled: 4 }), 0.7195);
    assert.equal(rate(0.3, { completed: 5, noShow: 1 }), 0.4356);
    assert.equal(rate(0.5, { completed: 30, noShow: 1 }), 0.5);
  });

  it("nền dạng chuỗi thập phân", () => {
    assert.equal(expectedDepositRate({ baseRate: "0.3", counts: counts({}), leadDays: 3 }), 0.3);
  });
});

describe("expectedRiskRate — đầu vào sai", () => {
  const bad = (input: Partial<Parameters<typeof expectedRiskRate>[0]>) => () => expectedRiskRate({ baseRate: 0.5, n: 1, k: 1, leadDays: 3, ...input });
  it("k > n, âm, nền ngoài [0, 1], số không phải thập phân", () => {
    assert.throws(bad({ k: 2 }), /0 ≤ k ≤ n/);
    assert.throws(bad({ n: -1, k: 0 }), /0 ≤ k ≤ n/);
    assert.throws(bad({ baseRate: 1.5 }), /mức nền/);
    assert.throws(bad({ baseRate: "abc" }), /số thập phân/);
    assert.throws(bad({ leadDays: Number.NaN }), /leadDays/);
  });

  it("tham số sai: PLo ≥ PHi, RHi > 1, M không dương", () => {
    assert.throws(bad({ params: { pLo: 0.4, pHi: 0.4, rLo: 0.2, rHi: 0.8, m: 20, mCustomer: 5 } }), /PLo/);
    assert.throws(bad({ params: { pLo: 0.1, pHi: 0.4, rLo: 0.2, rHi: 1.2, m: 20, mCustomer: 5 } }), /RHi/);
    assert.throws(bad({ params: { pLo: 0.1, pHi: 0.4, rLo: 0.2, rHi: 0.8, m: 0, mCustomer: 5 } }), /dương/);
  });
});

describe("leadDaysBetween", () => {
  const requested = new Date("2026-12-01T03:00:00Z");
  it("làm tròn xuống số ngày", () => {
    assert.equal(leadDaysBetween(requested, new Date("2026-12-01T03:00:00Z")), 0);
    assert.equal(leadDaysBetween(requested, new Date("2026-12-08T02:59:59Z")), 6);
    assert.equal(leadDaysBetween(requested, new Date("2026-12-08T03:00:00Z")), 7);
    assert.equal(leadDaysBetween(requested, new Date("2026-12-31T03:00:00Z")), 30);
  });
  it("giờ chơi trước giờ đặt ⇒ âm", () => {
    assert.equal(leadDaysBetween(requested, new Date("2026-11-30T20:00:00Z")), -1);
  });
});
