import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getCancelSourceText,
  getCashRefundNotice,
  getRefundDisplay,
  getStaffCancelReasonText,
  getStaffDepositSummary,
} from "@/src/features/booking/shared/utils/bookingStatus";
import { getCancelReasonText as getCustomerCancelReasonText } from "@/src/features/booking/customer/utils/bookingStatus";

// F1: BE trả refundAmount = tổng MỌI khoản hoàn (kể cả đã xong), pendingRefundAmount = phần đang chờ nhân viên xác nhận.
// BE trả 0 (không phải null) khi có Payment mà chưa có Refund; null khi đơn chưa có hóa đơn / thanh toán.
describe("getRefundDisplay", () => {
  it("không có khoản hoàn (0 / 0) ⇒ tất cả 0", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED", refundAmount: 0, pendingRefundAmount: 0 }),
      { pending: 0, completed: 0, total: 0 },
    );
  });

  it("đơn chưa có hóa đơn (null / null) ⇒ tất cả 0", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED", refundAmount: null, pendingRefundAmount: null }),
      { pending: 0, completed: 0, total: 0 },
    );
  });

  it("chỉ có khoản đang chờ ⇒ pending = total, completed = 0", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED_PENDING_REFUND", refundAmount: 200000, pendingRefundAmount: 200000 }),
      { pending: 200000, completed: 0, total: 200000 },
    );
  });

  it("chỉ có khoản đã xong ⇒ pending = 0, completed = total", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED_REFUNDED", refundAmount: 200000, pendingRefundAmount: 0 }),
      { pending: 0, completed: 200000, total: 200000 },
    );
  });

  it("một khoản đã xong + một khoản đang chờ ⇒ tách đúng hai phần", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED_PENDING_REFUND", refundAmount: 300000, pendingRefundAmount: 120000 }),
      { pending: 120000, completed: 180000, total: 300000 },
    );
  });

  it("pending lớn hơn total (dữ liệu lệch) ⇒ kẹp về total, completed không âm", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED_PENDING_REFUND", refundAmount: 100000, pendingRefundAmount: 150000 }),
      { pending: 100000, completed: 0, total: 100000 },
    );
  });

  // BE cũ chưa trả pendingRefundAmount (trường vắng ⇒ undefined). Không đoán đã xong: chỉ coi cả khoản là đang chờ khi
  // đơn đang ở "Chờ hoàn tiền"; trạng thái khác thì không có gì đang chờ (completed = total).
  it("trường pendingRefundAmount vắng + đơn Chờ hoàn tiền ⇒ coi cả khoản là đang chờ", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED_PENDING_REFUND", refundAmount: 200000 }),
      { pending: 200000, completed: 0, total: 200000 },
    );
  });

  it("trường pendingRefundAmount vắng + đơn Đã hoàn tiền ⇒ không có khoản chờ", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED_REFUNDED", refundAmount: 200000 }),
      { pending: 0, completed: 200000, total: 200000 },
    );
  });

  it("trường pendingRefundAmount vắng + không có refundAmount ⇒ tất cả 0", () => {
    assert.deepEqual(
      getRefundDisplay({ status: "CANCELLED_PENDING_REFUND" }),
      { pending: 0, completed: 0, total: 0 },
    );
  });
});

// F2: hoàn tiền luôn bằng tiền mặt tại chi nhánh đặt sân; không "ngày làm việc", không chuyển khoản.
describe("getCashRefundNotice", () => {
  it("nêu tên chi nhánh", () => {
    assert.equal(
      getCashRefundNotice("SmashCourt Quận 1"),
      "Vui lòng đến chi nhánh SmashCourt Quận 1 để nhận tiền hoàn bằng tiền mặt.",
    );
  });

  it("cắt khoảng trắng thừa quanh tên chi nhánh", () => {
    assert.equal(
      getCashRefundNotice("  Chi nhánh A  "),
      "Vui lòng đến chi nhánh Chi nhánh A để nhận tiền hoàn bằng tiền mặt.",
    );
  });

  for (const [label, value] of [["rỗng", ""], ["toàn khoảng trắng", "   "], ["null", null], ["undefined", undefined]] as const) {
    it(`tên chi nhánh ${label} ⇒ nói chi nhánh đã đặt sân`, () => {
      assert.equal(
        getCashRefundNotice(value),
        "Vui lòng đến chi nhánh đã đặt sân để nhận tiền hoàn bằng tiền mặt.",
      );
    });
  }
});

// F7: màn nhân viên đọc lý do hủy bằng câu nói về khách ở ngôi thứ ba, không dùng "bạn".
describe("getStaffCancelReasonText", () => {
  const cases: Array<[string, string]> = [
    ["PAYMENT_EXPIRED", "Hết hạn thanh toán"],
    ["APPROVAL_EXPIRED", "Hết hạn duyệt (Quản lý chưa duyệt kịp)"],
    ["APPROVAL_REJECTED", "Quản lý từ chối"],
    ["POLICY_REJECTED", "Hệ thống từ chối đặt sân (chính sách cọc)"],
    ["CUSTOMER_CANCELLED", "Khách hủy"],
    ["STAFF_CANCELLED", "Nhân viên hủy"],
    ["SYSTEM_CLEANUP", "Hệ thống dọn đơn dở dang"],
  ];
  for (const [reason, text] of cases) {
    it(`${reason} ⇒ "${text}"`, () => {
      assert.equal(getStaffCancelReasonText(reason), text);
    });
  }

  it("không câu nào dùng đại từ 'bạn'", () => {
    for (const [reason] of cases) {
      assert.ok(!/bạn/i.test(getStaffCancelReasonText(reason) ?? ""), reason);
    }
  });

  it("giá trị lạ ⇒ trả nguyên chuỗi", () => {
    assert.equal(getStaffCancelReasonText("SOMETHING_NEW"), "SOMETHING_NEW");
  });

  for (const [label, value] of [["null", null], ["undefined", undefined], ["rỗng", ""]] as const) {
    it(`${label} ⇒ null`, () => {
      assert.equal(getStaffCancelReasonText(value), null);
    });
  }
});

