import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AuthApiError } from "@/src/api/core/apiError";
import {
  chooseRetryAction,
  resolveRetryPaymentError,
  shouldGoToBookingResult,
} from "@/src/features/booking/customer/utils/retryPayment";
import { describeEachTimeZone } from "@/src/tests/clock";

// POST /api/me/bookings/{id}/retry-payment lỗi: rẽ theo code, không dò chữ trong message (F5).
const apiError = (status: number, code: string | null, message: string) =>
  new AuthApiError(message, { status, code, payload: null });

describe("resolveRetryPaymentError", () => {
  it("PAYMENT_HOLD_EXPIRED: giữ message BE, tải lại đơn, gợi ý đặt lại", () => {
    const r = resolveRetryPaymentError(apiError(400, "PAYMENT_HOLD_EXPIRED", "Không còn đủ thời gian thanh toán"));
    assert.deepEqual(r, { message: "Không còn đủ thời gian thanh toán", shouldReload: true, suggestRebook: true });
  });

  it("PAYMENT_HOLD_EXPIRED không có message: dùng câu mặc định", () => {
    const r = resolveRetryPaymentError(apiError(400, "PAYMENT_HOLD_EXPIRED", ""));
    assert.ok(r.message.length > 0);
    assert.equal(r.shouldReload, true);
    assert.equal(r.suggestRebook, true);
  });

  it("BAD_REQUEST: hiện nguyên message BE (không câu cứng 'hết hạn'), tải lại đơn, không tự gợi ý đặt lại", () => {
    const notPending = resolveRetryPaymentError(
      apiError(400, "BAD_REQUEST", "Chỉ có thể thanh toán lại cho đơn đang chờ thanh toán"),
    );
    assert.deepEqual(notPending, {
      message: "Chỉ có thể thanh toán lại cho đơn đang chờ thanh toán",
      shouldReload: true,
      suggestRebook: false,
    });
    const expired = resolveRetryPaymentError(
      apiError(400, "BAD_REQUEST", "Đơn đặt sân đã hết hạn thanh toán, vui lòng đặt lại"),
    );
    assert.equal(expired.message, "Đơn đặt sân đã hết hạn thanh toán, vui lòng đặt lại");
    assert.equal(expired.shouldReload, true);
    assert.equal(expired.suggestRebook, false);
  });

  it("BAD_REQUEST không có message: câu mặc định không khẳng định đơn hết hạn", () => {
    const r = resolveRetryPaymentError(apiError(400, "BAD_REQUEST", ""));
    assert.ok(r.message.length > 0);
    assert.ok(!/hết hạn/i.test(r.message));
    assert.equal(r.shouldReload, true);
    assert.equal(r.suggestRebook, false);
  });

  it("CONFLICT: giữ nguyên message BE (kể cả 409 đang xử lý của P6-68), tải lại đơn", () => {
    const r = resolveRetryPaymentError(apiError(409, "CONFLICT", "Đơn đang được xử lý, vui lòng tải lại sau ít giây"));
    assert.deepEqual(r, {
      message: "Đơn đang được xử lý, vui lòng tải lại sau ít giây",
      shouldReload: true,
      suggestRebook: false,
    });
  });

  it("CONFLICT không có message: câu mặc định", () => {
    const r = resolveRetryPaymentError(apiError(409, "CONFLICT", ""));
    assert.ok(r.message.length > 0);
    assert.equal(r.shouldReload, true);
    assert.equal(r.suggestRebook, false);
  });

  it("NOT_FOUND: giữ message BE, không tải lại", () => {
    const r = resolveRetryPaymentError(apiError(404, "NOT_FOUND", "Không tìm thấy đơn"));
    assert.deepEqual(r, { message: "Không tìm thấy đơn", shouldReload: false, suggestRebook: false });
  });

  it("FORBIDDEN: giữ message BE, không tải lại", () => {
    const r = resolveRetryPaymentError(apiError(403, "FORBIDDEN", "Không có quyền"));
    assert.deepEqual(r, { message: "Không có quyền", shouldReload: false, suggestRebook: false });
  });

  it("mã lạ hoặc không có mã: giữ message BE, không tải lại", () => {
    assert.deepEqual(resolveRetryPaymentError(apiError(500, "SOMETHING_NEW", "Lỗi lạ")), {
      message: "Lỗi lạ",
      shouldReload: false,
      suggestRebook: false,
    });
    const noCode = resolveRetryPaymentError(apiError(500, null, ""));
    assert.equal(noCode.message, "Không thể tạo liên kết thanh toán");
    assert.equal(noCode.shouldReload, false);
    assert.equal(noCode.suggestRebook, false);
  });

  it("Error thường (mất mạng...): giữ message, không tải lại", () => {
    assert.deepEqual(resolveRetryPaymentError(new Error("Failed to fetch")), {
      message: "Failed to fetch",
      shouldReload: false,
      suggestRebook: false,
    });
    assert.equal(resolveRetryPaymentError(new Error("")).message, "Không thể tạo liên kết thanh toán");
  });

  it("giá trị không phải Error: câu mặc định", () => {
    for (const value of ["lỗi", null, undefined, 42, {}]) {
      assert.deepEqual(resolveRetryPaymentError(value), {
        message: "Không thể tạo liên kết thanh toán",
        shouldReload: false,
        suggestRebook: false,
      });
    }
  });
});

