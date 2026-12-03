// Khung T1 + T3: trang chủ trên Vercel mở được, khách đã đăng nhập vào được trang đặt sân; một IPN giả đưa đơn thử sang PAID_ONLINE.
// Kiểm cả fixture `actor` (phiên dùng chung giữa trình duyệt và API) và báo cáo có ảnh (T3b).
import { apiFor, createOnlineBooking } from "../helpers/api";
import { expect, test } from "../helpers/actors";
import { getBooking, getInvoice } from "../helpers/db";
import { fullLoad } from "../helpers/nav";
import { step } from "../helpers/step";
import { payFake } from "../helpers/vnpay";
import { loadRun } from "../setup/env";

// yyyy-MM-dd theo giờ VN, cộng `days` ngày
function vnDate(days: number): string {
  return new Date(Date.now() + 7 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
}

test("Khung kiểm thử: trang chủ mở được và khách đã đăng nhập", async ({ actor }) => {
  const page = await actor("CUS-STD");

  await step(page, "Khách mở trang chủ SmashCourt", async () => {
    await fullLoad(page, "/");
    await expect(page).toHaveTitle(/SmashCourt/i);
  });

  await step(page, "Khách mở trang đặt sân (cần đăng nhập)", async () => {
    await fullLoad(page, "/bookings/new");
    await expect(page).toHaveURL(/\/bookings\/new/);
  });

  // Chỉ để kiểm cách báo cáo hiện một bước hỏng (plan F17 T3b): E2E_DEMO_FAIL=1
  if (process.env.E2E_DEMO_FAIL === "1") {
    await step(page, "Bước hỏng cố ý để kiểm báo cáo", async () => {
      await expect(page.getByText("Chữ không bao giờ có trên trang")).toBeVisible({ timeout: 3_000 });
    });
  }
});

test("Khung kiểm thử: thanh toán giả (IPN có chữ ký) đưa đơn sang đã trả cọc", async ({ actor }) => {
  const run = loadRun();
  const page = await actor("CUS-RACE");
  await fullLoad(page, "/");
  const api = apiFor(page.context());

  const booking = await step(
    page,
    "Khách đặt 1 giờ sân thường (08:00–09:00, 20 ngày tới) qua API",
    async () => {
      const created = await createOnlineBooking(api, vnDate(20), [{ courtId: run.branches.A.standardCourtIds[0], start: "08:00", end: "09:00" }]);
      expect(created.status).toBe("PENDING");
      expect(created.paymentUrl).toBeTruthy();
      return created;
    },
    { screenshot: false },
  );

  await step(page, "Thanh toán giả thành công: IPN tới BE rồi mở trang kết quả của FE", async () => {
    const ipn = await payFake(booking.bookingId, "00", page);
    expect(ipn.rspCode).toBe("00");
    await expect(page.getByText(booking.bookingCode).first()).toBeVisible();
  });

  await step(
    page,
    "Đối chiếu DB: đơn đã trả cọc, hóa đơn trả một phần",
    async () => {
      const row = await getBooking(booking.bookingId);
      const invoice = await getInvoice(booking.bookingId);
      expect(row.status).toBe("PAID_ONLINE");
      expect(invoice.payment_status).toBe(Number(invoice.deposit_amount) < Number(invoice.final_total) ? "PARTIALLY_PAID" : "PAID");
    },
    { screenshot: false },
  );
});
