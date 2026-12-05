import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canCheckIn } from "@/src/features/booking/shared/utils/bookingRules";
import type { BookingDto } from "@/src/features/booking/shared/types/booking.types";
import { describeEachTimeZone } from "@/src/tests/clock";

// BE trả ngày đơn dạng "dd/MM/yyyy HH:mm:ss" theo giờ VN; giờ chơi "HH:mm:ss" theo giờ VN
const booking = (status: BookingDto["status"], startTime = "14:00:00"): Pick<BookingDto, "status" | "bookingDate" | "courts"> => ({
  status,
  bookingDate: "05/12/2026 07:00:00",
  courts: [{ courtId: "c1", courtName: "Sân 1", startTime, endTime: "14:30:00", priceItems: [] }],
});

/** Thời điểm theo giờ VN ngày 05/12/2026 */
const vn = (hhmmss: string) => new Date(`2026-12-05T${hhmmss}+07:00`);

// E2E-09 (05/12): nhân viên mở đơn 13:32 cho giờ chơi 14:00, tới 13:45 nút "Xác nhận đến" vẫn không hiện vì điều kiện
// chỉ tính lúc vẽ; nay màn truyền `now` từ `useNow` (P6-77). Cửa sổ check-in = [giờ chơi − 15 phút; giờ chơi + 15 phút] như BE
describeEachTimeZone(() => {
  describe("canCheckIn — cửa sổ check-in theo thời điểm truyền vào", () => {
    const cases: Array<[string, string, boolean]> = [
      ["mở đơn lúc 13:32 (trước cửa sổ)", "13:32:00", false],
      ["13:44:59 (thiếu 1 giây)", "13:44:59", false],
      ["13:45:00 (mở cửa sổ)", "13:45:00", true],
      ["14:00:00 (giờ chơi)", "14:00:00", true],
      ["14:15:00 (đóng cửa sổ)", "14:15:00", true],
      ["14:15:01 (quá cửa sổ)", "14:15:01", false],
    ];
    for (const [name, at, expected] of cases) {
      it(`${name} ⇒ ${expected ? "được" : "không được"} check-in`, () => {
        assert.equal(canCheckIn(booking("PAID_ONLINE"), vn(at)), expected);
      });
    }

    it("cùng một đơn, thời điểm đổi từ trước sang trong cửa sổ ⇒ kết quả đổi theo (không phụ thuộc lúc vẽ)", () => {
      const b = booking("CONFIRMED");
      assert.equal(canCheckIn(b, vn("13:32:00")), false);
      assert.equal(canCheckIn(b, vn("13:45:30")), true);
    });

    for (const status of ["PENDING", "PENDING_APPROVAL", "IN_PROGRESS", "CANCELLED", "COMPLETED"] as const) {
      it(`trạng thái ${status} ⇒ không check-in dù đang trong cửa sổ`, () => {
        assert.equal(canCheckIn(booking(status), vn("14:00:00")), false);
      });
    }

    it("đơn không có sân ⇒ không check-in", () => {
      assert.equal(canCheckIn({ ...booking("PAID_ONLINE"), courts: [] }, vn("14:00:00")), false);
    });
  });
});
