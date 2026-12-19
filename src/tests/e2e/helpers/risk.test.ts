import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  eventWeight,
  expectedDepositAssessment,
  expectedDepositExplanation,
  expectedDepositRate,
  expectedRiskAssessment,
  expectedRiskRate,
  leadDaysBetween,
  weightedAdverse,
  type DepositAssessment,
  type RiskParams,
  type RiskTable,
} from "@/e2e/helpers/risk";
import type { HistoryCounts, HistoryEvent, HistoryEventType } from "@/e2e/setup/history";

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

// ---------------------------------------------------------------- suy giảm theo thời gian (I1)

// Nguồn: 49 ca đại diện chép từ TADSS-Runtime/tests/TADSS.UnitTests/TestData/RiskEventWeightVectors.json (sinh bằng tools/evidence/risk_vector_time.py):
// biên 0, 1 tick, quanh 1 / 2 / 63 / 64 nửa đời và long.MaxValue ở nửa đời 1, 180, 730, thêm 16 ca ngẫu nhiên có seed. [ageTicks, halfLifeDays, weight]
const WEIGHT_SAMPLES: Array<[string, number, string]> = [
  ["0", 1, "1.000000000000"],
  ["1", 1, "0.999999999999"],
  ["863999999999", 1, "0.500000000000"],
  ["864000000000", 1, "0.500000000000"],
  ["864000000001", 1, "0.500000000000"],
  ["1728000000000", 1, "0.250000000000"],
  ["54432000000000", 1, "0.000000000000"],
  ["55295999999999", 1, "0.000000000000"],
  ["55296000000000", 1, "0.000000000000"],
  ["55296000000001", 1, "0.000000000000"],
  ["9223372036854775807", 1, "0.000000000000"],
  ["0", 180, "1.000000000000"],
  ["1", 180, "1.000000000000"],
  ["155519999999999", 180, "0.500000000000"],
  ["155520000000000", 180, "0.500000000000"],
  ["155520000000001", 180, "0.500000000000"],
  ["311040000000000", 180, "0.250000000000"],
  ["9797760000000000", 180, "0.000000000000"],
  ["9953279999999999", 180, "0.000000000000"],
  ["9953280000000000", 180, "0.000000000000"],
  ["9953280000000001", 180, "0.000000000000"],
  ["9223372036854775807", 180, "0.000000000000"],
  ["0", 730, "1.000000000000"],
  ["1", 730, "1.000000000000"],
  ["630719999999999", 730, "0.500000000000"],
  ["630720000000000", 730, "0.500000000000"],
  ["630720000000001", 730, "0.500000000000"],
  ["1261440000000000", 730, "0.250000000000"],
  ["39735360000000000", 730, "0.000000000000"],
  ["40366079999999999", 730, "0.000000000000"],
  ["40366080000000000", 730, "0.000000000000"],
  ["40366080000000001", 730, "0.000000000000"],
  ["9223372036854775807", 730, "0.000000000000"],
  ["5382132315680961", 96, "0.000000000000"],
  ["1359", 808, "0.999999999999"],
  ["16", 4528, "1.000000000000"],
  ["18", 36500, "1.000000000000"],
  ["307139", 3963, "0.999999999938"],
  ["3301515603862919", 153, "0.000000030320"],
  ["6253564097", 2147483647, "0.999999999998"],
  ["26531124440733", 2187, "0.990314836672"],
  ["44762939415", 1, "0.964725925579"],
  ["143545391", 90, "0.999998720447"],
  ["602694746728810", 1392, "0.706556528240"],
  ["1209", 3408, "1.000000000000"],
  ["902963729", 3734, "0.999999805997"],
  ["211214681656284610", 4230, "0.000000000000"],
  ["11", 1580, "1.000000000000"],
  ["230886886062323", 730, "0.775893875585"],
];

