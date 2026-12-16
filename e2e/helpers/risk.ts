// Mức cọc kỳ vọng của strategy `RiskAdjusted` (plan 6D-C Mục 3.2), tính ĐỘC LẬP với TADSS và BE để E2E nhóm R có số đối chiếu riêng.
// Bảng và tham số chép từ `TADSS-Runtime/src/TADSS.Runtime.Api/appsettings.json`, `Tadss:Strategies:RiskAdjusted` (bảng `smashcourt-v1`);
// TADSS đổi bảng hoặc tham số (T11, đóng băng ảnh) thì sửa hằng ở đây và số trong `src/tests/e2e/helpers/risk.test.ts`.
//
//   p_ô    = (k_ô + M · p_gốc) / (n_ô + M),                 p_gốc = k_gốc / n_gốc
//   p_khách = (k + MCustomer · p_ô) / (n + MCustomer)
//   r      = RLo + (RHi − RLo) · clamp((p_khách − PLo) / (PHi − PLo), 0, 1)
//   mức cuối = max(nền, r), làm tròn 4 chữ số, nửa lên
//
// `expectedRiskRate` / `expectedRiskAssessment` là LÕI CÔNG THỨC thô cho mọi (n, k). Mức cọc thực của một khách chỉ theo lõi này khi:
// (1) khách vào `RiskAdjusted`: định tuyến `HasAdverseHistory` (plan Mục 3.3) cần không đến + hủy muộn > 0, khách chỉ hủy sớm, hết hạn
//     thanh toán hoặc chưa có lịch sử đi Default (P0, P4, P6); (2) nền trả `APPROVED` (P8 `NEED_APPROVAL`, P4 `REJECTED` giữ nguyên).
// Kịch bản E2E dùng `expectedDepositRate` (áp điều kiện (1) trên bộ đếm của khách); điều kiện (2) do kịch bản tự kiểm.
//
// Suy giảm theo thời gian (contract v3, T25/T26): BE luôn gửi sự kiện có ngày cho khách có lịch sử, nên `k` là TỔNG TRỌNG SỐ
// `0,5^(tuổi / HalfLifeDays)` của các sự kiện thiệt hại (không đến, hủy muộn), tuổi = `requestedAt − occurredAt`; `n` không suy giảm.
// Thiệt hại ngoài danh sách sự kiện (tối đa 20 gần nhất) lấy trọng số của sự kiện cũ nhất trong danh sách. `eventWeight` là bản BigInt
// của `risk_table.event_weight` (Python) / `RiskEventWeight.Of` (C#): Taylor ở dấu chấm cố định 10^40, chia 2^m, từ 64 nửa đời ⇒ 0,
// làm tròn nửa lên 12 chữ số; khớp từng chữ số với `TADSS-Runtime/tests/TADSS.UnitTests/TestData/RiskEventWeightVectors.json`.
//
// Số học hữu tỉ bằng BigInt (không dùng số thực), nên làm tròn nửa lên đúng ở mọi ca biên. Không dùng literal BigInt (`1n`)
// vì tsconfig gốc của FE nhắm ES2017; unit test chạy qua `src/tests` nên cả hai tsconfig đều kiểm file này.

import { riskCounters, type HistoryCounts, type HistoryEvent } from "../setup/history";

/** Một ô của bảng rủi ro: `n` đơn đã kết thúc, `k` trong đó là thiệt hại */
export interface RiskCell {
  n: number;
  k: number;
}

/** Bảng rủi ro: ô gốc + bốn ô đặt trước theo số ngày nguyên (0–7, 8–30, 31–90, 91–180) */
export interface RiskTable {
  root: RiskCell;
  leadCells: readonly [RiskCell, RiskCell, RiskCell, RiskCell];
}

/** Tham số ánh xạ; chuỗi thập phân hoặc số (số được đổi qua chuỗi, không qua số thực nhị phân) */
export interface RiskParams {
  pLo: number | string;
  pHi: number | string;
  rLo: number | string;
  rHi: number | string;
  m: number | string;
  mCustomer: number | string;
}