// Trang thanh toán thất bại: khi cần tải lại hoặc đặt lại thì chuyển sang trang kết quả để thấy trạng thái đơn thật.
describe("shouldGoToBookingResult", () => {
  const goes = (status: number, code: string | null) =>
    shouldGoToBookingResult(resolveRetryPaymentError(apiError(status, code, "msg")));

  it("PAYMENT_HOLD_EXPIRED, BAD_REQUEST, CONFLICT: sang trang kết quả", () => {
    assert.equal(goes(400, "PAYMENT_HOLD_EXPIRED"), true);
    assert.equal(goes(400, "BAD_REQUEST"), true);
    assert.equal(goes(409, "CONFLICT"), true);
  });

  it("NOT_FOUND, FORBIDDEN, mã lạ, Error thường, giá trị lạ: ở lại trang", () => {
    assert.equal(goes(404, "NOT_FOUND"), false);
    assert.equal(goes(403, "FORBIDDEN"), false);
    assert.equal(goes(500, "SOMETHING_NEW"), false);
    assert.equal(shouldGoToBookingResult(resolveRetryPaymentError(new Error("x"))), false);
    assert.equal(shouldGoToBookingResult(resolveRetryPaymentError(null)), false);
  });
});

// F3: chỉ dùng lại link đã có khi đơn vừa tải mới còn PENDING và link còn ít nhất 60 giây; còn lại gọi retry-payment (link mới).
describeEachTimeZone(() => {
  describe("chooseRetryAction", () => {
    const NOW = Date.parse("2026-11-30T14:00:00Z"); // 21:00 giờ VN
    const URL = "https://pay.example/link";
    const at = (iso: string) => ({
      bookingStatus: "PENDING",
      paymentUrl: URL,
      paymentLinkExpiresAt: iso,
      nowMs: NOW,
    });

    it("link còn hạn trên 60 giây: dùng lại", () => {
      assert.equal(chooseRetryAction(at("30/11/2026 21:05:00")), "USE_EXISTING_LINK");
    });

    it("đúng 60 giây còn lại: dùng lại", () => {
      assert.equal(chooseRetryAction(at("30/11/2026 21:01:00")), "USE_EXISTING_LINK");
    });

    it("còn dưới 60 giây: gọi retry", () => {
      assert.equal(chooseRetryAction(at("30/11/2026 21:00:59")), "CALL_RETRY");
    });

    it("quá hạn: gọi retry", () => {
      assert.equal(chooseRetryAction(at("30/11/2026 20:59:00")), "CALL_RETRY");
    });

    it("hạn không đọc được: gọi retry", () => {
      assert.equal(chooseRetryAction(at("không phải ngày")), "CALL_RETRY");
    });

    it("thiếu url: gọi retry", () => {
      assert.equal(chooseRetryAction({ ...at("30/11/2026 21:05:00"), paymentUrl: null }), "CALL_RETRY");
      assert.equal(chooseRetryAction({ ...at("30/11/2026 21:05:00"), paymentUrl: undefined }), "CALL_RETRY");
      assert.equal(chooseRetryAction({ ...at("30/11/2026 21:05:00"), paymentUrl: "" }), "CALL_RETRY");
    });

    it("thiếu hạn: gọi retry", () => {
      assert.equal(chooseRetryAction({ ...at("x"), paymentLinkExpiresAt: null }), "CALL_RETRY");
      assert.equal(chooseRetryAction({ ...at("x"), paymentLinkExpiresAt: undefined }), "CALL_RETRY");
    });

    it("đơn không còn PENDING: gọi retry dù link còn hạn", () => {
      for (const status of ["PAID_ONLINE", "PENDING_APPROVAL", "CANCELLED", "CONFIRMED", null, undefined]) {
        assert.equal(chooseRetryAction({ ...at("30/11/2026 21:05:00"), bookingStatus: status }), "CALL_RETRY");
      }
    });
  });
});