describe("eventWeight — khớp từng chữ số với vector TADSS (RiskEventWeightVectors.json)", () => {
  for (const [age, halfLife, weight] of WEIGHT_SAMPLES) {
    it(`tuổi ${age} tick, nửa đời ${halfLife} ngày ⇒ ${weight}`, () => assert.equal(eventWeight(BigInt(age), halfLife), weight));
  }

  // Toàn bộ file vector khi có repo TADSS cạnh (workspace 4 repo); CI riêng của FE không có thì bỏ qua, 49 ca trên vẫn chạy
  const full = resolve(process.cwd(), "../TADSS-Runtime/tests/TADSS.UnitTests/TestData/RiskEventWeightVectors.json");
  it("toàn bộ vector TADSS (nếu có)", { skip: !existsSync(full) && "không có repo TADSS cạnh FE" }, () => {
    const cases = (JSON.parse(readFileSync(full, "utf8")) as { cases: Array<{ ageTicks: number | string; halfLifeDays: number; weight: string }> }).cases;
    assert.ok(cases.length > 1000);
    for (const item of cases) assert.equal(eventWeight(BigInt(item.ageTicks), item.halfLifeDays), item.weight, `tuổi ${item.ageTicks}, nửa đời ${item.halfLifeDays}`);
  });

  it("đầu vào sai: tuổi âm, nửa đời 0 hoặc không nguyên", () => {
    assert.throws(() => eventWeight(BigInt(-1), 180), /âm/);
    assert.throws(() => eventWeight(BigInt(0), 0), /HalfLifeDays/);
    assert.throws(() => eventWeight(BigInt(0), 1.5), /HalfLifeDays/);
  });
});

