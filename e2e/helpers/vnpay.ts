// Thanh toán giả (đặc tả E2E Mục 4.6, P6-70): thay VNPay gửi IPN có chữ ký tới BE, rồi đưa trình duyệt tới trang kết quả của FE
// với cùng bộ tham số (FE gọi BE xác nhận như khi VNPay chuyển về). Ký đúng cách `VnPayHelper` của BE: bỏ giá trị rỗng, sắp khóa
// theo ordinal, nối key=UrlEncode(value) kiểu .NET WebUtility (dấu cách thành '+', hex chữ hoa), HMAC-SHA512 bằng HashSecret.
// Khóa sandbox đọc lúc chạy (env.ts), không in, không ghi vào báo cáo.
import { createHmac } from "node:crypto";
import type { Page } from "@playwright/test";
import { getPendingVnPay, type PaymentRow } from "./db";
import { env } from "../setup/env";
import { fullLoad } from "./nav";

/** Mã kết quả VNPay dùng trong kịch bản: 00 thành công, 24 khách hủy giao dịch (link vẫn trả được), 51 thẻ không đủ tiền (giao dịch hỏng) */
export type VnPayResponseCode = "00" | "24" | "51";

// WebUtility.UrlEncode của .NET: giữ chữ, số và - _ . ! * ( ); dấu cách thành '+'; còn lại %XX chữ hoa theo byte UTF-8
export function dotnetUrlEncode(value: string): string {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-_.!*()]/.test(ch)) out += ch;
    else if (ch === " ") out += "+";
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

export function buildSignData(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((key) => params[key] !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((key) => `${key}=${dotnetUrlEncode(params[key])}`)
    .join("&");
}

export function sign(signData: string, hashSecret: string): string {
  return createHmac("sha512", Buffer.from(hashSecret, "utf8")).update(signData, "utf8").digest("hex").toUpperCase();
}

// yyyyMMddHHmmss theo giờ VN (GMT+7) như VNPay
function vnPayTime(date: Date): string {
  const vn = new Date(date.getTime() + 7 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}${pad(vn.getUTCMonth() + 1)}${pad(vn.getUTCDate())}${pad(vn.getUTCHours())}${pad(vn.getUTCMinutes())}${pad(vn.getUTCSeconds())}`;
}

/** Bộ tham số kết quả VNPay đã ký cho một giao dịch đang chờ; `amount` mặc định đúng số tiền của giao dịch */
export function signedResult(payment: Pick<PaymentRow, "transaction_ref" | "amount">, code: VnPayResponseCode, amount?: number): URLSearchParams {
  if (!payment.transaction_ref) throw new Error("E2E: giao dịch không có mã tham chiếu VNPay");
  const vnd = amount ?? Number(payment.amount);
  const params: Record<string, string> = {
    vnp_Amount: String(Math.round(vnd * 100)),
    vnp_BankCode: "NCB",
    vnp_CardType: "ATM",
    vnp_OrderInfo: `Thanh toan ${payment.transaction_ref}`,
    vnp_PayDate: vnPayTime(new Date()),
    vnp_ResponseCode: code,
    vnp_TmnCode: env.vnpayTmnCode(),
    vnp_TransactionNo: String(Date.now()).slice(-8),
    vnp_TransactionStatus: code === "00" ? "00" : "02",
    vnp_TxnRef: payment.transaction_ref,
  };
  const signData = buildSignData(params);
  const query = new URLSearchParams(params);
  query.set("vnp_SecureHash", sign(signData, env.vnpayHashSecret()));
  return query;
}

/** Phản hồi IPN của BE (JSON camelCase của ASP.NET) */
export interface IpnResult {
  rspCode: string;
  message: string;
}

/** GET /api/payments/vnpay/ipn như VNPay gọi (máy chủ tới máy chủ) */
export async function sendIpn(query: URLSearchParams): Promise<IpnResult> {
  const response = await fetch(`${env.apiUrl}/api/payments/vnpay/ipn?${query.toString()}`);
  if (!response.ok) throw new Error(`E2E: IPN giả trả HTTP ${response.status}`);
  return (await response.json()) as IpnResult;
}

/**
 * Thanh toán giả trọn vẹn cho đơn: IPN tới BE rồi (nếu có `page`) mở trang kết quả của FE cùng bộ tham số.
 * Trả mã IPN của BE ("00" = ghi nhận thành công).
 */
export async function payFake(bookingId: string, code: VnPayResponseCode = "00", page?: Page): Promise<IpnResult> {
  const payment = await getPendingVnPay(bookingId);
  const query = signedResult(payment, code);
  const ipn = await sendIpn(query);
  if (page) await fullLoad(page, `/payment/result?${query.toString()}`);
  return ipn;
}
