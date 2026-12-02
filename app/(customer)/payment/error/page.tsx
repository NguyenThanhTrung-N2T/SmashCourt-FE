/**
 * Payment Error Page
 *
 * BE chuyển về đây khi không đọc được kết quả VNPay (F13).
 */

import { PaymentError } from "@/src/features/booking/customer/components";

export default function PaymentErrorPage() {
  return <PaymentError />;
}