/** Bảng `smashcourt-v1` đóng băng trong appsettings.json: ô gốc mượn dải phát triển khách sạn, bốn ô đặt trước n = 0 (kéo về ô gốc) */
export const SMASHCOURT_V1_TABLE: RiskTable = {
  root: { n: 30510, k: 8518 },
  leadCells: [
    { n: 0, k: 0 },
    { n: 0, k: 0 },
    { n: 0, k: 0 },
    { n: 0, k: 0 },
  ],
};

/** Tham số khởi điểm `Tadss:Strategies:RiskAdjusted` (PLo, PHi, RLo, RHi, M, MCustomer) */
export const RISK_PARAMS: RiskParams = { pLo: "0.1", pHi: "0.4", rLo: "0.2", rHi: "0.8", m: 20, mCustomer: 5 };

/** Số lần chơi đủ tối đa của "còn bao nhiêu lần chơi đủ nữa thì về mức thường" (như `Z_CAP` của `risk_table.py`) */
export const COMPLETIONS_CAP = 50;

/** `Tadss:Strategies:RiskAdjusted:HalfLifeDays` */
export const HALF_LIFE_DAYS = 180;

const RATE_SCALE = 10_000;
const DAY_MS = 86_400_000;

export interface RiskInput {
  /** Mức cọc của strategy nền (Default), tỷ lệ 0…1: ví dụ 0.5 (STANDARD, giờ cao điểm), 0.3 (GOLD hoặc giờ thấp điểm) */
  baseRate: number | string;
  /** Đơn đã kết thúc của khách theo bảng: hoàn tất + không đến + hủy + hủy muộn */
  n: number | string;
  /** Thiệt hại trong đó: không đến + hủy muộn (tổng trọng số suy giảm khi có sự kiện ngày, xem `weightedAdverse`) */
  k: number | string;
  /** Số ngày giữa lúc đặt và giờ chơi, làm tròn xuống (`leadDaysBetween`); âm vào ô 0–7, quá 180 vào ô 91–180 */
  leadDays: number;
  table?: RiskTable;
  params?: RiskParams;
}

export interface RiskAssessment {
  /** Mức cọc cuối, tỷ lệ 0…1 làm tròn 4 chữ số (0.7986 = 79,86 %) */
  rate: number;
  /** Mức nâng lên so với nền (`rate` lớn hơn `baseRate`) */
  raised: boolean;
  /** Số lần chơi đủ thêm nhỏ nhất để mức về nền hoặc thấp hơn; 0 nếu không bị nâng, null nếu hơn 50 lần */
  completionsToBase: number | null;
}

/** Số ngày giữa lúc đặt và giờ bắt đầu chơi, làm tròn xuống (như `RiskTable.LeadTimeCellIndex` của TADSS) */
export function leadDaysBetween(requestedAt: Date, playStart: Date): number {
  return Math.floor((playStart.getTime() - requestedAt.getTime()) / DAY_MS);
}

export interface DepositRateInput extends Omit<RiskInput, "n" | "k"> {
  counts: HistoryCounts;
  /** Sự kiện có ngày BE gửi (mới nhất trước, `historyEvents` của seed); bỏ qua ⇒ không suy giảm (request không có sự kiện) */
  events?: readonly HistoryEvent[];
  /** Thời điểm gửi yêu cầu (gốc tính tuổi sự kiện); bắt buộc khi có `events` */
  requestedAt?: Date;
  /** Nửa đời (ngày), mặc định `HALF_LIFE_DAYS` */
  halfLifeDays?: number;
}

/**
 * Mức cọc kỳ vọng của một khách theo bộ đếm lịch sử (cùng `HistoryCounts` với seed) và sự kiện có ngày: khách không có thiệt hại
 * (không đến + hủy muộn = 0) không vào `RiskAdjusted` nên giữ nguyên mức nền; còn lại tính theo công thức với `k` suy giảm theo thời gian.
 * Chỉ đúng khi nền trả `APPROVED`.
 */
