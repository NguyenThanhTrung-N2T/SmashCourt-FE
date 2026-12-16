import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatDepositPercent,
  getDepositExplanation,
  getCancelSourceText,
  getCashRefundNotice,
  getRefundDisplay,
  getStaffCancelReasonText,
  getStaffDepositSummary,
} from "@/src/features/booking/shared/utils/bookingStatus";
import {
  getCancelReasonText as getCustomerCancelReasonText,
  getPaidAmountForRefund,
} from "@/src/features/booking/customer/utils/bookingStatus";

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

// F9: nhãn tỷ lệ cọc giữ tới 2 chữ số thập phân (trap #21: 0.0715 không được thành "7 %")
describe("formatDepositPercent", () => {
  const cases: Array<[number | null | undefined, string]> = [
    [0.3, "30 %"],
    [0.5, "50 %"],
    [1, "100 %"],
    [0, "0 %"],
    [0.0715, "7,15 %"],
    [0.125, "12,5 %"],
    [0.0001, "0,01 %"],
    [0.7986, "79,86 %"],
    [null, ""],
    [undefined, ""],
    [Number.NaN, ""],
  ];
  for (const [rate, expected] of cases) {
    it(`${String(rate)} ⇒ "${expected}"`, () => assert.equal(formatDepositPercent(rate), expected));
  }
});

// F9: ba trạng thái thanh toán và nguồn cọc dự phòng ở màn nhân viên
describe("getStaffDepositSummary (trạng thái thanh toán, nguồn)", () => {
  const paid = {
    depositAmount: 154440,
    depositRate: 0.0715,
    depositSource: "MANAGER" as const,
    finalTotal: 2160000,
    remainingAmount: 2005560,
  };

  it("UNPAID ⇒ 'Cọc phải trả', nhãn tỷ lệ lẻ, không có dòng còn lại", () => {
    const summary = getStaffDepositSummary({ ...paid, paymentStatus: "UNPAID" });
    assert.equal(summary?.isPaid, false);
    assert.equal(summary?.depositLabel, "Cọc phải trả");
    assert.equal(summary?.rateLabel, "7,15 %");
    assert.equal(summary?.remainingLabel, null);
  });

  it("PAID ⇒ 'Đã cọc', còn lại lấy remainingAmount của BE", () => {
    const summary = getStaffDepositSummary({ ...paid, paymentStatus: "PAID", remainingAmount: 0 });
    assert.equal(summary?.isPaid, true);
    assert.equal(summary?.depositLabel, "Đã cọc");
    assert.equal(summary?.remainingLabel, "Còn phải thu khi check-out");
    assert.equal(summary?.remainingAmount, 0);
  });

  it("thiếu remainingAmount ⇒ tổng trừ cọc, không âm", () => {
    const summary = getStaffDepositSummary({ ...paid, paymentStatus: "PARTIALLY_PAID", remainingAmount: null });
    assert.equal(summary?.remainingAmount, 2005560);
    const over = getStaffDepositSummary({ ...paid, paymentStatus: "PAID", remainingAmount: null, finalTotal: 100000 });
    assert.equal(over?.remainingAmount, 0);
  });

  it("FULL_PAYMENT_FALLBACK ⇒ nguồn 'Dự phòng cọc 100%', 100%", () => {
    const summary = getStaffDepositSummary({
      depositAmount: 400000,
      depositRate: 1,
      depositSource: "FULL_PAYMENT_FALLBACK",
      finalTotal: 400000,
      remainingAmount: 0,
      paymentStatus: "PAID",
    });
    assert.equal(summary?.sourceLabel, "Dự phòng cọc 100%");
    assert.equal(summary?.rateLabel, "100 %");
  });
});

// F9: số đã trả để xem trước tiền hoàn chỉ tính khi đơn đã cọc online (PAID_ONLINE)
describe("getPaidAmountForRefund", () => {
  it("PAID_ONLINE ⇒ tiền cọc", () => {
    assert.equal(getPaidAmountForRefund({ status: "PAID_ONLINE", depositAmount: 56666, finalTotal: 113332 }), 56666);
  });

  it("PAID_ONLINE thiếu cọc (đơn cũ trả đủ) ⇒ tổng tiền", () => {
    assert.equal(getPaidAmountForRefund({ status: "PAID_ONLINE", depositAmount: null, finalTotal: 113332 }), 113332);
  });

  it("chưa trả (PENDING, PENDING_APPROVAL, CONFIRMED) ⇒ 0", () => {
    for (const status of ["PENDING", "PENDING_APPROVAL", "CONFIRMED"] as const) {
      assert.equal(getPaidAmountForRefund({ status, depositAmount: 56666, finalTotal: 113332 }), 0, status);
    }
  });
});

// Câu giải thích mức cọc bị nâng do BE soạn: hiện nguyên văn khi có chữ, không có thì không hiện gì.
describe("getDepositExplanation", () => {
  const sentence =
    "Cọc 80 % (mức thường 50 %) vì bạn có 1 lần không đến hoặc hủy sát giờ, gần nhất ngày 03/11/2026. Đến chơi đầy đủ thêm 4 lần nữa thì cọc về mức thường.";

  it("có câu ⇒ trả nguyên văn", () => {
    assert.equal(getDepositExplanation(sentence), sentence);
  });

  it("câu có khoảng trắng hai đầu ⇒ cắt khoảng trắng, giữ nội dung", () => {
    assert.equal(getDepositExplanation(`  ${sentence}\n`), sentence);
  });

  it("null, undefined, rỗng hoặc toàn khoảng trắng ⇒ null (không hiện gì)", () => {
    assert.equal(getDepositExplanation(null), null);
    assert.equal(getDepositExplanation(undefined), null);
    assert.equal(getDepositExplanation(""), null);
    assert.equal(getDepositExplanation("   \n\t "), null);
  });
});
