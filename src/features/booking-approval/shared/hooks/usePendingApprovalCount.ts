/**
 * Số đơn đang chờ duyệt cọc cho badge trên menu Quản lý / Chủ (F10).
 * Lấy `totalItems` của `GET /api/bookings/pending-approval?pageSize=1` (BE tự giới hạn theo chi nhánh của Quản lý,
 * Chủ thấy mọi chi nhánh). Tải lại khi có sự kiện của hàng chờ, khi SignalR kết nối lại, khi tab được mở lại
 * và mỗi phút khi còn đơn (đơn hết hạn duyệt có thể không kèm sự kiện) — cùng quy tắc với usePendingApprovals.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { fetchPendingApprovals } from "@/src/api/booking-approval.api";
import { useSignalRContext } from "@/src/contexts/SignalRContext";
import { SignalREvents } from "@/src/lib/signalr-events";
import type { ConnectionState } from "@/src/contexts/SignalRContext";

const REFRESH_INTERVAL_MS = 60_000;

export function usePendingApprovalCount() {
  const [count, setCount] = useState(0);
  const { connection, connectionState } = useSignalRContext();
  const isMounted = useRef(true);

  // setCount chỉ chạy trong callback khi có kết quả (không đồng bộ trong effect)
  const loadCount = useCallback(() => {
    fetchPendingApprovals({ page: 1, pageSize: 1 })
      .then((result) => {
        if (isMounted.current) setCount(result.totalItems);
      })
      .catch((err) => {
        // Badge chỉ là gợi ý: lỗi thì giữ số cũ, không làm phiền người dùng bằng toast
        console.error("Load pending approval count error:", err);
      });
  }, []);

  useEffect(() => {
    isMounted.current = true;
    loadCount();
    return () => {
      isMounted.current = false;
    };
  }, [loadCount]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible") loadCount();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [loadCount]);

  const prevConnectionStateRef = useRef<ConnectionState>(connectionState);
  useEffect(() => {
    const wasDisconnected = prevConnectionStateRef.current !== "Connected";
    prevConnectionStateRef.current = connectionState;
    if (connectionState === "Connected" && wasDisconnected) loadCount();
  }, [connectionState, loadCount]);

  useEffect(() => {
    if (count <= 0) return;
    const interval = setInterval(loadCount, REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [count, loadCount]);

  useEffect(() => {
    if (!connection) return;
    const events = [
      SignalREvents.BOOKING_PENDING_APPROVAL,
      SignalREvents.PENDING_APPROVAL_QUEUE_CHANGED,
      SignalREvents.BOOKING_APPROVAL_RESOLVED,
    ];
    const handleChanged = () => {
      loadCount();
    };
    events.forEach((eventName) => connection.on(eventName, handleChanged));
    return () => {
      events.forEach((eventName) => connection.off(eventName, handleChanged));
    };
  }, [connection, loadCount]);

  return count;
}