describe("expectedDepositRate — k suy giảm theo thời gian, khớp ca `time-*` của RiskAdjustedVectors.json", () => {
  const requestedAt = new Date("2026-12-15T03:00:00Z");
  const MINUTE = 60_000;
  const counts = (partial: Partial<HistoryCounts>): HistoryCounts => ({ completed: 0, noShow: 0, cancelled: 0, lateCancelled: 0, paymentExpired: 0, ...partial });
  const list = (...pairs: Array<[HistoryEventType, number]>): HistoryEvent[] =>
    pairs.map(([type, ageMinutes]) => ({ type, occurredAt: new Date(requestedAt.getTime() - ageMinutes * MINUTE) }));
  const DAY = 1440;
  const rate = (baseRate: number, c: Partial<HistoryCounts>, events: HistoryEvent[], halfLifeDays?: number) =>
    expectedDepositRate({ baseRate, counts: counts(c), events, requestedAt, leadDays: 2, halfLifeDays });

  // [id vector, nền, bộ đếm, sự kiện (loại, tuổi phút), nửa đời, k có trọng số 4 chữ số, mức cuối]
  type Row = [string, number, Partial<HistoryCounts>, Array<[HistoryEventType, number]>, number | undefined, string, number];
  const full20: Array<[HistoryEventType, number]> = Array.from({ length: 19 }, (_, index) => ["COMPLETED", (index + 1) * DAY]);
  const rows: Row[] = [
    ["time-no-show-3d", 0.5, { noShow: 1 }, [["NO_SHOW", 3 * DAY]], undefined, "0.9885", 0.7948],
    ["time-no-show-730d", 0.5, { noShow: 1 }, [["NO_SHOW", 730 * DAY]], undefined, "0.0601", 0.5],
    ["time-no-show-1-minute", 0.5, { noShow: 1 }, [["NO_SHOW", 1]], undefined, "1.0000", 0.7986],
    ["time-no-show-half-life", 0.5, { noShow: 1 }, [["NO_SHOW", 180 * DAY]], undefined, "0.5000", 0.632],
    ["time-no-show-100-years", 0.5, { noShow: 1 }, [["NO_SHOW", 36_500 * DAY]], undefined, "0.0000", 0.5],
    ["time-gold-400d", 0.3, { completed: 2, noShow: 1 }, [["COMPLETED", 30 * DAY], ["NO_SHOW", 400 * DAY], ["COMPLETED", 500 * DAY]], undefined, "0.2143", 0.4026],
    ["time-base-0-400d", 0, { noShow: 1 }, [["NO_SHOW", 400 * DAY]], undefined, "0.2143", 0.5367],
    [
      "time-mixed",
      0.5,
      { completed: 4, noShow: 1, cancelled: 1, lateCancelled: 2, paymentExpired: 1 },
      [["COMPLETED", 2 * DAY], ["LATE_CANCELLED", 10 * DAY], ["COMPLETED", 40 * DAY], ["NO_SHOW", 90 * DAY], ["CANCELLED", 120 * DAY], ["LATE_CANCELLED", 200 * DAY], ["PAYMENT_EXPIRED", 260 * DAY], ["COMPLETED", 300 * DAY], ["COMPLETED", 420 * DAY]],
      undefined,
      "2.1323",
      0.5428,
    ],
    ["time-20-completed-no-show-outside", 0.5, { completed: 25, noShow: 1 }, Array.from({ length: 20 }, (_, index): [HistoryEventType, number] => ["COMPLETED", (index + 1) * 7 * DAY]), undefined, "0.5833", 0.5],
    ["time-partial-list", 0.5, { completed: 3, noShow: 1, lateCancelled: 2 }, [["COMPLETED", 5 * DAY], ["LATE_CANCELLED", 20 * DAY], ["COMPLETED", 60 * DAY]], undefined, "2.5133", 0.7108],
    ["time-only-non-loss-events", 0.5, { completed: 3, noShow: 1, cancelled: 1, paymentExpired: 1 }, [["COMPLETED", 3 * DAY], ["CANCELLED", 9 * DAY], ["PAYMENT_EXPIRED", 15 * DAY]], undefined, "0.9439", 0.5],
    ["time-same-instant", 0.5, { completed: 1, noShow: 1 }, [["NO_SHOW", 50 * DAY], ["COMPLETED", 50 * DAY]], undefined, "0.8249", 0.6345],
    ["time-half-life-max", 0.5, { noShow: 1 }, [["NO_SHOW", 3 * DAY]], 2_147_483_647, "1.0000", 0.7986],
    ["time-half-life-1", 0.5, { noShow: 1 }, [["NO_SHOW", 3 * DAY]], 1, "0.1250", 0.507],
    ["time-full-list-push-out-before", 0.5, { completed: 19, lateCancelled: 10 }, [...full20, ["LATE_CANCELLED", 1000 * DAY]], undefined, "0.2126", 0.5],
    ["time-full-list-push-out-after", 0.5, { completed: 20, lateCancelled: 10 }, [["COMPLETED", DAY / 2], ...full20], undefined, "9.2945", 0.6109],
  ];
  for (const [id, base, c, pairs, halfLife, weighted, expected] of rows) {
    it(`${id}: k có trọng số ${weighted} ⇒ mức cọc ${expected}`, () => {
      const events = list(...pairs);
      assert.equal(Number(weightedAdverse(counts(c), events, requestedAt, halfLife ?? 180)).toFixed(4), weighted);
      assert.equal(rate(base, c, events, halfLife), expected);
    });
  }

  it("khách sạch (không thiệt hại) giữ mức nền dù có sự kiện", () => {
    assert.equal(rate(0.5, { completed: 3 }, list(["COMPLETED", DAY])), 0.5);
  });

  it("không có sự kiện ⇒ không suy giảm (P1 = 0,7986); có sự kiện mà thiếu requestedAt ⇒ lỗi", () => {
    assert.equal(expectedDepositRate({ baseRate: 0.5, counts: counts({ noShow: 1 }), leadDays: 2 }), 0.7986);
    assert.equal(weightedAdverse(counts({ noShow: 1 }), [], requestedAt, 180), "1");
    assert.throws(() => expectedDepositRate({ baseRate: 0.5, counts: counts({ noShow: 1 }), events: list(["NO_SHOW", DAY]), leadDays: 2 }), /requestedAt/);
  });

  it("số sự kiện thiệt hại vượt bộ đếm ⇒ lỗi; sự kiện sau thời điểm đặt ⇒ lỗi", () => {
    assert.throws(() => weightedAdverse(counts({}), list(["NO_SHOW", DAY]), requestedAt, 180), /vượt/);
    assert.throws(() => weightedAdverse(counts({ noShow: 1 }), list(["NO_SHOW", -DAY]), requestedAt, 180), /âm/);
  });

  // Toàn bộ nhóm `time` của vector TADSS (bảng smashcourt-v1, nền APPROVED) khi có repo TADSS cạnh FE
  const file = resolve(process.cwd(), "../TADSS-Runtime/tests/TADSS.UnitTests/TestData/RiskAdjustedVectors.json");
  it("mọi ca `time` smashcourt-v1 của RiskAdjustedVectors.json (nếu có)", { skip: !existsSync(file) && "không có repo TADSS cạnh FE" }, () => {
    interface VectorCase {
      id: string;
      group: string;
      table: string;
      halfLifeDays?: number;
      customer: { history: Record<string, number>; events?: Array<{ type: HistoryEventType; ageMinutes: number }> };
      reservation: { leadMinutes: number };
      base: { rate: string };
      expected: { status: string; rate: string; path: string };
    }
    const cases = (JSON.parse(readFileSync(file, "utf8")) as { cases: VectorCase[] }).cases.filter((item) => item.group === "time" && item.table === "smashcourt-v1" && item.expected.path === "scored");
    assert.ok(cases.length >= 15);
    for (const item of cases) {
      const h = item.customer.history;
      const events = list(...(item.customer.events ?? []).map((entry): [HistoryEventType, number] => [entry.type, entry.ageMinutes]));
      const actual = expectedDepositRate({
        baseRate: item.base.rate,
        counts: { completed: h.Completed ?? 0, noShow: h.NoShow ?? 0, cancelled: h.Cancelled ?? 0, lateCancelled: h.LateCancelled ?? 0, paymentExpired: h.PaymentExpired ?? 0 },
        events,
        requestedAt,
        halfLifeDays: item.halfLifeDays,
        leadDays: Math.floor(item.reservation.leadMinutes / DAY),
      });
      assert.equal(actual, Number(item.expected.rate), item.id);
    }
  });
});

