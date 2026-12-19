// Ngày giờ theo giờ VN và số tiền kỳ vọng của kịch bản (đặc tả E2E Mục 3.3).
// Máy chạy test có thể ở múi giờ khác nên mọi phép tính tự cộng 7 giờ, không dùng giờ máy.

const VN_OFFSET_MS = 7 * 3600_000;

/** yyyy-MM-dd theo giờ VN, cộng `days` ngày */
export function vnDate(days = 0, now = new Date()): string {
  return new Date(now.getTime() + VN_OFFSET_MS + days * 86_400_000).toISOString().slice(0, 10);
}

/** Số phút từ 00:00 theo giờ VN */
export function vnMinutesNow(now = new Date()): number {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return vn.getUTCHours() * 60 + vn.getUTCMinutes();
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function toHhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Mốc 30 phút đầu tiên cách bây giờ ít nhất `leadMinutes` phút (hôm nay); null nếu vượt `latestStart` */
export function nextSlotStart(leadMinutes: number, latestStart = "21:30", now = new Date()): string | null {
  const start = Math.ceil((vnMinutesNow(now) + leadMinutes) / 30) * 30;
  return start <= toMinutes(latestStart) ? toHhmm(start) : null;
}

/** Thứ trong tuần của ngày (0 = Chủ Nhật) */
function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Giờ cao điểm của TADSS (`Tadss:Calendar`): thứ Hai–Sáu 17:00–21:00, thứ Bảy–Chủ Nhật 08:00–21:00; mốc bắt đầu tính, mốc kết thúc không */
export function isTadssPeak(date: string, start: string): boolean {
  const day = weekday(date);
  const minutes = toMinutes(start);
  const from = day === 0 || day === 6 ? 8 * 60 : 17 * 60;
  return minutes >= from && minutes < 21 * 60;
}

/** Ngày thường (thứ Hai–Sáu) đầu tiên cách hôm nay (giờ VN) ít nhất `minDays` ngày: ngày có cả giờ cao điểm lẫn giờ thấp điểm */
export function vnWeekdayDate(minDays: number, now = new Date()): string {
  for (let days = minDays; ; days++) {
    const date = vnDate(days, now);
    const day = weekday(date);
    if (day !== 0 && day !== 6) return date;
  }
}

export type Tier = "STANDARD" | "SILVER";

const TIER_RATE: Record<Tier, number> = { STANDARD: 0.5, SILVER: 0.4 };

/**
 * Tỷ lệ cọc kỳ vọng khi TADSS trả APPROVED (đặc tả E2E Mục 3.3): theo hạng; bản deploy bật giảm cọc giờ thấp điểm (P6-59)
 * cho khách STANDARD / SILVER chưa từng không đến, chưa từng để hết hạn thanh toán ⇒ 0.3 ngoài giờ cao điểm.
 */
export function expectedRate(tier: Tier, date: string, start: string, cleanHistory = true): number {
  if (cleanHistory && !isTadssPeak(date, start)) return 0.3;
  return TIER_RATE[tier];
}

/** Làm tròn VND như BE (`MoneyHelper.RoundVnd`, P6-62): nửa đồng làm tròn ra xa số 0 */
export function roundVnd(amount: number): number {
  return Math.sign(amount) * Math.round(Math.abs(amount));
}

/** Số tiền như FE hiển thị (vi-VN, không ký hiệu), ví dụ 140000 ⇒ "140.000" */
export function vnd(amount: number): string {
  return new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 }).format(amount);
}

/** Nhãn phần trăm cọc như FE hiển thị (dấu phẩy thập phân, cách trước %): 0.5 → "50 %", 0.7986 → "79,86 %"; tính độc lập với mã FE */
export function depositPercentText(rate: number): string {
  const percent = Math.round(rate * 10000) / 100;
  return `${String(Number(percent.toFixed(2))).replace(".", ",")} %`;
}

/** Số tiền như FE hiển thị kèm ký hiệu, dạng biểu thức chính quy: "140.000 ₫" (`formatCurrency`) hoặc "140.000 đ" (màn đặt sân); khoảng trắng có thể là NBSP */
export function moneyText(amount: number): RegExp {
  return new RegExp(`${vnd(amount).replace(/\./g, "\\.")}\\s*[₫đ]`);
}

/** Thời điểm (UTC) của mốc giờ VN `date` + `hhmm` */
export function vnInstant(date: string, hhmm: string): Date {
  return new Date(`${date}T${hhmm}:00+07:00`);
}

/**
 * Đọc chuỗi ngày giờ của BE như `parseBackendDateVN` của FE: "dd/MM/yyyy HH:mm:ss" (định dạng DTO của BE) hoặc ISO;
 * không có múi giờ thì hiểu là giờ VN.
 */
export function parseBeDate(value: string): Date {
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(value.trim());
  if (slash) {
    const [, d, m, y, h = "0", min = "0", sec = "0"] = slash;
    const pad = (part: string) => part.padStart(2, "0");
    return new Date(`${y}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(min)}:${pad(sec)}+07:00`);
  }
  return /([zZ]|[+-]\d{2}:?\d{2})$/.test(value) ? new Date(value) : new Date(`${value}+07:00`);
}
