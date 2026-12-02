import { formatDateTime, parseBackendDateVN } from '@/src/shared/utils/date';

/**
 * Các hạn thời gian của đơn đặt sân (F19). Số phút của từng hạn do BE quyết định, FE chỉ đọc
 * expiresAt / approvalExpiresAt. BE giữ approvalExpiresAt sau khi duyệt hoặc từ chối (để tra cứu),
 * nên nó chỉ có nghĩa là hạn duyệt khi đơn còn PENDING_APPROVAL.
 */

/** Câu báo khách khi hạn chờ duyệt về 0: job của BE sẽ hủy đơn, khách chưa bị trừ tiền. */
export const APPROVAL_EXPIRED_MESSAGE =
  'Đã hết thời gian chờ duyệt. Đơn sẽ được hủy tự động và bạn không bị trừ tiền.';

/**
 * Hạn về 0 mà đơn chưa đổi trạng thái: các mốc tải lại (ms tính từ lúc hạn về 0), tối đa 3 lần.
 * Job hủy của BE (expire-approvals, cancel-expired-pending) chạy mỗi phút nên mốc cuối phải quá 60 giây.
 * Ngoài ra trang còn tải lại ngay khi nhận BookingExpired / BookingCancelled qua SignalR.
 */
export const EXPIRY_RELOAD_OFFSETS_MS: readonly number[] = [0, 30_000, 70_000];

export interface DeadlineLine {
  label: string;
  value: string;
}

/** Số giây còn lại tới hạn (làm tròn xuống, không âm); null nếu không có hạn hoặc không đọc được. */
export function getSecondsRemaining(deadline: string | null | undefined, nowMs: number): number | null {
  if (!deadline) return null;
  const target = parseBackendDateVN(deadline);
  if (!target) return null;
  return Math.max(0, Math.floor((target.getTime() - nowMs) / 1000));
}

/** Đồng hồ đếm ngược "mm:ss" (giây <= 0 ⇒ "00:00"). */
export function formatCountdown(seconds: number): string {
  if (seconds <= 0) return '00:00';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Đếm ngược hạn duyệt: còn thời gian ⇒ "mm:ss"; hết ⇒ câu hết thời gian chờ duyệt. */
export function getApprovalCountdownText(secondsRemaining: number): string {
  return secondsRemaining > 0 ? formatCountdown(secondsRemaining) : APPROVAL_EXPIRED_MESSAGE;
}

/** Hạn duyệt chỉ hiện khi đơn còn chờ duyệt và BE có trả approvalExpiresAt. */
export function shouldShowApprovalDeadline(booking: { status: string; approvalExpiresAt?: string | null }): boolean {
  return booking.status === 'PENDING_APPROVAL' && Boolean(booking.approvalExpiresAt);
}

/** Các hạn nhân viên cần thấy: chờ duyệt ⇒ hạn duyệt cọc; chờ thanh toán ⇒ hạn thanh toán cọc; trạng thái khác ⇒ không có. */
export function getStaffDeadlineLines(booking: {
  status: string;
  approvalExpiresAt?: string | null;
  expiresAt?: string | null;
}): DeadlineLine[] {
  if (shouldShowApprovalDeadline(booking) && booking.approvalExpiresAt) {
    return [{ label: 'Hạn duyệt cọc', value: formatDateTime(booking.approvalExpiresAt) }];
  }
  if (booking.status === 'PENDING' && booking.expiresAt) {
    return [{ label: 'Hạn thanh toán cọc', value: formatDateTime(booking.expiresAt) }];
  }
  return [];
}

/**
 * Khối "đang chờ chi nhánh duyệt" cho khách ở lịch sử đặt sân; null nếu đơn không còn chờ duyệt.
 * isDeadlinePassed: hạn duyệt đã về 0 (đơn sắp bị job hủy tự động).
 */
export function getCustomerPendingApprovalNotice(
  booking: { status: string; approvalExpiresAt?: string | null },
  isDeadlinePassed = false,
): { title: string; message: string } | null {
  if (booking.status !== 'PENDING_APPROVAL') return null;
  if (isDeadlinePassed) {
    return { title: 'Đã hết thời gian chờ duyệt', message: APPROVAL_EXPIRED_MESSAGE };
  }
  const deadline = booking.approvalExpiresAt ? `, hạn ${formatDateTime(booking.approvalExpiresAt)}` : '';
  return {
    title: 'Đang chờ chi nhánh duyệt',
    message: `Chờ chi nhánh duyệt mức cọc${deadline}; bạn chưa bị trừ tiền.`,
  };
}
