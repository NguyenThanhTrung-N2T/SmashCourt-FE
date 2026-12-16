// Lịch sử dựng sẵn của khách thử (plan 6D-C Mục 6.1 + T16): dữ liệu thuần, không đụng DB, để `seed.ts` chèn và unit test kiểm.
// Mọi dòng là đơn ĐÃ KẾT THÚC từ trước lượt, đếm đúng cách `CustomerHistoryCalculator` của BE (nguồn chân lý của bộ đếm gửi TADSS):
// - COMPLETED / NO_SHOW: đếm theo giờ kết thúc ca chơi;
// - CANCELLED (hết hạn thanh toán, hệ thống hủy): `paymentExpired`, không vào `n` của bảng `smashcourt-v1`;
// - CANCELLED_AFTER_PAYMENT (khách hủy, đã trả cọc thành công): hoàn < 100 % là HỦY MUỘN (`lateCancelled`, thiệt hại), hoàn 100 % là hủy sớm
//   (`cancelled`, không là thiệt hại). Hủy muộn ở 0 % không có khoản hoàn nào (BE không tạo khoản hoàn 0 đ).
import type { CustomerAlias } from "./env";

/** Tiền sân và tiền cọc của đơn seed có thanh toán (tỷ lệ cọc 50 %, hạng thấp nhất) */
export const SEED_COURT_FEE = 200_000;
export const SEED_DEPOSIT_AMOUNT = 100_000;

interface PastBookingBase {
  /** Ngày chơi cách hôm nay (giờ VN) bao nhiêu ngày; P9 dùng 400 */
  daysAgo: number;
  start: string;
  end: string;
}

/** Đơn đã kết thúc từ trước lượt; `CANCELLED_AFTER_PAYMENT` cần `refundPercent` (0…100) lúc hủy */
export type PastBooking = PastBookingBase &
  (
    | { status: "NO_SHOW" | "CANCELLED" | "COMPLETED" }
    | { status: "CANCELLED_AFTER_PAYMENT"; refundPercent: number }
  );

export interface HistoryCounts {
  completed: number;
  noShow: number;
  cancelled: number;
  lateCancelled: number;
  paymentExpired: number;
}

/** Bộ đếm gửi TADSS của một danh sách đơn seed, cùng quy tắc với `CustomerHistoryCalculator` */
export function historyCounts(entries: readonly PastBooking[]): HistoryCounts {
  const counts: HistoryCounts = { completed: 0, noShow: 0, cancelled: 0, lateCancelled: 0, paymentExpired: 0 };
  for (const entry of entries) {
    switch (entry.status) {
      case "COMPLETED":
        counts.completed++;
        break;
      case "NO_SHOW":
        counts.noShow++;
        break;
      case "CANCELLED":
        counts.paymentExpired++;
        break;
      case "CANCELLED_AFTER_PAYMENT":
        if (entry.refundPercent < 100) counts.lateCancelled++;
        else counts.cancelled++;
        break;
    }
  }
  return counts;
}

/** Loại sự kiện lịch sử của contract v3 (BE gửi cho TADSS) */
export type HistoryEventType = "COMPLETED" | "NO_SHOW" | "CANCELLED" | "LATE_CANCELLED" | "PAYMENT_EXPIRED";

/** Một sự kiện lịch sử có ngày: `occurredAt` là mốc BE dùng (giờ kết thúc ca chơi, hoặc giờ hủy) */
export interface HistoryEvent {
  type: HistoryEventType;
  occurredAt: Date;
}

/** BE gửi tối đa chừng này sự kiện gần nhất (`CustomerHistoryCalculator.MaxEvents`) */
export const MAX_HISTORY_EVENTS = 20;

const VN_OFFSET_MS = 7 * 3_600_000;

/** Đổi ngày "YYYY-MM-DD" + giờ "HH:mm" theo giờ Việt Nam (UTC+7) thành thời điểm tuyệt đối, trừ `daysBack` ngày */
function vnInstant(todayVN: string, daysBack: number, time: string): Date {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayVN);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (!date || !clock) throw new Error(`E2E history: ngày "${todayVN}" hoặc giờ "${time}" sai định dạng`);
  const local = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]) - daysBack, Number(clock[1]), Number(clock[2]));
  return new Date(local - VN_OFFSET_MS);
}

const HOUR_MS = 3_600_000;

/**
 * Sự kiện có ngày của một đơn seed, đúng mốc `seed.ts` ghi và `CustomerHistoryCalculator` đọc (`todayVN` = ngày hôm nay giờ VN):
 * COMPLETED / NO_SHOW theo giờ kết thúc ca chơi; hết hạn thanh toán và hủy sớm lúc 10:10 ngày trước ngày chơi;
 * hủy muộn 2–24 giờ: 5 giờ trước giờ vào sân; hủy muộn 0 %: 1 giờ trước giờ vào sân.
 */