describe("expectedDepositAssessment — số liệu giải thích kỳ vọng (riskAssessment)", () => {
  const counts = (partial: Partial<HistoryCounts>): HistoryCounts => ({ completed: 0, noShow: 0, cancelled: 0, lateCancelled: 0, paymentExpired: 0, ...partial });
  const requestedAt = new Date("2026-12-15T03:00:00Z");
  const DAY_MS = 86_400_000;

  it("khách không có thiệt hại ⇒ null (không vào RiskAdjusted)", () => {
    assert.equal(expectedDepositAssessment({ baseRate: 0.5, counts: counts({ completed: 2, cancelled: 3 }), leadDays: 3 }), null);
  });

  it("P1 không sự kiện: mức, số lần thiệt hại, số đơn đã kết thúc, thêm 4 lần; không có ngày", () => {
    assert.deepEqual(expectedDepositAssessment({ baseRate: 0.5, counts: counts({ noShow: 1 }), leadDays: 3 }), {
      rate: 0.7986,
      raised: true,
      completionsToBase: 4,
      baseRate: 0.5,
      adverseCount: 1,
      settledCount: 1,
      lastAdverseAt: null,
    });
  });

  it("có sự kiện: adverseCount theo bộ đếm (không suy giảm), lastAdverseAt là thiệt hại mới nhất trong danh sách", () => {
    const late = new Date(requestedAt.getTime() - 10 * DAY_MS);
    const events: HistoryEvent[] = [
      { type: "COMPLETED", occurredAt: new Date(requestedAt.getTime() - 2 * DAY_MS) },
      { type: "LATE_CANCELLED", occurredAt: late },
      { type: "NO_SHOW", occurredAt: new Date(requestedAt.getTime() - 90 * DAY_MS) },
    ];
    const assessment = expectedDepositAssessment({ baseRate: 0.5, counts: counts({ completed: 1, noShow: 1, lateCancelled: 1 }), events, requestedAt, leadDays: 2 });
    assert.equal(assessment?.adverseCount, 2);
    assert.equal(assessment?.settledCount, 3);
    assert.equal(assessment?.lastAdverseAt?.getTime(), late.getTime());
    assert.equal(assessment?.rate, expectedDepositRate({ baseRate: 0.5, counts: counts({ completed: 1, noShow: 1, lateCancelled: 1 }), events, requestedAt, leadDays: 2 }));
  });

  it("khách quen lỡ một lần (P2) ⇒ có thiệt hại nhưng không bị nâng", () => {
    const assessment = expectedDepositAssessment({ baseRate: 0.5, counts: counts({ completed: 30, noShow: 1 }), leadDays: 3 });
    assert.deepEqual([assessment?.raised, assessment?.rate, assessment?.completionsToBase], [false, 0.5, 0]);
  });
});