describe("getCancelSourceText (nhân viên)", () => {
  it("LINK ⇒ khách hủy qua link email", () => {
    assert.equal(getCancelSourceText("LINK"), "Khách hàng (link email)");
  });

  it("STAFF kèm tên ⇒ tên nhân viên", () => {
    assert.equal(getCancelSourceText("STAFF", "Nguyễn Văn A"), "Nguyễn Văn A");
  });

  it("STAFF không có tên (null / rỗng / khoảng trắng) ⇒ 'Nhân viên'", () => {
    assert.equal(getCancelSourceText("STAFF", null), "Nhân viên");
    assert.equal(getCancelSourceText("STAFF", ""), "Nhân viên");
    assert.equal(getCancelSourceText("STAFF", "   "), "Nhân viên");
  });

  it("SYSTEM ⇒ Hệ thống", () => {
    assert.equal(getCancelSourceText("SYSTEM"), "Hệ thống");
  });

  it("CUSTOMER ⇒ Khách hàng", () => {
    assert.equal(getCancelSourceText("CUSTOMER"), "Khách hàng");
  });

  it("null ⇒ dấu gạch", () => {
    assert.equal(getCancelSourceText(null), "—");
  });
});

// F7: tách bản nhân viên ra không được đổi câu viết cho khách (BookingResultPage, lịch sử đặt sân).
describe("getCancelReasonText (khách) giữ câu cũ", () => {
  it("APPROVAL_EXPIRED ⇒ câu nói với khách", () => {
    assert.equal(getCustomerCancelReasonText("APPROVAL_EXPIRED"), "Chi nhánh chưa xác nhận kịp, bạn chưa bị trừ tiền");
  });

  it("CUSTOMER_CANCELLED ⇒ 'Bạn đã hủy'", () => {
    assert.equal(getCustomerCancelReasonText("CUSTOMER_CANCELLED"), "Bạn đã hủy");
  });

  it("STAFF_CANCELLED ⇒ 'Chi nhánh đã hủy'", () => {
    assert.equal(getCustomerCancelReasonText("STAFF_CANCELLED"), "Chi nhánh đã hủy");
  });
});

// F19(e): đơn đã xác nhận với cọc 0 % (TADSS (a′) hoặc Quản lý duyệt 0 %) có depositSource nhưng không có khoản cọc nào.
describe("getStaffDepositSummary (cọc 0)", () => {
  const base = { depositRate: 0, remainingAmount: 400000, finalTotal: 400000, paymentStatus: "UNPAID" as const };

  it("cọc 0 có nguồn ⇒ nhãn 'Không thu cọc, thu toàn bộ tại quầy', không còn 'Cọc phải trả'", () => {
    const summary = getStaffDepositSummary({ ...base, depositAmount: 0, depositSource: "MANAGER" });
    assert.ok(summary);
    assert.equal(summary.depositLabel, "Không thu cọc, thu toàn bộ tại quầy");
    assert.equal(summary.depositAmount, 0);
    assert.equal(summary.rateLabel, "");
    assert.equal(summary.sourceLabel, "Quản lý chỉ định");
    assert.equal(summary.remainingLabel, null);
  });

  it("cọc 0 từ TADSS ⇒ cùng nhãn, giữ nguồn", () => {
    const summary = getStaffDepositSummary({ ...base, depositAmount: 0, depositSource: "TADSS" });
    assert.equal(summary?.depositLabel, "Không thu cọc, thu toàn bộ tại quầy");
    assert.equal(summary?.sourceLabel, "Hệ thống (TADSS)");
  });

  it("cọc 0 nhưng đơn đã thanh toán đủ lúc check-out ⇒ vẫn không nói 'Đã cọc'", () => {
    const summary = getStaffDepositSummary({ ...base, depositAmount: 0, depositSource: "TADSS", paymentStatus: "PAID" });
    assert.equal(summary?.depositLabel, "Không thu cọc, thu toàn bộ tại quầy");
  });

  it("cọc > 0 chưa trả ⇒ vẫn 'Cọc phải trả'", () => {
    const summary = getStaffDepositSummary({ ...base, depositAmount: 120000, depositRate: 0.3, depositSource: "TADSS" });
    assert.equal(summary?.depositLabel, "Cọc phải trả");
  });

  it("cọc > 0 đã trả ⇒ 'Đã cọc' kèm phần còn lại", () => {
    const summary = getStaffDepositSummary({
      ...base,
      depositAmount: 120000,
      depositRate: 0.3,
      depositSource: "TADSS",
      paymentStatus: "PARTIALLY_PAID",
      remainingAmount: 280000,
    });
    assert.equal(summary?.depositLabel, "Đã cọc");
    assert.equal(summary?.remainingAmount, 280000);
  });

  it("không có cọc và không có nguồn (đơn cũ) ⇒ null", () => {
    assert.equal(getStaffDepositSummary({ ...base, depositAmount: null, depositSource: null }), null);
    assert.equal(getStaffDepositSummary({ ...base, depositAmount: 0, depositSource: null }), null);
  });
});
