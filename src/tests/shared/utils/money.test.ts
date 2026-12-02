import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateDiscountAmount } from "@/src/api/promotion.api";
import { percentOf, roundVnd } from "@/src/shared/utils/money";

// P6-62: số FE tự tính để xem trước phải trùng đồng với BE MoneyHelper.RoundVnd (decimal, nửa đồng làm tròn lên).
// Bộ số lấy từ test BE: MoneyHelperTests, CancellationPolicyTests, PromotionHelperTests.

describe("roundVnd — như MoneyHelper.RoundVnd của BE", () => {
  const cases: Array<[number, number]> = [
    [33333.3333, 33333],
    [66666.6667, 66667],
    [42500.5, 42501],
    [3038.5, 3039],
    [2.5, 3],
    [0.4999, 0],
    [85000, 85000],
    [0, 0],
    [-2.5, -3], // AwayFromZero, không phải Math.round (ra -2)
  ];
  for (const [input, expected] of cases) {
    it(`${input} ⇒ ${expected}`, () => assert.equal(roundVnd(input), expected));
  }

  it("giá trị không hợp lệ ⇒ 0", () => {
    assert.equal(roundVnd(Number.NaN), 0);
    assert.equal(roundVnd(Number.POSITIVE_INFINITY), 0);
  });
});

describe("roundVnd(percentOf(...)) — phần trăm ra tiền như BE", () => {
  const cases: Array<[number, number, number, string]> = [
    [6077, 50, 3039, "hoàn 50 % của 6.077 (CancellationPolicyTests)"],
    [62501, 50, 31251, "hoàn 50 % của 62.501"],
    [33333, 50, 16667, "hoàn 50 % của 33.333 (trước P6-62 BE ra 16.666)"],
    [100001, 33.33, 33330, "% lẻ 33,33 (PromotionHelperTests)"],
    [12345, 10, 1235, "giảm 10 % (PromotionHelperTests)"],
    [42505, 10, 4251, "nửa đồng làm tròn lên"],
    [42501, 10, 4250, "dưới nửa đồng làm tròn xuống"],
    [186666, 5, 9333, "giảm hạng 5 %"],
  ];
  for (const [amount, percent, expected, label] of cases) {
    it(`${amount} × ${percent} % ⇒ ${expected} (${label})`, () => assert.equal(roundVnd(percentOf(amount, percent)), expected));
  }

  // Số thực của JS lệch decimal của BE đúng ở mốc nửa đồng: cách cũ Math.round(amount * percent / 100) ra thấp hơn 1 đ
  const floatTraps: Array<[number, number, number]> = [
    [10500, 4.1, 431], // 10500 * 4.1 = 43049,999… ⇒ cách cũ 430
    [10250, 8.2, 841], // cách cũ 840
    [25000, 0.29, 73], // cách cũ 72
  ];
  for (const [amount, percent, expected] of floatTraps) {
    it(`${amount} × ${percent} % ⇒ ${expected}, khớp BE (cách cũ lệch 1 đ)`, () => {
      assert.equal(roundVnd(percentOf(amount, percent)), expected);
      assert.equal(Math.round((amount * percent) / 100), expected - 1);
    });
  }
});

describe("calculateDiscountAmount — như PromotionHelper.CalculateDiscount", () => {
  it("phần trăm làm tròn nửa đồng lên", () => {
    assert.equal(calculateDiscountAmount({ discountType: "PERCENT", discountValue: 10 }, 42505), 4251);
    assert.equal(calculateDiscountAmount({ discountType: "PERCENT", discountValue: 4.1 }, 10500), 431);
  });

  it("áp trần trước khi làm tròn", () => {
    assert.equal(calculateDiscountAmount({ discountType: "PERCENT", discountValue: 50, maxDiscountAmount: 20000 }, 100000), 20000);
  });

  it("giảm cố định không vượt số tiền, không âm", () => {
    assert.equal(calculateDiscountAmount({ discountType: "FIXED", discountValue: 50000 }, 30000), 30000);
    assert.equal(calculateDiscountAmount({ discountType: "FIXED", discountValue: 50000 }, -1), 0);
  });
});