export function expectedDepositRate(input: DepositRateInput): number {
  return expectedDepositAssessment(input)?.rate ?? Number(input.baseRate);
}

/** Số liệu giải thích kỳ vọng (`riskAssessment` của TADSS) cùng mức cọc; chỉ có khi bị nâng */
export interface DepositAssessment extends RiskAssessment {
  baseRate: number;
  /** Số lần thiệt hại theo bộ đếm (không suy giảm): không đến + hủy muộn */
  adverseCount: number;
  /** Số đơn đã kết thúc theo bảng (`n`) */
  settledCount: number;
  /** Thời điểm sự kiện thiệt hại mới nhất trong danh sách gửi đi; null khi không có sự kiện */
  lastAdverseAt: Date | null;
}

/**
 * Như `expectedDepositRate` nhưng trả cả số liệu giải thích; null khi khách không vào `RiskAdjusted` (không có thiệt hại).
 * `raised = false` thì TADSS giữ quyết định nền và không gửi `riskAssessment`.
 */
export function expectedDepositAssessment(input: DepositRateInput): DepositAssessment | null {
  const { n, k } = riskCounters(input.counts);
  if (k === 0) return null;
  let weighted: number | string = k;
  if (input.events) {
    if (!input.requestedAt) throw new Error("E2E risk: có sự kiện thì cần requestedAt");
    weighted = weightedAdverse(input.counts, input.events, input.requestedAt, input.halfLifeDays ?? HALF_LIFE_DAYS);
  }
  const assessment = expectedRiskAssessment({ ...input, n, k: weighted });
  const lastLoss = (input.events ?? []).find((item) => LOSS_TYPES.has(item.type));
  return { ...assessment, baseRate: Number(input.baseRate), adverseCount: k, settledCount: n, lastAdverseAt: lastLoss?.occurredAt ?? null };
}

/** Phần trăm như BE in trong câu giải thích: làm tròn 2 chữ số, bỏ số 0 thừa, dấu phẩy thập phân (0.7986 ⇒ "79,86", 0.5 ⇒ "50") */
function explanationPercent(rate: number): string {
  return String(Number((Math.round(rate * 10_000) / 100).toFixed(2))).replace(".", ",");
}