export function historyEventOf(entry: PastBooking, todayVN: string): HistoryEvent {
  const play = (time: string) => vnInstant(todayVN, entry.daysAgo, time);
  switch (entry.status) {
    case "COMPLETED":
      return { type: "COMPLETED", occurredAt: play(entry.end) };
    case "NO_SHOW":
      return { type: "NO_SHOW", occurredAt: play(entry.end) };
    case "CANCELLED":
      return { type: "PAYMENT_EXPIRED", occurredAt: vnInstant(todayVN, entry.daysAgo + 1, "10:10") };
    case "CANCELLED_AFTER_PAYMENT":
      if (entry.refundPercent >= 100) return { type: "CANCELLED", occurredAt: vnInstant(todayVN, entry.daysAgo + 1, "10:10") };
      return { type: "LATE_CANCELLED", occurredAt: new Date(play(entry.start).getTime() - (entry.refundPercent > 0 ? 5 : 1) * HOUR_MS) };
  }
}

/** Danh sách sự kiện BE gửi TADSS: mới nhất trước, tối đa `MAX_HISTORY_EVENTS` (cùng thời điểm thì theo tên loại, như BE) */
export function historyEvents(entries: readonly PastBooking[], todayVN: string): HistoryEvent[] {
  return entries
    .map((entry) => historyEventOf(entry, todayVN))
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    .slice(0, MAX_HISTORY_EVENTS);
}

/**
 * `n` và `k` của khách theo bảng `smashcourt-v1` (plan 6D-C Mục 3.2): `k` = không đến + hủy muộn;
 * `n` = hoàn tất + không đến + hủy + hủy muộn (hết hạn thanh toán không tính vì đơn chưa bao giờ thành).
 */
export function riskCounters(counts: HistoryCounts): { n: number; k: number } {
  return {
    n: counts.completed + counts.noShow + counts.cancelled + counts.lateCancelled,
    k: counts.noShow + counts.lateCancelled,
  };
}

const noShow = (daysAgo: number, start = "08:00", end = "09:00"): PastBooking => ({ daysAgo, start, end, status: "NO_SHOW" });
const completed = (daysAgo: number, start = "08:00", end = "09:00"): PastBooking => ({ daysAgo, start, end, status: "COMPLETED" });
const paymentExpired = (daysAgo: number): PastBooking => ({ daysAgo, start: "08:00", end: "09:00", status: "CANCELLED" });
const cancelledAfterPayment = (daysAgo: number, refundPercent: number, start = "18:00", end = "19:00"): PastBooking => ({
  daysAgo,
  start,
  end,
  status: "CANCELLED_AFTER_PAYMENT",
  refundPercent,
});

/**
 * Lịch sử seed theo khách. Khách không có trong bảng (CUS-STD, CUS-RACE, CUS-SLV, CUS-REFUND) có lịch sử SẠCH.
 * Khách P1…P9 theo plan 6D-C Mục 6.1 (`n`, `k` theo bảng `smashcourt-v1`):
 * - P1 (1, 1): một lần không đến; `CUS-R6`, `CUS-R11`, `CUS-R12` cùng hình dạng nhưng mỗi kịch bản nhóm R làm đổi lịch sử một khách riêng;
 * - P3 (10, 4): bốn lần hủy muộn (hoàn 50 %, 50 %, 50 %, 0 %) + sáu lần chơi đủ;
 * - P5 (6, 1): hạng GOLD, một lần không đến + năm lần chơi đủ;
 * - P6 (5, 0): ba lần hủy sớm hoàn 100 % + hai lần chơi đủ (hủy sớm không là thiệt hại);
 * - P7 (1, 1): đang "sửa mình", kịch bản R8 tự thêm lần chơi đủ khi chạy;
 * - P9 (1, 1): lần không đến cách đây 400 ngày (suy giảm theo thời gian, hiệu lực từ contract v3 / T26).
 * P0, P2, P4, P8, P10 không có khách riêng: P0 = khách mới (kịch bản tự tạo), P4 = `CUS-EXPIRY`, P8 = `CUS-REVIEW`.
 */
export const SEED_HISTORY: Partial<Record<CustomerAlias, readonly PastBooking[]>> = {
  "CUS-REVIEW": [noShow(3), noShow(2)],
  "CUS-NOSHOW": [noShow(3, "10:00", "11:00")],
  "CUS-EXPIRY": [10, 9, 8, 7, 6].map(paymentExpired),
  "CUS-P1": [noShow(3)],
  "CUS-P3": [
    cancelledAfterPayment(8, 50),
    cancelledAfterPayment(7, 50),
    cancelledAfterPayment(6, 50),
    cancelledAfterPayment(5, 0),
    ...[20, 19, 18, 17, 16, 15].map((daysAgo) => completed(daysAgo)),
  ],
  "CUS-P5": [noShow(3), ...[12, 11, 10, 9, 8].map((daysAgo) => completed(daysAgo))],
  "CUS-P6": [cancelledAfterPayment(9, 100), cancelledAfterPayment(8, 100), cancelledAfterPayment(7, 100), completed(6), completed(5)],
  "CUS-P7": [noShow(3)],
  "CUS-P9": [noShow(400)],
  "CUS-R6": [noShow(3)],
  "CUS-R11": [noShow(3)],
  "CUS-R12": [noShow(3)],
};
