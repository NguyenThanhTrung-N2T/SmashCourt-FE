/**
 * Booking Action Error Utilities
 *
 * Hàm thuần map lỗi của các thao tác nhân viên trên đơn (check-out, hủy, xác nhận hoàn tiền,
 * thu tiền tại quầy) theo `code` của BE (F4): hiện message BE thay vì câu cứng, và cho biết
 * có cần tải lại danh sách / chi tiết đơn không (đơn vừa đổi trạng thái do người khác xử lý).
 */

import { AuthApiError } from "@/src/api/core/apiError";

export interface StaffActionErrorResolution {
  message: string;
  /** Tải lại danh sách, tóm tắt và chi tiết đơn đang mở để màn khớp trạng thái thật. */
  shouldReload: boolean;
  /** Mức hiển thị toast. Toast hiện chỉ có hai mức success / error nên lỗi luôn là "error". */
  tone: "error";
}

const FORBIDDEN_MESSAGE = "Bạn không có quyền thao tác đơn này";

/**
 * Pure error mapper cho POST /api/bookings/{id}/cancel | checkout | complete-payment | confirm-refund.
 * CONFLICT / BAD_REQUEST / NOT_FOUND: đơn đã đổi trạng thái hoặc không còn ⇒ hiện message BE và tải lại.
 * FORBIDDEN: tải lại không đổi được gì. Lỗi khác (mạng, 5xx): dùng `fallbackMessage`, không tải lại.
 */
export function resolveStaffActionError(error: unknown, fallbackMessage: string): StaffActionErrorResolution {
  if (error instanceof AuthApiError) {
    switch (error.code) {
      case "CONFLICT":
      case "BAD_REQUEST":
      case "NOT_FOUND":
        return { message: error.message || fallbackMessage, shouldReload: true, tone: "error" };
      case "FORBIDDEN":
        return { message: error.message || FORBIDDEN_MESSAGE, shouldReload: false, tone: "error" };
    }
  }
  return { message: fallbackMessage, shouldReload: false, tone: "error" };
}
