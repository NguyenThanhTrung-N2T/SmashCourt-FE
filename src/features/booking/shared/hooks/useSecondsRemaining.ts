/**
 * Đồng hồ đếm ngược dùng chung (F11) cho hạn thanh toán (`expiresAt`) và hạn duyệt (`approvalExpiresAt`):
 * trang kết quả đặt sân, thẻ và chi tiết đơn trong lịch sử, hàng chờ duyệt.
 * Số giây tính bằng `getSecondsRemaining` (đọc giờ BE qua `parseBackendDateVN`); về 0 thì dừng hẹn giờ.
 */

import { useEffect, useRef, useState } from "react";
import { getSecondsRemaining } from "../utils/bookingDeadline";

/**
 * Số giây còn lại tới `deadline`, cập nhật mỗi giây; null nếu không có hạn hoặc không đọc được.
 * `onExpired` chỉ được gọi khi đồng hồ đang đếm rồi về 0 (hạn đã qua sẵn lúc mở trang thì không gọi),
 * mỗi hạn một lần.
 */
export function useSecondsRemaining(deadline: string | null | undefined, onExpired?: () => void): number | null {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const seconds = getSecondsRemaining(deadline, nowMs);

  useEffect(() => {
    if (!deadline) return;
    const interval = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (getSecondsRemaining(deadline, now) === 0) clearInterval(interval);
    }, 1000);
    return () => clearInterval(interval);
  }, [deadline]);

  // Lần gọi onExpired mới nhất, để đổi callback không làm chạy lại đồng hồ
  const onExpiredRef = useRef(onExpired);
  useEffect(() => {
    onExpiredRef.current = onExpired;
  }, [onExpired]);

  const expiryRef = useRef({ deadline, wasCountingDown: false, notified: false });
  useEffect(() => {
    const state = expiryRef.current;
    if (state.deadline !== deadline) {
      expiryRef.current = { deadline, wasCountingDown: false, notified: false };
    }
    const current = expiryRef.current;
    if (seconds === null) return;
    if (seconds > 0) {
      current.wasCountingDown = true;
    } else if (current.wasCountingDown && !current.notified) {
      current.notified = true;
      onExpiredRef.current?.();
    }
  }, [deadline, seconds]);

  return seconds;
}