/** Ngày dd/MM/yyyy theo giờ Việt Nam (UTC+7) */
function vnDateText(moment: Date): string {
  const vn = new Date(moment.getTime() + 7 * 3_600_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()}`;
}

/**
 * Câu giải thích mức cọc kỳ vọng, viết lại ĐỘC LẬP theo quy tắc của `DepositExplanationComposer` (BE) từ số liệu kỳ vọng:
 * null khi không có thiệt hại hoặc phần trăm in ra không cao hơn mức thường; "thêm hơn 50 lần" khi không về được mức thường.
 */
export function expectedDepositExplanation(assessment: DepositAssessment | null, rate: number): string | null {
  if (!assessment || assessment.adverseCount < 1) return null;
  if (Math.round(rate * 10_000) <= Math.round(assessment.baseRate * 10_000)) return null;
  let sentence =
    `Cọc ${explanationPercent(rate)} % (mức thường ${explanationPercent(assessment.baseRate)} %) ` +
    `vì bạn có ${assessment.adverseCount} lần không đến hoặc hủy sát giờ`;
  if (assessment.lastAdverseAt) sentence += `, gần nhất ngày ${vnDateText(assessment.lastAdverseAt)}`;
  sentence += ".";
  if (assessment.completionsToBase === null) return `${sentence} Đến chơi đầy đủ thêm hơn 50 lần nữa thì cọc về mức thường.`;
  if (assessment.completionsToBase >= 1) return `${sentence} Đến chơi đầy đủ thêm ${assessment.completionsToBase} lần nữa thì cọc về mức thường.`;
  return sentence;
}

/** Mức cọc kỳ vọng theo công thức thô (tỷ lệ 0…1, làm tròn 4 chữ số nửa lên); không áp định tuyến, xem `expectedDepositRate` */
export function expectedRiskRate(input: RiskInput): number {
  return expectedRiskAssessment(input).rate;
}

/** Mức cọc kỳ vọng kèm "thêm Z lần chơi đủ" (chạy lại đúng công thức, không dùng công thức đóng) */
export function expectedRiskAssessment(input: RiskInput): RiskAssessment {
  const table = input.table ?? SMASHCOURT_V1_TABLE;
  const params = readParams(input.params ?? RISK_PARAMS);
  const base = fromDecimal(input.baseRate, "baseRate");
  if (compare(base, ZERO) < 0 || compare(base, ONE) > 0) throw new Error(`E2E risk: mức nền phải trong [0, 1], nhận ${String(input.baseRate)}`);
  const n = fromDecimal(input.n, "n");
  const k = fromDecimal(input.k, "k");
  if (compare(n, ZERO) < 0 || compare(k, ZERO) < 0 || compare(k, n) > 0) {
    throw new Error(`E2E risk: cần 0 ≤ k ≤ n, nhận n=${String(input.n)}, k=${String(input.k)}`);
  }

  const cellP = cellProbability(table, params, input.leadDays);
  const rateAt = (exposure: Fraction): bigint => finalRateScaled(base, riskRate(customerProbability(cellP, params, exposure, k), params));
  const rateScaled = rateAt(n);
  const raised = compareToScaled(base, rateScaled) < 0;

  let completionsToBase: number | null = null;
  for (let extra = 0; extra <= COMPLETIONS_CAP; extra++) {
    if (compareToScaled(base, rateAt(add(n, fromInteger(extra)))) >= 0) {
      completionsToBase = extra;
      break;
    }
  }
  return { rate: Number(rateScaled) / RATE_SCALE, raised, completionsToBase };
}

// ---------------------------------------------------------------- suy giảm theo thời gian

const TICKS_PER_MS = 10_000;
const TICKS_PER_DAY = BigInt(864_000_000_000);
const FIXED = BigInt(10) ** BigInt(40);
// sàn(ln 2 · 10^40)
const LN2_FIXED = BigInt("6931471805599453094172321214581765680755");
const MAX_HALVINGS = BigInt(64);
const WEIGHT_DECIMALS = 12;
const WEIGHT_SCALE = BigInt(10) ** BigInt(WEIGHT_DECIMALS);

/** Loại sự kiện thuộc bộ đếm thiệt hại của bảng `smashcourt-v1` */
const LOSS_TYPES: ReadonlySet<string> = new Set(["NO_SHOW", "LATE_CANCELLED"]);

/**
 * Trọng số `0,5^(tuổi / HalfLifeDays)` làm tròn nửa lên 12 chữ số, trả số nguyên nhân 10^12 (1 ⇒ 10^12). Tuổi tính bằng tick .NET (100 ns).
 * Chỉ số học số nguyên không âm, từng bước như `RiskEventWeight.Of`.
 */
export function eventWeightScaled(ageTicks: bigint, halfLifeDays: number): bigint {
  if (ageTicks < BigInt(0)) throw new Error("E2E risk: tuổi sự kiện âm (sự kiện sau thời điểm đặt)");
  if (!Number.isInteger(halfLifeDays) || halfLifeDays <= 0) throw new Error(`E2E risk: HalfLifeDays phải là số nguyên dương, nhận ${halfLifeDays}`);
  const period = BigInt(halfLifeDays) * TICKS_PER_DAY;
  const halvings = ageTicks / period;
  const rest = ageTicks % period;
  if (halvings >= MAX_HALVINGS) return BigInt(0);
  const y = (rest * LN2_FIXED) / period;
  let total = FIXED;
  let term = FIXED;
  for (let index = BigInt(1); ; index++) {
    term = (term * y) / (FIXED * index);
    if (term === BigInt(0)) break;
    total += term;
  }
  const value = ((FIXED * FIXED) / total) >> halvings;
  return (value * WEIGHT_SCALE + FIXED / BigInt(2)) / FIXED;
}

/** Chuỗi thập phân 12 chữ số của số nguyên nhân 10^12 ("0.987654321000") */
function scaledToDecimal(scaled: bigint): string {
  const text = scaled.toString().padStart(WEIGHT_DECIMALS + 1, "0");
  return `${text.slice(0, -WEIGHT_DECIMALS)}.${text.slice(-WEIGHT_DECIMALS)}`;
}

/** `eventWeightScaled` dạng chuỗi thập phân 12 chữ số, so với cột `weight` của `RiskEventWeightVectors.json` */
export function eventWeight(ageTicks: bigint, halfLifeDays: number): string {
  return scaledToDecimal(eventWeightScaled(ageTicks, halfLifeDays));
}

/** Tuổi sự kiện theo tick, `requestedAt − occurredAt` (mili giây nguyên × 10.000) */
export function ageTicksBetween(requestedAt: Date, occurredAt: Date): bigint {
  return BigInt(requestedAt.getTime() - occurredAt.getTime()) * BigInt(TICKS_PER_MS);
}

/**
 * `k` có trọng số (chuỗi thập phân 12 chữ số): mỗi sự kiện thiệt hại trong danh sách mang trọng số theo tuổi của nó, thiệt hại ngoài danh sách
 * (bộ đếm trừ số sự kiện thiệt hại được gửi) lấy trọng số của sự kiện CŨ NHẤT trong danh sách (mọi loại). Không có sự kiện ⇒ `k` = bộ đếm.
 * `events` mới nhất trước, như BE gửi.
 */
export function weightedAdverse(counts: HistoryCounts, events: readonly HistoryEvent[], requestedAt: Date, halfLifeDays: number): string {
  const count = counts.noShow + counts.lateCancelled;
  if (events.length === 0) return String(count);
  const losses = events.filter((item) => LOSS_TYPES.has(item.type));
  const outside = count - losses.length;
  if (outside < 0) throw new Error("E2E risk: số sự kiện thiệt hại vượt bộ đếm");
  const weight = (item: HistoryEvent): bigint => eventWeightScaled(ageTicksBetween(requestedAt, item.occurredAt), halfLifeDays);
  const sum = losses.reduce((acc, item) => acc + weight(item), BigInt(0));
  return scaledToDecimal(sum + BigInt(outside) * weight(events[events.length - 1]));
}

// ---------------------------------------------------------------- công thức

function leadCellIndex(leadDays: number): number {
  if (!Number.isFinite(leadDays)) throw new Error(`E2E risk: leadDays không hữu hạn: ${leadDays}`);
  const days = Math.floor(leadDays);
  if (days <= 7) return 0;
  if (days <= 30) return 1;
  if (days <= 90) return 2;
  return 3;
}

function readParams(params: RiskParams) {
  const parsed = {
    pLo: fromDecimal(params.pLo, "pLo"),
    pHi: fromDecimal(params.pHi, "pHi"),
    rLo: fromDecimal(params.rLo, "rLo"),
    rHi: fromDecimal(params.rHi, "rHi"),
    m: fromDecimal(params.m, "m"),
    mCustomer: fromDecimal(params.mCustomer, "mCustomer"),
  };
  if (compare(parsed.pLo, parsed.pHi) >= 0) throw new Error("E2E risk: PLo phải nhỏ hơn PHi");
  if (compare(parsed.rLo, parsed.rHi) > 0 || compare(parsed.rLo, ZERO) < 0 || compare(parsed.rHi, ONE) > 0) throw new Error("E2E risk: cần 0 ≤ RLo ≤ RHi ≤ 1");
  if (compare(parsed.m, ZERO) <= 0 || compare(parsed.mCustomer, ZERO) <= 0) throw new Error("E2E risk: M và MCustomer phải dương");
  return parsed;
}

type Params = ReturnType<typeof readParams>;

function cellProbability(table: RiskTable, params: Params, leadDays: number): Fraction {
  if (table.root.n <= 0 || table.root.k < 0 || table.root.k > table.root.n) throw new Error("E2E risk: ô gốc cần n > 0 và 0 ≤ k ≤ n");
  const cell = table.leadCells[leadCellIndex(leadDays)];
  if (cell.n < 0 || cell.k < 0 || cell.k > cell.n) throw new Error("E2E risk: ô đặt trước cần 0 ≤ k ≤ n");
  const rootP = divide(fromInteger(table.root.k), fromInteger(table.root.n));
  return divide(add(fromInteger(cell.k), multiply(params.m, rootP)), add(fromInteger(cell.n), params.m));
}

function customerProbability(cellP: Fraction, params: Params, n: Fraction, k: Fraction): Fraction {
  return divide(add(k, multiply(params.mCustomer, cellP)), add(n, params.mCustomer));
}

function riskRate(customerP: Fraction, params: Params): Fraction {
  let position = divide(subtract(customerP, params.pLo), subtract(params.pHi, params.pLo));
  if (compare(position, ZERO) < 0) position = ZERO;
  if (compare(position, ONE) > 0) position = ONE;
  return add(params.rLo, multiply(subtract(params.rHi, params.rLo), position));
}

/** max(nền, r) nhân 10.000, làm tròn nửa lên về số nguyên */
function finalRateScaled(base: Fraction, r: Fraction): bigint {
  const chosen = compare(r, base) > 0 ? r : base;
  return (BigInt(2) * chosen.num * BigInt(RATE_SCALE) + chosen.den) / (BigInt(2) * chosen.den);
}

/** So sánh mức nền (phân số) với một mức đã nhân 10.000 */
function compareToScaled(base: Fraction, scaled: bigint): number {
  const left = base.num * BigInt(RATE_SCALE);
  const right = scaled * base.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

// ---------------------------------------------------------------- phân số hữu tỉ (BigInt, mẫu số dương)

interface Fraction {
  num: bigint;
  den: bigint;
}

const ZERO: Fraction = { num: BigInt(0), den: BigInt(1) };
const ONE: Fraction = { num: BigInt(1), den: BigInt(1) };

function gcd(a: bigint, b: bigint): bigint {
  let x = a < BigInt(0) ? -a : a;
  let y = b < BigInt(0) ? -b : b;
  while (y !== BigInt(0)) [x, y] = [y, x % y];
  return x;
}

function make(num: bigint, den: bigint): Fraction {
  if (den === BigInt(0)) throw new Error("E2E risk: chia cho 0");
  const sign = den < BigInt(0) ? BigInt(-1) : BigInt(1);
  const divisor = gcd(num, den) || BigInt(1);
  return { num: (sign * num) / divisor, den: (sign * den) / divisor };
}

function fromInteger(value: number): Fraction {
  if (!Number.isInteger(value)) throw new Error(`E2E risk: cần số nguyên, nhận ${value}`);
  return make(BigInt(value), BigInt(1));
}

/** Đọc số thập phân dạng "0.1" / "5" (số JS qua `String`); không nhận dạng mũ để không lẫn sai số nhị phân */
function fromDecimal(value: number | string, label: string): Fraction {
  const text = typeof value === "number" ? String(value) : value.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new Error(`E2E risk: ${label} không phải số thập phân: ${text}`);
  const [, sign, whole, fraction = ""] = match;
  const num = BigInt(whole + fraction) * (sign === "-" ? BigInt(-1) : BigInt(1));
  return make(num, BigInt(10) ** BigInt(fraction.length));
}

const add = (a: Fraction, b: Fraction): Fraction => make(a.num * b.den + b.num * a.den, a.den * b.den);
const subtract = (a: Fraction, b: Fraction): Fraction => make(a.num * b.den - b.num * a.den, a.den * b.den);
const multiply = (a: Fraction, b: Fraction): Fraction => make(a.num * b.num, a.den * b.den);
const divide = (a: Fraction, b: Fraction): Fraction => make(a.num * b.den, a.den * b.num);
const compare = (a: Fraction, b: Fraction): number => {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
};
