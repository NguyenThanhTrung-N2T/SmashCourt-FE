/**
 * Retry Payment Utilities
 *
 * Hàm thuần cho thanh toán lại đơn PENDING: map lỗi retry-payment theo `code` (V5, F5)
 * và chọn dùng lại link VNPay đã có hay gọi retry-payment lấy link mới (F3).
 */

import { AuthApiError } from "@/src/api/core/apiError";
import { parseBackendDateVN } from "@/src/shared/utils/date";

export interface RetryPaymentErrorResolution {
  message: string;
  /** Tải lại đơn để thấy trạng thái thật (đơn đã đổi trạng thái / hết hạn). */
  shouldReload: boolean;
  /** Chắc chắn phải đặt lại (hết giữ chỗ). Các lỗi khác để màn quyết định sau khi tải lại đơn. */
  suggestRebook: boolean;
}

const DEFAULT_MESSAGE = "Không thể tạo liên kết thanh toán";

/**
 * Pure error mapper for POST /api/me/bookings/{id}/retry-payment (V5, trap #8).
 * BAD_REQUEST gộp "đơn không còn PENDING" và "quá hạn thanh toán", nên không tự kết luận hết hạn:
 * hiện message của BE và để màn tải lại đơn rồi xem trạng thái thật.
 */
export function resolveRetryPaymentError(error: unknown): RetryPaymentErrorResolution {
  if (error instanceof AuthApiError) {
    switch (error.code) {
      case "PAYMENT_HOLD_EXPIRED":
        return {
          message:
            error.message ||
            "Đã hết thời gian giữ chỗ hoặc không còn đủ thời gian thanh toán, vui lòng đặt lại.",
          shouldReload: true,
          suggestRebook: true,
        };
      case "BAD_REQUEST":
        return {
          message: error.message || "Không thể thanh toán lại cho đơn này, vui lòng kiểm tra lại trạng thái đơn.",
          shouldReload: true,
          suggestRebook: false,
        };
      case "CONFLICT":
        return {
          message:
            error.message || "Trạng thái đơn vừa thay đổi, vui lòng tải lại thông tin.",
          shouldReload: true,
          suggestRebook: false,
        };
      case "NOT_FOUND":
        return {
          message: error.message || "Không tìm thấy đơn đặt sân.",
          shouldReload: false,
          suggestRebook: false,
        };
      case "FORBIDDEN":
        return {
          message: error.message || "Bạn không có quyền thực hiện thao tác này.",
          shouldReload: false,
          suggestRebook: false,
        };
      default:
        return {
          message: error.message || DEFAULT_MESSAGE,
          shouldReload: false,
          suggestRebook: false,
        };
    }
  }

  if (error instanceof Error) {
    return {
      message: error.message || DEFAULT_MESSAGE,
      shouldReload: false,
      suggestRebook: false,
    };
  }

  return {
    message: DEFAULT_MESSAGE,
    shouldReload: false,
    suggestRebook: false,
  };
}

/** Màn kết quả thanh toán: sang trang kết quả đơn khi cần tải lại trạng thái thật hoặc đặt lại. */
export function shouldGoToBookingResult(resolution: RetryPaymentErrorResolution): boolean {
  return resolution.shouldReload || resolution.suggestRebook;
}

/** Link VNPay phải còn ít nhất chừng này mới dùng lại, để khách kịp thanh toán. */
const MIN_LINK_REMAINING_MS = 60_000;

export type RetryAction = "USE_EXISTING_LINK" | "CALL_RETRY";

export interface ChooseRetryActionInput {
  /** Trạng thái đơn vừa tải mới từ BE, không phải trạng thái lúc đặt. */
  bookingStatus: string | null | undefined;
  /** Link lưu lúc đặt (sessionStorage `last_booking_result`, cùng bookingId). */
  paymentUrl: string | null | undefined;
  paymentLinkExpiresAt: string | null | undefined;
  nowMs: number;
}

/**
 * BE không cho FE biết link cũ đã thất bại hay chưa, nên chỉ dùng lại khi đơn còn PENDING
 * và link còn hạn; mọi trường hợp khác gọi retry-payment (link mới luôn đúng).
 */
export function chooseRetryAction(input: ChooseRetryActionInput): RetryAction {
  const { bookingStatus, paymentUrl, paymentLinkExpiresAt, nowMs } = input;
  if (bookingStatus !== "PENDING" || !paymentUrl || !paymentLinkExpiresAt) return "CALL_RETRY";

  const expiresAt = parseBackendDateVN(paymentLinkExpiresAt);
  if (!expiresAt) return "CALL_RETRY";

  return expiresAt.getTime() - nowMs >= MIN_LINK_REMAINING_MS ? "USE_EXISTING_LINK" : "CALL_RETRY";
}
