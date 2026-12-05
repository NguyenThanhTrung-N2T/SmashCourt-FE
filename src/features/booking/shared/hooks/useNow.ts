/**
 * Thời điểm hiện tại, cập nhật theo chu kỳ, để các điều kiện theo giờ (cửa sổ check-in) được tính lại khi màn đang mở sẵn.
 * Không có hook này thì nút "Xác nhận đến" chỉ được tính lúc ngăn chi tiết / bảng vẽ lại: nhân viên mở đơn trước giờ
 * check-in thì tới giờ nút vẫn không hiện, quá giờ nút vẫn còn (E2E-09, P6-77).
 */

import { useEffect, useState } from "react";

/** Mặc định 30 giây: nút check-in hiện / ẩn chậm nhất 30 giây sau mốc mở / đóng cửa sổ */
const DEFAULT_INTERVAL_MS = 30_000;

export function useNow(intervalMs: number = DEFAULT_INTERVAL_MS): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(interval);
  }, [intervalMs]);

  return now;
}
