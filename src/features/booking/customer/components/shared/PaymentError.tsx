/**
 * PaymentError Component
 *
 * Trang BE chuyển về khi không đọc được kết quả cổng thanh toán (`PaymentController` callback lỗi ⇒ `/payment/error`, F13).
 * Kết quả thật vẫn tới BE qua IPN, nên chỉ hướng khách xem lại trạng thái đơn, không kết luận thành công hay thất bại.
 */

"use client";

import { useRouter } from "next/navigation";
import { Warning } from "@phosphor-icons/react";
import { Button } from "@/src/shared/components/ui/Button";

export function PaymentError() {
  const router = useRouter();

  return (
    <div className="flex min-h-[60vh] items-center justify-center bg-surface-0 p-4">
      <div className="w-full max-w-md space-y-4">
        <div className="rounded-2xl border border-border bg-surface-1 p-8 text-center shadow-lg">
          <Warning className="mx-auto mb-4 h-16 w-16 text-amber-500" />
          <h2 className="text-2xl font-bold text-foreground">Chưa đọc được kết quả thanh toán</h2>
          <p className="mt-2 text-sm text-muted">
            Hệ thống chưa nhận được kết quả từ cổng thanh toán. Nếu bạn đã bị trừ tiền, đơn sẽ tự cập nhật khi cổng
            thanh toán báo về. Vui lòng xem trạng thái đơn trong Lịch sử đặt sân trước khi thanh toán lại.
          </p>
        </div>
        <div className="flex gap-3">
          <Button variant="secondary" className="w-full" onClick={() => router.push("/bookings/new")}>
            Đặt sân mới
          </Button>
          <Button variant="primary" className="w-full" onClick={() => router.push("/bookings")}>
            Lịch sử đặt sân
          </Button>
        </div>
      </div>
    </div>
  );
}