describe("expectedDepositExplanation — cùng câu với DepositExplanationComposer của BE (ca của DepositExplanationComposerTests)", () => {
  const risk = (partial: Partial<DepositAssessment> = {}): DepositAssessment => ({
    rate: 0.8,
    raised: true,
    completionsToBase: 4,
    baseRate: 0.5,
    adverseCount: 1,
    settledCount: 1,
    lastAdverseAt: new Date("2026-11-03T09:00:00+07:00"),
    ...partial,
  });

  it("câu đầy đủ", () => {
    assert.equal(
      expectedDepositExplanation(risk(), 0.8),
      "Cọc 80 % (mức thường 50 %) vì bạn có 1 lần không đến hoặc hủy sát giờ, gần nhất ngày 03/11/2026. Đến chơi đầy đủ thêm 4 lần nữa thì cọc về mức thường.",
    );
  });

  it("số lần thiệt hại, số lần còn lại (null ⇒ hơn 50 lần, 0 ⇒ không có câu sau), không có ngày", () => {
    assert.match(expectedDepositExplanation(risk({ adverseCount: 7 }), 0.8) ?? "", /7 lần không đến hoặc hủy sát giờ/);
    assert.match(expectedDepositExplanation(risk({ completionsToBase: 1 }), 0.8) ?? "", /thêm 1 lần nữa thì cọc về mức thường\.$/);
    assert.match(expectedDepositExplanation(risk({ completionsToBase: 50 }), 0.8) ?? "", /thêm 50 lần nữa thì cọc về mức thường\.$/);
    assert.match(expectedDepositExplanation(risk({ completionsToBase: null }), 0.8) ?? "", /thêm hơn 50 lần nữa thì cọc về mức thường\.$/);
    assert.equal(
      expectedDepositExplanation(risk({ completionsToBase: 0 }), 0.8),
      "Cọc 80 % (mức thường 50 %) vì bạn có 1 lần không đến hoặc hủy sát giờ, gần nhất ngày 03/11/2026.",
    );
    assert.equal(
      expectedDepositExplanation(risk({ lastAdverseAt: null }), 0.8),
      "Cọc 80 % (mức thường 50 %) vì bạn có 1 lần không đến hoặc hủy sát giờ. Đến chơi đầy đủ thêm 4 lần nữa thì cọc về mức thường.",
    );
  });

  it("ngày theo giờ Việt Nam", () => {
    const cases: Array<[string, string]> = [
      ["2026-11-03T23:30:00+07:00", "03/11/2026"],
      ["2026-11-03T16:30:00+00:00", "03/11/2026"],
      ["2026-11-04T00:30:00+07:00", "04/11/2026"],
      ["2026-11-03T17:30:00+00:00", "04/11/2026"],
      ["2026-11-03T00:00:00+07:00", "03/11/2026"],
      ["2026-11-02T17:00:00+00:00", "03/11/2026"],
      ["2026-12-31T20:00:00-05:00", "01/01/2027"],
      ["2026-02-05T09:00:00+07:00", "05/02/2026"],
    ];
    for (const [moment, date] of cases) {
      assert.match(expectedDepositExplanation(risk({ lastAdverseAt: new Date(moment) }), 0.8) ?? "", new RegExp(`gần nhất ngày ${date}\\.`), moment);
    }
  });

  it("phần trăm: tối đa hai số lẻ, dấu phẩy, bỏ số 0 thừa", () => {
    const cases: Array<[number, number, string]> = [
      [0.8, 0.5, "Cọc 80 % (mức thường 50 %)"],
      [0.5333, 0.3, "Cọc 53,33 % (mức thường 30 %)"],
      [0.5335, 0.3, "Cọc 53,35 % (mức thường 30 %)"],
      [0.7, 0.35, "Cọc 70 % (mức thường 35 %)"],
      [0.75, 0.3333, "Cọc 75 % (mức thường 33,33 %)"],
      [1, 0.5, "Cọc 100 % (mức thường 50 %)"],
      [0.505, 0.5, "Cọc 50,5 % (mức thường 50 %)"],
      [0.7986, 0.5, "Cọc 79,86 % (mức thường 50 %)"],
    ];
    for (const [rate, baseRate, prefix] of cases) {
      assert.ok((expectedDepositExplanation(risk({ baseRate }), rate) ?? "").startsWith(`${prefix} vì`), `${rate} / ${baseRate}`);
    }
  });

  it("không có gì để giải thích ⇒ null: không đánh giá, không thiệt hại, cọc không cao hơn mức thường (sau làm tròn)", () => {
    assert.equal(expectedDepositExplanation(null, 0.8), null);
    assert.equal(expectedDepositExplanation(risk({ adverseCount: 0 }), 0.8), null);
    for (const [rate, baseRate] of [[0.5, 0.5], [0.4, 0.5], [0.3, 1], [0.50004, 0.5]]) {
      assert.equal(expectedDepositExplanation(risk({ baseRate }), rate), null, `${rate} / ${baseRate}`);
    }
  });
});
